import os
import tempfile
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from functools import wraps
from urllib.parse import unquote, urlparse

import mysql.connector
from dotenv import load_dotenv
from flask import (
    Flask,
    flash,
    g,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

load_dotenv()

app = Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.secret_key = os.environ.get("SECRET_KEY") or os.urandom(32).hex()
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = os.environ.get("SESSION_COOKIE_SAMESITE", "Lax")
if os.environ.get("FLASK_ENV") == "production" or os.environ.get("RENDER") == "true":
    app.config["SESSION_COOKIE_SECURE"] = True

DEFAULT_SETTINGS = {
    "system_name": "Hallway Residence Portal",
    "university_name": "Northbridge University",
    "active_fee_period": "Fall 2026",
    "default_monthly_rent": "450.00",
    "currency_symbol": "$",
    "student_portal_enabled": "1",
    "student_self_register_enabled": "1",
    "student_login_notice": "Sign in with your personal Gmail address and password, or create a new student account with your Gmail.",
    "student_can_lodge_complaints": "1",
    "student_show_fee_ledger": "1",
}

_schema_verified = False


class DatabaseConfigurationError(RuntimeError):
    def __init__(self, message, missing_vars=None):
        super().__init__(message)
        self.missing_vars = missing_vars or []


def _resolve_ssl_ca_path(ssl_ca_raw):
    if not ssl_ca_raw:
        return None
    if ssl_ca_raw.startswith("-----BEGIN"):
        ca_file = os.path.join(tempfile.gettempdir(), "hostel_mysql_ca.pem")
        normalized_pem = ssl_ca_raw.replace("\\n", "\n").strip() + "\n"
        with open(ca_file, "w", encoding="utf-8") as fh:
            fh.write(normalized_pem)
        return ca_file
    return ssl_ca_raw


def get_db_config():
    host = os.environ.get("DB_HOST", "").strip()
    port_raw = os.environ.get("DB_PORT", "3306").strip() or "3306"
    user = os.environ.get("DB_USER", "").strip()
    password = os.environ.get("DB_PASSWORD", "")
    database = os.environ.get("DB_NAME", "").strip()

    # Optional fallback if a cloud provider exposes a mysql:// connection URL instead of split vars
    db_url = (os.environ.get("MYSQL_URL") or os.environ.get("DATABASE_URL") or "").strip()
    if not host and db_url.startswith("mysql"):
        parsed = urlparse(db_url)
        host = parsed.hostname or ""
        if parsed.port:
            port_raw = str(parsed.port)
        user = user or unquote(parsed.username or "")
        password = password or unquote(parsed.password or "")
        database = database or parsed.path.lstrip("/")

    try:
        port = int(port_raw)
    except ValueError as exc:
        raise DatabaseConfigurationError(
            "DB_PORT must be a valid integer port number (for example 3306).",
            missing_vars=["DB_PORT"],
        ) from exc

    cfg = {
        "host": host,
        "port": port,
        "user": user,
        "password": password,
        "database": database,
        "autocommit": False,
        "connection_timeout": int(os.environ.get("DB_CONNECT_TIMEOUT", "10")),
        "charset": "utf8mb4",
        "use_unicode": True,
    }

    ssl_disabled = os.environ.get("DB_SSL_DISABLED", "").strip().lower() in ("1", "true", "yes")
    if ssl_disabled:
        cfg["ssl_disabled"] = True
    else:
        ssl_ca = _resolve_ssl_ca_path(os.environ.get("DB_SSL_CA", "").strip())
        if ssl_ca:
            cfg["ssl_ca"] = ssl_ca
            cfg["ssl_verify_cert"] = True

    return cfg


def ensure_schema_initialized(conn):
    global _schema_verified
    if _schema_verified:
        return
    cur = conn.cursor()
    try:
        cur.execute("SELECT 1 FROM students LIMIT 1")
        cur.fetchall()
        cur.execute("SELECT 1 FROM admins LIMIT 1")
        cur.fetchall()
        _schema_verified = True
    except mysql.connector.Error as err:
        if getattr(err, "errno", None) != 1146:
            raise
        statements = [
            """
            CREATE TABLE IF NOT EXISTS hostels (
              hostel_id INT AUTO_INCREMENT PRIMARY KEY,
              hostel_name VARCHAR(120) NOT NULL UNIQUE,
              gender_type ENUM('Boys', 'Girls') NOT NULL
            ) ENGINE=InnoDB
            """,
            """
            CREATE TABLE IF NOT EXISTS rooms (
              room_id INT AUTO_INCREMENT PRIMARY KEY,
              hostel_id INT NOT NULL,
              room_number VARCHAR(20) NOT NULL,
              floor INT NOT NULL,
              capacity INT NOT NULL,
              monthly_rent DECIMAL(10, 2) NOT NULL,
              CONSTRAINT fk_rooms_hostel FOREIGN KEY (hostel_id) REFERENCES hostels(hostel_id) ON DELETE CASCADE,
              CONSTRAINT uq_hostel_room UNIQUE (hostel_id, room_number)
            ) ENGINE=InnoDB
            """,
            """
            CREATE TABLE IF NOT EXISTS students (
              student_id INT AUTO_INCREMENT PRIMARY KEY,
              roll_number VARCHAR(40) NOT NULL UNIQUE,
              name VARCHAR(120) NOT NULL,
              gender ENUM('Male', 'Female') NOT NULL,
              department VARCHAR(100) NOT NULL,
              email VARCHAR(150) NOT NULL UNIQUE,
              phone VARCHAR(30) NOT NULL DEFAULT '',
              year_of_study VARCHAR(30) NOT NULL DEFAULT '1st Year',
              guardian_name VARCHAR(120) NOT NULL DEFAULT '',
              emergency_contact VARCHAR(30) NOT NULL,
              home_address VARCHAR(255) NOT NULL DEFAULT '',
              password_hash VARCHAR(255) NULL,
              login_enabled TINYINT(1) NOT NULL DEFAULT 1,
              must_change_password TINYINT(1) NOT NULL DEFAULT 0,
              last_login DATETIME NULL
            ) ENGINE=InnoDB
            """,
            """
            CREATE TABLE IF NOT EXISTS allocations (
              allocation_id INT AUTO_INCREMENT PRIMARY KEY,
              student_id INT NOT NULL,
              room_id INT NOT NULL,
              start_date DATE NOT NULL,
              end_date DATE NULL,
              CONSTRAINT fk_allocations_student FOREIGN KEY (student_id) REFERENCES students(student_id) ON DELETE CASCADE,
              CONSTRAINT fk_allocations_room FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
            ) ENGINE=InnoDB
            """,
            """
            CREATE TABLE IF NOT EXISTS fees (
              fee_id INT AUTO_INCREMENT PRIMARY KEY,
              student_id INT NOT NULL,
              payment_date DATE NULL,
              amount DECIMAL(10, 2) NOT NULL,
              fee_period VARCHAR(60) NOT NULL,
              status ENUM('Paid', 'Due') NOT NULL DEFAULT 'Due',
              CONSTRAINT fk_fees_student FOREIGN KEY (student_id) REFERENCES students(student_id) ON DELETE CASCADE
            ) ENGINE=InnoDB
            """,
            """
            CREATE TABLE IF NOT EXISTS complaints (
              complaint_id INT AUTO_INCREMENT PRIMARY KEY,
              student_id INT NOT NULL,
              category ENUM('Electrical', 'Plumbing', 'Wi-Fi') NOT NULL,
              description TEXT NOT NULL,
              date_lodged DATE NOT NULL,
              status ENUM('Open', 'Resolved') NOT NULL DEFAULT 'Open',
              CONSTRAINT fk_complaints_student FOREIGN KEY (student_id) REFERENCES students(student_id) ON DELETE CASCADE
            ) ENGINE=InnoDB
            """,
            """
            CREATE TABLE IF NOT EXISTS app_settings (
              setting_key VARCHAR(80) PRIMARY KEY,
              setting_value VARCHAR(500) NOT NULL
            ) ENGINE=InnoDB
            """,
            """
            CREATE TABLE IF NOT EXISTS admins (
              admin_id INT AUTO_INCREMENT PRIMARY KEY,
              username VARCHAR(80) NOT NULL UNIQUE,
              full_name VARCHAR(120) NOT NULL DEFAULT 'Chief Hostel Warden',
              password_hash VARCHAR(255) NOT NULL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB
            """,
        ]
        for stmt in statements:
            cur.execute(stmt)
        for k, v in DEFAULT_SETTINGS.items():
            cur.execute(
                "INSERT IGNORE INTO app_settings (setting_key, setting_value) VALUES (%s, %s)",
                (k, v),
            )
        conn.commit()
        _schema_verified = True
    finally:
        cur.close()


def get_db_connection():
    conn = g.get("db_conn")
    if conn is not None:
        try:
            if conn.is_connected():
                conn.ping(reconnect=True, attempts=1, delay=0)
                return conn
        except mysql.connector.Error:
            g.pop("db_conn", None)

    cfg = get_db_config()
    missing = [
        env_name
        for env_name, cfg_key in (
            ("DB_HOST", "host"),
            ("DB_USER", "user"),
            ("DB_NAME", "database"),
        )
        if not cfg.get(cfg_key)
    ]
    if missing:
        raise DatabaseConfigurationError(
            f"Cloud MySQL environment variables are not fully configured ({', '.join(missing)} missing).",
            missing_vars=missing,
        )

    conn = mysql.connector.connect(**cfg)
    ensure_schema_initialized(conn)
    g.db_conn = conn
    return conn


@app.teardown_appcontext
def close_db_connection(exception=None):
    conn = g.pop("db_conn", None)
    if conn is not None:
        try:
            if conn.is_connected():
                conn.close()
        except Exception:
            pass


def fetch_settings():
    settings = dict(DEFAULT_SETTINGS)
    try:
        conn = get_db_connection()
        cur = conn.cursor(dictionary=True)
        cur.execute("SELECT setting_key, setting_value FROM app_settings")
        for row in cur.fetchall():
            settings[row["setting_key"]] = row["setting_value"]
        cur.close()
    except Exception:
        pass
    return settings


def has_admin_account():
    env_user = os.environ.get("ADMIN_USERNAME", "").strip()
    env_pass = os.environ.get("ADMIN_PASSWORD", "").strip()
    if env_user and env_pass:
        return True
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) FROM admins")
    count = cur.fetchone()[0]
    cur.close()
    return count > 0


def validate_allocation_rules(student_gender, hostel_gender_type, occupied_count, capacity, has_active_allocation):
    if has_active_allocation:
        return "This student already has an active room allocation. End or vacate the current allocation first."
    expected_gender = "Boys" if student_gender == "Male" else "Girls"
    if hostel_gender_type != expected_gender:
        return (
            f"Gender mismatch: {student_gender} students cannot be allocated to a "
            f"{hostel_gender_type} hostel."
        )
    if occupied_count >= capacity:
        return f"Room capacity reached ({occupied_count}/{capacity} beds occupied). Choose another room."
    return None


@app.template_filter("money")
def format_money(value):
    try:
        return f"{float(value or 0):,.2f}"
    except (TypeError, ValueError):
        return "0.00"


@app.context_processor
def inject_globals():
    settings = fetch_settings()
    return {
        "app_settings": settings,
        "current_admin": session.get("admin_username"),
        "current_admin_name": session.get("admin_name"),
        "current_student_id": session.get("student_id"),
        "current_student_name": session.get("student_name"),
        "current_path": request.path,
        "today_iso": date.today().isoformat(),
    }


def admin_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not session.get("admin_username"):
            if has_admin_account():
                flash("Please sign in as an administrator to continue.", "error")
            return redirect(url_for("admin_login"))
        return view(*args, **kwargs)
    return wrapped


def student_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not session.get("student_id"):
            flash("Please sign in with your student Gmail and password to access the student portal.", "error")
            return redirect(url_for("student_login"))
        settings = fetch_settings()
        if settings.get("student_portal_enabled") != "1":
            session.pop("student_id", None)
            session.pop("student_name", None)
            flash("The student portal has been temporarily disabled by the Hostel Administrator.", "error")
            return redirect(url_for("student_login"))
        conn = get_db_connection()
        cur = conn.cursor(dictionary=True)
        cur.execute("SELECT student_id, login_enabled FROM students WHERE student_id = %s", (session["student_id"],))
        row = cur.fetchone()
        cur.close()
        if not row or not row["login_enabled"]:
            session.pop("student_id", None)
            session.pop("student_name", None)
            flash("Your student login access has been disabled by the Hostel Administrator.", "error")
            return redirect(url_for("student_login"))
        return view(*args, **kwargs)
    return wrapped


def _build_safe_db_summary():
    try:
        cfg = get_db_config()
    except DatabaseConfigurationError:
        cfg = {
            "host": os.environ.get("DB_HOST", "").strip(),
            "port": os.environ.get("DB_PORT", "3306").strip() or "3306",
            "database": os.environ.get("DB_NAME", "").strip(),
            "user": os.environ.get("DB_USER", "").strip(),
        }
    return {
        "host": cfg.get("host") or "Not set",
        "port": cfg.get("port") or 3306,
        "database": cfg.get("database") or "Not set",
        "user": cfg.get("user") or "Not set",
    }


def _render_db_error(title, message, missing_vars=None, status_code=503):
    return (
        render_template(
            "db_error.html",
            error_title=title,
            error_message=message,
            missing_vars=missing_vars or [],
            db_summary=_build_safe_db_summary(),
        ),
        status_code,
    )


@app.errorhandler(DatabaseConfigurationError)
def handle_db_config_error(exc):
    app.logger.warning("Database configuration incomplete: %s", exc)
    return _render_db_error(
        title="Cloud MySQL Configuration Required",
        message=str(exc),
        missing_vars=getattr(exc, "missing_vars", []),
        status_code=503,
    )


@app.errorhandler(mysql.connector.Error)
def handle_mysql_error(exc):
    conn = g.pop("db_conn", None)
    if conn is not None:
        try:
            conn.rollback()
            conn.close()
        except Exception:
            pass
    app.logger.exception("MySQL database error occurred")
    errno = getattr(exc, "errno", None)
    if errno in (1045, 1044):
        friendly = "Authentication to the cloud MySQL server was rejected. Verify DB_USER, DB_PASSWORD, and DB_NAME in Render."
    elif errno == 1049:
        friendly = "The configured DB_NAME database does not exist on the MySQL server. Verify DB_NAME or create the database first."
    else:
        friendly = (
            "Unable to connect to the cloud MySQL database right now. Confirm DB_HOST, DB_PORT, "
            "cloud firewall/IP allowlist rules, and TLS settings (DB_SSL_CA if required)."
        )
    return _render_db_error(
        title="Database Connection Unavailable",
        message=friendly,
        status_code=503,
    )


@app.errorhandler(500)
def handle_internal_error(exc):
    app.logger.exception("Unhandled application error: %s", exc)
    return _render_db_error(
        title="Service Temporarily Unavailable",
        message="An unexpected server error occurred while processing your request. Please retry shortly.",
        status_code=500,
    )


@app.route("/health")
def health():
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("SELECT 1")
        cur.fetchall()
        cur.close()
        return jsonify({"status": "ok", "database": "connected"})
    except DatabaseConfigurationError as exc:
        return jsonify({"status": "unconfigured", "database": "missing_env", "message": str(exc)}), 503
    except mysql.connector.Error:
        return jsonify({"status": "unavailable", "database": "connection_error"}), 503
    except Exception:
        return jsonify({"status": "error", "database": "unknown_error"}), 503


# ---------------------------------------------------------------------------
# Admin & Student Login Routes
# ---------------------------------------------------------------------------

@app.route("/admin/login", methods=["GET", "POST"])
def admin_login():
    if session.get("admin_username"):
        return redirect(url_for("dashboard"))

    setup_required = not has_admin_account()

    if request.method == "POST":
        action = request.form.get("action", "login")
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")

        if action == "setup":
            if not setup_required:
                flash("An administrator account already exists. Please sign in.", "error")
                return redirect(url_for("admin_login"))
            full_name = request.form.get("full_name", "").strip() or "Chief Hostel Warden"
            confirm_password = request.form.get("confirm_password", "")
            if len(username) < 3:
                flash("Admin username must be at least 3 characters.", "error")
                return render_template("admin_login.html", setup_required=True)
            if len(password) < 6:
                flash("Password must be at least 6 characters.", "error")
                return render_template("admin_login.html", setup_required=True)
            if password != confirm_password:
                flash("Passwords do not match.", "error")
                return render_template("admin_login.html", setup_required=True)

            conn = get_db_connection()
            cur = conn.cursor()
            cur.execute(
                "INSERT INTO admins (username, full_name, password_hash) VALUES (%s, %s, %s)",
                (username, full_name, generate_password_hash(password)),
            )
            conn.commit()
            cur.close()
            session["admin_username"] = username
            session["admin_name"] = full_name
            flash("Administrator account created and signed in.", "success")
            return redirect(url_for("dashboard"))

        # Standard Admin Login
        env_user = os.environ.get("ADMIN_USERNAME", "").strip()
        env_pass = os.environ.get("ADMIN_PASSWORD", "").strip()
        if env_user and env_pass and username == env_user and password == env_pass:
            session["admin_username"] = env_user
            session["admin_name"] = "Hostel Administrator"
            flash("Signed in as administrator.", "success")
            return redirect(url_for("dashboard"))

        conn = get_db_connection()
        cur = conn.cursor(dictionary=True)
        cur.execute("SELECT admin_id, username, full_name, password_hash FROM admins WHERE username = %s", (username,))
        admin = cur.fetchone()
        cur.close()
        if admin and check_password_hash(admin["password_hash"], password):
            session["admin_username"] = admin["username"]
            session["admin_name"] = admin["full_name"]
            flash(f"Welcome back, {admin['full_name']}.", "success")
            return redirect(url_for("dashboard"))

        flash("Invalid administrator username or password.", "error")

    return render_template("admin_login.html", setup_required=setup_required)


@app.route("/admin/logout", methods=["POST", "GET"])
def admin_logout():
    session.pop("admin_username", None)
    session.pop("admin_name", None)
    flash("Signed out of administrator session.", "success")
    return redirect(url_for("admin_login"))


@app.route("/student/login", methods=["GET", "POST"])
def student_login():
    if session.get("student_id"):
        return redirect(url_for("student_portal"))

    settings = fetch_settings()
    portal_enabled = settings.get("student_portal_enabled") == "1"
    prefill_email = request.args.get("email", "").strip().lower()

    if request.method == "POST":
        if not portal_enabled:
            flash("Student portal login is currently disabled by the Hostel Administrator.", "error")
            return render_template("student_login.html", portal_enabled=False, prefill_email=prefill_email)

        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        if not email or "@" not in email or not password:
            flash("Please enter both your Gmail address and password.", "error")
            return render_template("student_login.html", portal_enabled=portal_enabled, prefill_email=email)

        conn = get_db_connection()
        cur = conn.cursor(dictionary=True)
        cur.execute(
            "SELECT student_id, roll_number, email, name, password_hash, login_enabled FROM students WHERE LOWER(email) = %s",
            (email,),
        )
        student = cur.fetchone()
        if not student:
            cur.close()
            flash(
                "No student account found for that Gmail address. Switch to Create New Account to register with this Gmail.",
                "error",
            )
            return render_template("student_login.html", portal_enabled=portal_enabled, prefill_email=email)

        if not student["login_enabled"]:
            cur.close()
            flash("Your student login account is disabled. Please contact the Hostel Office.", "error")
            return render_template("student_login.html", portal_enabled=portal_enabled, prefill_email=email)

        if not student["password_hash"]:
            cur.close()
            flash("Your portal password has not been set yet. Ask the Hostel Administrator to issue one.", "error")
            return render_template("student_login.html", portal_enabled=portal_enabled, prefill_email=email)

        if not check_password_hash(student["password_hash"], password):
            cur.close()
            flash("Incorrect password. Please try again or contact the Hostel Office for a reset.", "error")
            return render_template("student_login.html", portal_enabled=portal_enabled, prefill_email=email)

        cur.execute("UPDATE students SET last_login = NOW() WHERE student_id = %s", (student["student_id"],))
        conn.commit()
        cur.close()

        session["student_id"] = student["student_id"]
        session["student_name"] = student["name"]
        flash(f"Signed in as {student['name']} ({student['email']}).", "success")
        return redirect(url_for("student_portal"))

    return render_template("student_login.html", portal_enabled=portal_enabled, prefill_email=prefill_email)


@app.route("/student/register", methods=["GET", "POST"])
def student_register():
    if session.get("student_id"):
        return redirect(url_for("student_portal"))

    settings = fetch_settings()
    portal_enabled = settings.get("student_portal_enabled") == "1"
    self_register_enabled = settings.get("student_self_register_enabled") == "1"
    prefill_email = request.args.get("email", "").strip().lower()

    if request.method == "POST":
        if not portal_enabled or not self_register_enabled:
            flash("New student account creation is currently disabled by the Hostel Administrator.", "error")
            return render_template(
                "student_register.html",
                portal_enabled=portal_enabled,
                self_register_enabled=self_register_enabled,
                prefill_email=prefill_email,
            )

        email = request.form.get("email", "").strip().lower()
        name = request.form.get("name", "").strip()
        roll_number = request.form.get("roll_number", "").strip()
        gender = request.form.get("gender", "")
        department = request.form.get("department", "").strip()
        year_of_study = request.form.get("year_of_study", "1st Year").strip() or "1st Year"
        emergency_contact = request.form.get("emergency_contact", "").strip()
        phone = request.form.get("phone", "").strip()
        guardian_name = request.form.get("guardian_name", "").strip()
        password = request.form.get("password", "")
        confirm_password = request.form.get("confirm_password", "")

        if not email or "@" not in email or "." not in email.split("@")[-1]:
            flash("Please enter a valid Gmail address.", "error")
            return render_template(
                "student_register.html",
                portal_enabled=portal_enabled,
                self_register_enabled=self_register_enabled,
                prefill_email=email,
            )

        if not name or not roll_number or gender not in ("Male", "Female") or not department or not emergency_contact:
            flash("Full name, roll number, gender, department, and emergency contact are required.", "error")
            return render_template(
                "student_register.html",
                portal_enabled=portal_enabled,
                self_register_enabled=self_register_enabled,
                prefill_email=email,
            )

        if len(password) < 6:
            flash("Password must be at least 6 characters.", "error")
            return render_template(
                "student_register.html",
                portal_enabled=portal_enabled,
                self_register_enabled=self_register_enabled,
                prefill_email=email,
            )

        if password != confirm_password:
            flash("Passwords do not match.", "error")
            return render_template(
                "student_register.html",
                portal_enabled=portal_enabled,
                self_register_enabled=self_register_enabled,
                prefill_email=email,
            )

        conn = get_db_connection()
        cur = conn.cursor(dictionary=True)
        cur.execute("SELECT student_id FROM students WHERE LOWER(email) = %s", (email,))
        if cur.fetchone():
            cur.close()
            flash("An account with that Gmail address already exists. Please sign in with your password.", "error")
            return redirect(url_for("student_login", email=email))

        cur.execute("SELECT student_id FROM students WHERE roll_number = %s", (roll_number,))
        if cur.fetchone():
            cur.close()
            flash("That roll number is already registered. Contact the Hostel Office or sign in with your existing Gmail.", "error")
            return render_template(
                "student_register.html",
                portal_enabled=portal_enabled,
                self_register_enabled=self_register_enabled,
                prefill_email=email,
            )

        try:
            cur.execute(
                """
                INSERT INTO students (
                    roll_number, name, gender, department, email, phone,
                    year_of_study, guardian_name, emergency_contact, home_address,
                    password_hash, login_enabled, last_login
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 1, NOW())
                """,
                (
                    roll_number,
                    name,
                    gender,
                    department,
                    email,
                    phone,
                    year_of_study,
                    guardian_name,
                    emergency_contact,
                    "",
                    generate_password_hash(password),
                ),
            )
            new_student_id = cur.lastrowid
            conn.commit()
            cur.close()
        except mysql.connector.Error as err:
            conn.rollback()
            cur.close()
            flash(f"Could not create student account: {err.msg}", "error")
            return render_template(
                "student_register.html",
                portal_enabled=portal_enabled,
                self_register_enabled=self_register_enabled,
                prefill_email=email,
            )

        session["student_id"] = new_student_id
        session["student_name"] = name
        flash(f"Welcome, {name}! Your student account ({email}) has been created and signed in.", "success")
        return redirect(url_for("student_portal"))

    return render_template(
        "student_register.html",
        portal_enabled=portal_enabled,
        self_register_enabled=self_register_enabled,
        prefill_email=prefill_email,
    )


@app.route("/student/logout", methods=["POST", "GET"])
def student_logout():
    session.pop("student_id", None)
    session.pop("student_name", None)
    flash("Signed out of student portal.", "success")
    return redirect(url_for("student_login"))


@app.route("/student/portal", methods=["GET", "POST"])
@student_required
def student_portal():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)
    student_id = session["student_id"]
    settings = fetch_settings()

    if request.method == "POST":
        action = request.form.get("action", "")
        if action == "lodge_complaint":
            if settings.get("student_can_lodge_complaints") != "1":
                flash("Complaint submission from the student portal is currently disabled by the admin.", "error")
            else:
                category = request.form.get("category", "")
                description = request.form.get("description", "").strip()
                if category not in ("Electrical", "Plumbing", "Wi-Fi") or not description:
                    flash("Please select a category and enter a complaint description.", "error")
                else:
                    cur.execute(
                        "INSERT INTO complaints (student_id, category, description, date_lodged, status) VALUES (%s, %s, %s, %s, 'Open')",
                        (student_id, category, description, date.today().isoformat()),
                    )
                    conn.commit()
                    flash("Your maintenance complaint has been logged.", "success")
        elif action == "change_password":
            current_pw = request.form.get("current_password", "")
            new_pw = request.form.get("new_password", "")
            confirm_pw = request.form.get("confirm_password", "")
            cur.execute("SELECT password_hash FROM students WHERE student_id = %s", (student_id,))
            row = cur.fetchone()
            if not row or not check_password_hash(row["password_hash"], current_pw):
                flash("Current password is incorrect.", "error")
            elif len(new_pw) < 6 or new_pw != confirm_pw:
                flash("New passwords must match and be at least 6 characters.", "error")
            else:
                cur.execute(
                    "UPDATE students SET password_hash = %s, must_change_password = 0 WHERE student_id = %s",
                    (generate_password_hash(new_pw), student_id),
                )
                conn.commit()
                flash("Your portal password has been updated.", "success")
        cur.close()
        return redirect(url_for("student_portal"))

    cur.execute("SELECT * FROM students WHERE student_id = %s", (student_id,))
    student = cur.fetchone()

    cur.execute(
        """
        SELECT a.*, r.room_number, r.floor, r.capacity, r.monthly_rent, h.hostel_name, h.gender_type
        FROM allocations a
        JOIN rooms r ON a.room_id = r.room_id
        JOIN hostels h ON r.hostel_id = h.hostel_id
        WHERE a.student_id = %s AND a.end_date IS NULL
        ORDER BY a.start_date DESC
        LIMIT 1
        """,
        (student_id,),
    )
    active_allocation = cur.fetchone()

    roommates = []
    if active_allocation:
        cur.execute(
            """
            SELECT s.name, s.roll_number, s.department
            FROM allocations a
            JOIN students s ON a.student_id = s.student_id
            WHERE a.room_id = %s AND a.end_date IS NULL AND s.student_id <> %s
            """,
            (active_allocation["room_id"], student_id),
        )
        roommates = cur.fetchall()

    cur.execute(
        "SELECT * FROM fees WHERE student_id = %s ORDER BY fee_id DESC",
        (student_id,),
    )
    fees_list = cur.fetchall()

    cur.execute(
        "SELECT * FROM complaints WHERE student_id = %s ORDER BY date_lodged DESC, complaint_id DESC",
        (student_id,),
    )
    complaints_list = cur.fetchall()
    cur.close()

    return render_template(
        "student_portal.html",
        student=student,
        active_allocation=active_allocation,
        roommates=roommates,
        fees=fees_list,
        complaints=complaints_list,
    )


# ---------------------------------------------------------------------------
# Admin Dashboard & Core Modules
# ---------------------------------------------------------------------------

@app.route("/")
@admin_required
def dashboard():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)

    cur.execute("SELECT COUNT(*) AS cnt FROM hostels")
    total_hostels = cur.fetchone()["cnt"]

    cur.execute("SELECT COUNT(*) AS cnt, COALESCE(SUM(capacity), 0) AS total_cap FROM rooms")
    room_stats = cur.fetchone()
    total_rooms = room_stats["cnt"]
    total_capacity = int(room_stats["total_cap"] or 0)

    cur.execute("SELECT COUNT(*) AS cnt FROM allocations WHERE end_date IS NULL")
    occupied_beds = cur.fetchone()["cnt"]
    available_beds = max(0, total_capacity - occupied_beds)

    cur.execute(
        """
        SELECT COUNT(*) AS cnt FROM (
            SELECT r.room_id, r.capacity, COUNT(a.allocation_id) AS occ
            FROM rooms r
            LEFT JOIN allocations a ON r.room_id = a.room_id AND a.end_date IS NULL
            GROUP BY r.room_id, r.capacity
            HAVING occ < r.capacity
        ) avail
        """
    )
    available_rooms = cur.fetchone()["cnt"]

    cur.execute("SELECT COUNT(*) AS cnt FROM students")
    total_students = cur.fetchone()["cnt"]

    cur.execute("SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_due FROM fees WHERE status = 'Due'")
    fee_stats = cur.fetchone()

    cur.execute("SELECT COUNT(*) AS cnt FROM complaints WHERE status = 'Open'")
    open_complaints = cur.fetchone()["cnt"]

    cur.execute(
        """
        SELECT h.hostel_id, h.hostel_name, h.gender_type,
               COUNT(DISTINCT r.room_id) AS room_count,
               COALESCE(SUM(r.capacity), 0) AS bed_capacity,
               (
                   SELECT COUNT(*)
                   FROM allocations a2
                   JOIN rooms r2 ON a2.room_id = r2.room_id
                   WHERE r2.hostel_id = h.hostel_id AND a2.end_date IS NULL
               ) AS occupied_beds
        FROM hostels h
        LEFT JOIN rooms r ON h.hostel_id = r.hostel_id
        GROUP BY h.hostel_id, h.hostel_name, h.gender_type
        ORDER BY h.hostel_name
        """
    )
    hostel_summary = cur.fetchall()

    cur.execute(
        """
        SELECT f.*, s.name AS student_name, s.roll_number
        FROM fees f
        JOIN students s ON f.student_id = s.student_id
        WHERE f.status = 'Due'
        ORDER BY f.fee_id DESC
        LIMIT 5
        """
    )
    recent_due_fees = cur.fetchall()

    cur.execute(
        """
        SELECT c.*, s.name AS student_name, s.roll_number
        FROM complaints c
        JOIN students s ON c.student_id = s.student_id
        WHERE c.status = 'Open'
        ORDER BY c.date_lodged DESC, c.complaint_id DESC
        LIMIT 5
        """
    )
    recent_open_complaints = cur.fetchall()
    cur.close()

    return render_template(
        "dashboard.html",
        metrics={
            "total_hostels": total_hostels,
            "total_rooms": total_rooms,
            "total_capacity": total_capacity,
            "occupied_beds": occupied_beds,
            "available_beds": available_beds,
            "available_rooms": available_rooms,
            "total_students": total_students,
            "due_fees_count": fee_stats["cnt"],
            "due_fees_amount": float(fee_stats["total_due"] or 0),
            "open_complaints": open_complaints,
        },
        hostel_summary=hostel_summary,
        recent_due_fees=recent_due_fees,
        recent_open_complaints=recent_open_complaints,
    )


@app.route("/hostels", methods=["GET", "POST"])
@admin_required
def hostels():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)

    if request.method == "POST":
        action = request.form.get("action", "")
        if action == "create":
            hostel_name = request.form.get("hostel_name", "").strip()
            gender_type = request.form.get("gender_type", "")
            if not hostel_name or gender_type not in ("Boys", "Girls"):
                flash("Hostel name and valid gender type (Boys/Girls) are required.", "error")
            else:
                try:
                    cur.execute(
                        "INSERT INTO hostels (hostel_name, gender_type) VALUES (%s, %s)",
                        (hostel_name, gender_type),
                    )
                    conn.commit()
                    flash(f"Hostel '{hostel_name}' added.", "success")
                except mysql.connector.Error as err:
                    conn.rollback()
                    flash(f"Could not add hostel: {err.msg}", "error")
        elif action == "update":
            hostel_id = request.form.get("hostel_id", type=int)
            hostel_name = request.form.get("hostel_name", "").strip()
            gender_type = request.form.get("gender_type", "")
            if not hostel_id or not hostel_name or gender_type not in ("Boys", "Girls"):
                flash("Valid hostel ID, name, and gender type are required.", "error")
            else:
                try:
                    cur.execute(
                        "UPDATE hostels SET hostel_name = %s, gender_type = %s WHERE hostel_id = %s",
                        (hostel_name, gender_type, hostel_id),
                    )
                    conn.commit()
                    flash(f"Hostel '{hostel_name}' updated.", "success")
                except mysql.connector.Error as err:
                    conn.rollback()
                    flash(f"Could not update hostel: {err.msg}", "error")
        elif action == "delete":
            hostel_id = request.form.get("hostel_id", type=int)
            cur.execute("DELETE FROM hostels WHERE hostel_id = %s", (hostel_id,))
            conn.commit()
            flash("Hostel block deleted.", "success")
        cur.close()
        return redirect(url_for("hostels"))

    cur.execute(
        """
        SELECT h.hostel_id, h.hostel_name, h.gender_type,
               COUNT(DISTINCT r.room_id) AS room_count,
               COALESCE(SUM(r.capacity), 0) AS total_capacity,
               (
                   SELECT COUNT(*)
                   FROM allocations a2
                   JOIN rooms r2 ON a2.room_id = r2.room_id
                   WHERE r2.hostel_id = h.hostel_id AND a2.end_date IS NULL
               ) AS occupied_beds
        FROM hostels h
        LEFT JOIN rooms r ON h.hostel_id = r.hostel_id
        GROUP BY h.hostel_id, h.hostel_name, h.gender_type
        ORDER BY h.hostel_id ASC
        """
    )
    hostels_list = cur.fetchall()
    cur.close()
    return render_template("hostels.html", hostels=hostels_list)


@app.route("/rooms", methods=["GET", "POST"])
@admin_required
def rooms():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)

    if request.method == "POST":
        action = request.form.get("action", "")
        if action in ("create", "update"):
            room_id = request.form.get("room_id", type=int)
            hostel_id = request.form.get("hostel_id", type=int)
            room_number = request.form.get("room_number", "").strip()
            floor = request.form.get("floor", type=int)
            capacity = request.form.get("capacity", type=int)
            rent_raw = request.form.get("monthly_rent", "").strip()
            try:
                monthly_rent = Decimal(rent_raw)
            except (InvalidOperation, ValueError):
                monthly_rent = Decimal("-1")

            if not hostel_id or not room_number or floor is None or capacity is None or capacity < 1 or monthly_rent < 0:
                flash("Please fill all room fields with valid positive values.", "error")
            else:
                try:
                    if action == "create":
                        cur.execute(
                            "INSERT INTO rooms (hostel_id, room_number, floor, capacity, monthly_rent) VALUES (%s, %s, %s, %s, %s)",
                            (hostel_id, room_number, floor, capacity, str(monthly_rent)),
                        )
                        flash(f"Room {room_number} added.", "success")
                    else:
                        cur.execute(
                            "UPDATE rooms SET hostel_id = %s, room_number = %s, floor = %s, capacity = %s, monthly_rent = %s WHERE room_id = %s",
                            (hostel_id, room_number, floor, capacity, str(monthly_rent), room_id),
                        )
                        flash(f"Room {room_number} updated.", "success")
                    conn.commit()
                except mysql.connector.Error as err:
                    conn.rollback()
                    flash(f"Could not save room: {err.msg}", "error")
        elif action == "delete":
            room_id = request.form.get("room_id", type=int)
            cur.execute("DELETE FROM rooms WHERE room_id = %s", (room_id,))
            conn.commit()
            flash("Room deleted.", "success")
        cur.close()
        return redirect(url_for("rooms"))

    hostel_filter = request.args.get("hostel_id", "").strip()
    availability_filter = request.args.get("availability", "all").strip()

    cur.execute("SELECT * FROM hostels ORDER BY hostel_name")
    hostels_list = cur.fetchall()

    query = """
        SELECT r.*, h.hostel_name, h.gender_type,
               COUNT(a.allocation_id) AS occupied_count
        FROM rooms r
        JOIN hostels h ON r.hostel_id = h.hostel_id
        LEFT JOIN allocations a ON r.room_id = a.room_id AND a.end_date IS NULL
    """
    params = []
    if hostel_filter:
        query += " WHERE r.hostel_id = %s"
        params.append(int(hostel_filter))
    query += " GROUP BY r.room_id, h.hostel_name, h.gender_type ORDER BY h.hostel_name, r.floor, r.room_number"

    cur.execute(query, tuple(params))
    all_rooms = cur.fetchall()
    cur.close()

    filtered_rooms = []
    for r in all_rooms:
        occ = int(r["occupied_count"] or 0)
        cap = int(r["capacity"])
        r["occupied_count"] = occ
        r["available_beds"] = max(0, cap - occ)
        r["is_full"] = occ >= cap
        if availability_filter == "available" and r["is_full"]:
            continue
        if availability_filter == "full" and not r["is_full"]:
            continue
        filtered_rooms.append(r)

    return render_template(
        "rooms.html",
        rooms=filtered_rooms,
        hostels=hostels_list,
        hostel_filter=hostel_filter,
        availability_filter=availability_filter,
    )


@app.route("/students", methods=["GET", "POST"])
@admin_required
def students():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)

    if request.method == "POST":
        action = request.form.get("action", "")
        if action == "create":
            roll_number = request.form.get("roll_number", "").strip()
            name = request.form.get("name", "").strip()
            gender = request.form.get("gender", "")
            department = request.form.get("department", "").strip()
            email = request.form.get("email", "").strip().lower()
            phone = request.form.get("phone", "").strip()
            year_of_study = request.form.get("year_of_study", "1st Year").strip() or "1st Year"
            guardian_name = request.form.get("guardian_name", "").strip()
            emergency_contact = request.form.get("emergency_contact", "").strip()
            home_address = request.form.get("home_address", "").strip()
            portal_password = request.form.get("portal_password", "")
            login_enabled = 1 if request.form.get("login_enabled") == "1" else 0

            if not roll_number or not name or gender not in ("Male", "Female") or not department or not email or "@" not in email or not emergency_contact:
                flash("Roll number, name, gender, department, valid Gmail address, and emergency contact are required.", "error")
            else:
                pw_hash = generate_password_hash(portal_password) if portal_password else None
                try:
                    cur.execute(
                        """
                        INSERT INTO students (
                            roll_number, name, gender, department, email, phone,
                            year_of_study, guardian_name, emergency_contact, home_address,
                            password_hash, login_enabled
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            roll_number, name, gender, department, email, phone,
                            year_of_study, guardian_name, emergency_contact, home_address,
                            pw_hash, login_enabled,
                        ),
                    )
                    conn.commit()
                    flash(f"Student '{name}' ({roll_number}) added.", "success")
                except mysql.connector.Error as err:
                    conn.rollback()
                    flash(f"Could not add student: {err.msg}", "error")
        elif action == "update":
            student_id = request.form.get("student_id", type=int)
            roll_number = request.form.get("roll_number", "").strip()
            name = request.form.get("name", "").strip()
            gender = request.form.get("gender", "")
            department = request.form.get("department", "").strip()
            email = request.form.get("email", "").strip().lower()
            phone = request.form.get("phone", "").strip()
            year_of_study = request.form.get("year_of_study", "1st Year").strip() or "1st Year"
            guardian_name = request.form.get("guardian_name", "").strip()
            emergency_contact = request.form.get("emergency_contact", "").strip()
            home_address = request.form.get("home_address", "").strip()

            if not student_id or not roll_number or not name or gender not in ("Male", "Female") or not department or not email or "@" not in email or not emergency_contact:
                flash("All required student fields including a valid Gmail address must be completed.", "error")
            else:
                try:
                    cur.execute(
                        """
                        UPDATE students
                        SET roll_number=%s, name=%s, gender=%s, department=%s, email=%s, phone=%s,
                            year_of_study=%s, guardian_name=%s, emergency_contact=%s, home_address=%s
                        WHERE student_id=%s
                        """,
                        (
                            roll_number, name, gender, department, email, phone,
                            year_of_study, guardian_name, emergency_contact, home_address, student_id,
                        ),
                    )
                    conn.commit()
                    flash(f"Student '{name}' updated.", "success")
                except mysql.connector.Error as err:
                    conn.rollback()
                    flash(f"Could not update student: {err.msg}", "error")
        elif action == "set_password":
            student_id = request.form.get("student_id", type=int)
            new_password = request.form.get("new_password", "")
            if len(new_password) < 4:
                flash("Student portal password must be at least 4 characters.", "error")
            else:
                cur.execute(
                    "UPDATE students SET password_hash = %s, login_enabled = 1 WHERE student_id = %s",
                    (generate_password_hash(new_password), student_id),
                )
                conn.commit()
                flash("Student portal password updated and login access enabled.", "success")
        elif action == "toggle_login":
            student_id = request.form.get("student_id", type=int)
            cur.execute("SELECT name, login_enabled FROM students WHERE student_id = %s", (student_id,))
            st = cur.fetchone()
            if st:
                new_state = 0 if st["login_enabled"] else 1
                cur.execute("UPDATE students SET login_enabled = %s WHERE student_id = %s", (new_state, student_id))
                conn.commit()
                label = "enabled" if new_state else "disabled"
                flash(f"Portal login {label} for {st['name']}.", "success")
        elif action == "update_portal_controls":
            updates = {
                "student_portal_enabled": "1" if request.form.get("student_portal_enabled") == "1" else "0",
                "student_self_register_enabled": "1" if request.form.get("student_self_register_enabled") == "1" else "0",
                "student_can_lodge_complaints": "1" if request.form.get("student_can_lodge_complaints") == "1" else "0",
                "student_show_fee_ledger": "1" if request.form.get("student_show_fee_ledger") == "1" else "0",
                "student_login_notice": request.form.get("student_login_notice", "").strip()
                or DEFAULT_SETTINGS["student_login_notice"],
            }
            for k, v in updates.items():
                cur.execute(
                    "INSERT INTO app_settings (setting_key, setting_value) VALUES (%s, %s) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)",
                    (k, v),
                )
            conn.commit()
            flash("Student login page controls updated.", "success")
        elif action == "delete":
            student_id = request.form.get("student_id", type=int)
            cur.execute("DELETE FROM students WHERE student_id = %s", (student_id,))
            conn.commit()
            flash("Student record deleted.", "success")

        cur.close()
        return redirect(url_for("students"))

    q = request.args.get("q", "").strip()
    login_filter = request.args.get("login_status", "all").strip()

    query = """
        SELECT s.*,
               r.room_number, h.hostel_name,
               (SELECT COUNT(*) FROM fees f WHERE f.student_id = s.student_id AND f.status = 'Due') AS due_count
        FROM students s
        LEFT JOIN allocations a ON s.student_id = a.student_id AND a.end_date IS NULL
        LEFT JOIN rooms r ON a.room_id = r.room_id
        LEFT JOIN hostels h ON r.hostel_id = h.hostel_id
        WHERE 1=1
    """
    params = []
    if q:
        like_q = f"%{q}%"
        query += " AND (s.name LIKE %s OR s.email LIKE %s OR s.roll_number LIKE %s OR s.department LIKE %s)"
        params.extend([like_q, like_q, like_q, like_q])
    if login_filter == "enabled":
        query += " AND s.login_enabled = 1"
    elif login_filter == "disabled":
        query += " AND s.login_enabled = 0"
    elif login_filter == "no_password":
        query += " AND s.password_hash IS NULL"

    query += " ORDER BY s.student_id ASC"
    cur.execute(query, tuple(params))
    students_list = cur.fetchall()
    cur.close()

    return render_template(
        "students.html",
        students=students_list,
        q=q,
        login_filter=login_filter,
    )


@app.route("/students/<int:student_id>", methods=["GET", "POST"])
@admin_required
def student_detail(student_id):
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)

    if request.method == "POST":
        action = request.form.get("action", "")
        if action == "set_password":
            new_password = request.form.get("new_password", "")
            if len(new_password) < 4:
                flash("Password must be at least 4 characters.", "error")
            else:
                cur.execute(
                    "UPDATE students SET password_hash = %s, login_enabled = 1 WHERE student_id = %s",
                    (generate_password_hash(new_password), student_id),
                )
                conn.commit()
                flash("Student portal password updated.", "success")
        elif action == "toggle_login":
            cur.execute("SELECT login_enabled FROM students WHERE student_id = %s", (student_id,))
            row = cur.fetchone()
            if row:
                new_val = 0 if row["login_enabled"] else 1
                cur.execute("UPDATE students SET login_enabled = %s WHERE student_id = %s", (new_val, student_id))
                conn.commit()
                flash("Student portal access updated.", "success")
        cur.close()
        return redirect(url_for("student_detail", student_id=student_id))

    cur.execute("SELECT * FROM students WHERE student_id = %s", (student_id,))
    student = cur.fetchone()
    if not student:
        cur.close()
        flash("Student not found.", "error")
        return redirect(url_for("students"))

    cur.execute(
        """
        SELECT a.*, r.room_number, r.floor, r.monthly_rent, h.hostel_name, h.gender_type
        FROM allocations a
        JOIN rooms r ON a.room_id = r.room_id
        JOIN hostels h ON r.hostel_id = h.hostel_id
        WHERE a.student_id = %s
        ORDER BY a.start_date DESC, a.allocation_id DESC
        """,
        (student_id,),
    )
    allocations_list = cur.fetchall()

    cur.execute("SELECT * FROM fees WHERE student_id = %s ORDER BY fee_id DESC", (student_id,))
    fees_list = cur.fetchall()

    cur.execute("SELECT * FROM complaints WHERE student_id = %s ORDER BY date_lodged DESC", (student_id,))
    complaints_list = cur.fetchall()
    cur.close()

    return render_template(
        "student_detail.html",
        student=student,
        allocations=allocations_list,
        fees=fees_list,
        complaints=complaints_list,
    )


@app.route("/allocations", methods=["GET", "POST"])
@admin_required
def allocations():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)

    if request.method == "POST":
        action = request.form.get("action", "")
        if action == "create":
            student_id = request.form.get("student_id", type=int)
            room_id = request.form.get("room_id", type=int)
            start_date = request.form.get("start_date", "").strip()
            end_date = request.form.get("end_date", "").strip() or None

            if not student_id or not room_id or not start_date:
                flash("Student, room, and start date are required.", "error")
            else:
                cur.execute("SELECT student_id, name, gender FROM students WHERE student_id = %s", (student_id,))
                student = cur.fetchone()
                cur.execute(
                    """
                    SELECT r.room_id, r.room_number, r.capacity, h.hostel_name, h.gender_type,
                           COUNT(a.allocation_id) AS occupied_count
                    FROM rooms r
                    JOIN hostels h ON r.hostel_id = h.hostel_id
                    LEFT JOIN allocations a ON r.room_id = a.room_id AND a.end_date IS NULL
                    WHERE r.room_id = %s
                    GROUP BY r.room_id, r.room_number, r.capacity, h.hostel_name, h.gender_type
                    """,
                    (room_id,),
                )
                room = cur.fetchone()
                cur.execute(
                    "SELECT COUNT(*) AS cnt FROM allocations WHERE student_id = %s AND end_date IS NULL",
                    (student_id,),
                )
                has_active = cur.fetchone()["cnt"] > 0

                if not student or not room:
                    flash("Selected student or room does not exist.", "error")
                else:
                    error = validate_allocation_rules(
                        student["gender"],
                        room["gender_type"],
                        int(room["occupied_count"]),
                        int(room["capacity"]),
                        has_active and end_date is None,
                    )
                    if error:
                        flash(error, "error")
                    else:
                        cur.execute(
                            "INSERT INTO allocations (student_id, room_id, start_date, end_date) VALUES (%s, %s, %s, %s)",
                            (student_id, room_id, start_date, end_date),
                        )
                        conn.commit()
                        flash(f"Allocated {student['name']} to {room['hostel_name']} Room {room['room_number']}.", "success")
        elif action == "vacate":
            allocation_id = request.form.get("allocation_id", type=int)
            cur.execute("UPDATE allocations SET end_date = %s WHERE allocation_id = %s", (date.today().isoformat(), allocation_id))
            conn.commit()
            flash("Allocation ended and bed released.", "success")
        elif action == "delete":
            allocation_id = request.form.get("allocation_id", type=int)
            cur.execute("DELETE FROM allocations WHERE allocation_id = %s", (allocation_id,))
            conn.commit()
            flash("Allocation record deleted.", "success")
        cur.close()
        return redirect(url_for("allocations"))

    status_filter = request.args.get("status", "active").strip()

    cur.execute("SELECT student_id, roll_number, name, gender, department FROM students ORDER BY name")
    students_list = cur.fetchall()

    cur.execute(
        """
        SELECT r.room_id, r.room_number, r.capacity, r.monthly_rent, h.hostel_name, h.gender_type,
               COUNT(a.allocation_id) AS occupied_count
        FROM rooms r
        JOIN hostels h ON r.hostel_id = h.hostel_id
        LEFT JOIN allocations a ON r.room_id = a.room_id AND a.end_date IS NULL
        GROUP BY r.room_id, r.room_number, r.capacity, r.monthly_rent, h.hostel_name, h.gender_type
        ORDER BY h.hostel_name, r.room_number
        """
    )
    rooms_list = cur.fetchall()

    query = """
        SELECT a.*, s.name AS student_name, s.roll_number, s.gender AS student_gender,
               r.room_number, r.capacity, h.hostel_name, h.gender_type
        FROM allocations a
        JOIN students s ON a.student_id = s.student_id
        JOIN rooms r ON a.room_id = r.room_id
        JOIN hostels h ON r.hostel_id = h.hostel_id
    """
    if status_filter == "active":
        query += " WHERE a.end_date IS NULL"
    elif status_filter == "ended":
        query += " WHERE a.end_date IS NOT NULL"
    query += " ORDER BY a.allocation_id DESC"

    cur.execute(query)
    allocations_list = cur.fetchall()
    cur.close()

    return render_template(
        "allocations.html",
        allocations=allocations_list,
        students=students_list,
        rooms=rooms_list,
        status_filter=status_filter,
    )


@app.route("/fees", methods=["GET", "POST"])
@admin_required
def fees():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)

    if request.method == "POST":
        action = request.form.get("action", "")
        if action in ("create", "update"):
            fee_id = request.form.get("fee_id", type=int)
            student_id = request.form.get("student_id", type=int)
            fee_period = request.form.get("fee_period", "").strip()
            status = request.form.get("status", "Due")
            payment_date = request.form.get("payment_date", "").strip() or None
            try:
                amount = Decimal(request.form.get("amount", "").strip())
            except (InvalidOperation, ValueError):
                amount = Decimal("-1")

            if status == "Paid" and not payment_date:
                payment_date = date.today().isoformat()
            elif status == "Due":
                payment_date = None

            if not student_id or not fee_period or status not in ("Paid", "Due") or amount <= 0:
                flash("Valid student, positive amount, fee period, and status are required.", "error")
            else:
                if action == "create":
                    cur.execute(
                        "INSERT INTO fees (student_id, payment_date, amount, fee_period, status) VALUES (%s, %s, %s, %s, %s)",
                        (student_id, payment_date, str(amount), fee_period, status),
                    )
                    flash("Fee record created.", "success")
                else:
                    cur.execute(
                        "UPDATE fees SET student_id=%s, payment_date=%s, amount=%s, fee_period=%s, status=%s WHERE fee_id=%s",
                        (student_id, payment_date, str(amount), fee_period, status, fee_id),
                    )
                    flash("Fee record updated.", "success")
                conn.commit()
        elif action == "toggle_status":
            fee_id = request.form.get("fee_id", type=int)
            cur.execute("SELECT status FROM fees WHERE fee_id = %s", (fee_id,))
            row = cur.fetchone()
            if row:
                if row["status"] == "Due":
                    cur.execute("UPDATE fees SET status='Paid', payment_date=%s WHERE fee_id=%s", (date.today().isoformat(), fee_id))
                    flash("Fee marked as Paid.", "success")
                else:
                    cur.execute("UPDATE fees SET status='Due', payment_date=NULL WHERE fee_id=%s", (fee_id,))
                    flash("Fee marked as Due.", "success")
                conn.commit()
        elif action == "delete":
            fee_id = request.form.get("fee_id", type=int)
            cur.execute("DELETE FROM fees WHERE fee_id = %s", (fee_id,))
            conn.commit()
            flash("Fee record deleted.", "success")
        cur.close()
        return redirect(url_for("fees"))

    status_filter = request.args.get("status", "All").strip()
    period_filter = request.args.get("fee_period", "").strip()

    cur.execute("SELECT student_id, roll_number, name FROM students ORDER BY name")
    students_list = cur.fetchall()

    cur.execute("SELECT DISTINCT fee_period FROM fees ORDER BY fee_period DESC")
    periods = [r["fee_period"] for r in cur.fetchall()]

    query = """
        SELECT f.*, s.name AS student_name, s.roll_number
        FROM fees f
        JOIN students s ON f.student_id = s.student_id
        WHERE 1=1
    """
    params = []
    if status_filter in ("Paid", "Due"):
        query += " AND f.status = %s"
        params.append(status_filter)
    if period_filter:
        query += " AND f.fee_period = %s"
        params.append(period_filter)
    query += " ORDER BY f.fee_id DESC"

    cur.execute(query, tuple(params))
    fees_list = cur.fetchall()
    cur.close()

    total_paid = sum(float(f["amount"]) for f in fees_list if f["status"] == "Paid")
    total_due = sum(float(f["amount"]) for f in fees_list if f["status"] == "Due")

    return render_template(
        "fees.html",
        fees=fees_list,
        students=students_list,
        periods=periods,
        status_filter=status_filter,
        period_filter=period_filter,
        total_paid=total_paid,
        total_due=total_due,
    )


@app.route("/complaints", methods=["GET", "POST"])
@admin_required
def complaints():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)

    if request.method == "POST":
        action = request.form.get("action", "")
        if action in ("create", "update"):
            complaint_id = request.form.get("complaint_id", type=int)
            student_id = request.form.get("student_id", type=int)
            category = request.form.get("category", "")
            description = request.form.get("description", "").strip()
            date_lodged = request.form.get("date_lodged", "").strip() or date.today().isoformat()
            status = request.form.get("status", "Open")
            if not student_id or category not in ("Electrical", "Plumbing", "Wi-Fi") or not description or status not in ("Open", "Resolved"):
                flash("Valid student, category, description, and status are required.", "error")
            else:
                if action == "create":
                    cur.execute(
                        "INSERT INTO complaints (student_id, category, description, date_lodged, status) VALUES (%s, %s, %s, %s, %s)",
                        (student_id, category, description, date_lodged, status),
                    )
                    flash("Complaint lodged.", "success")
                else:
                    cur.execute(
                        "UPDATE complaints SET student_id=%s, category=%s, description=%s, date_lodged=%s, status=%s WHERE complaint_id=%s",
                        (student_id, category, description, date_lodged, status, complaint_id),
                    )
                    flash("Complaint updated.", "success")
                conn.commit()
        elif action == "toggle_status":
            complaint_id = request.form.get("complaint_id", type=int)
            cur.execute("SELECT status FROM complaints WHERE complaint_id = %s", (complaint_id,))
            row = cur.fetchone()
            if row:
                new_status = "Resolved" if row["status"] == "Open" else "Open"
                cur.execute("UPDATE complaints SET status = %s WHERE complaint_id = %s", (new_status, complaint_id))
                conn.commit()
                flash(f"Complaint marked as {new_status}.", "success")
        elif action == "delete":
            complaint_id = request.form.get("complaint_id", type=int)
            cur.execute("DELETE FROM complaints WHERE complaint_id = %s", (complaint_id,))
            conn.commit()
            flash("Complaint deleted.", "success")
        cur.close()
        return redirect(url_for("complaints"))

    status_filter = request.args.get("status", "All").strip()
    category_filter = request.args.get("category", "All").strip()

    cur.execute("SELECT student_id, roll_number, name FROM students ORDER BY name")
    students_list = cur.fetchall()

    query = """
        SELECT c.*, s.name AS student_name, s.roll_number
        FROM complaints c
        JOIN students s ON c.student_id = s.student_id
        WHERE 1=1
    """
    params = []
    if status_filter in ("Open", "Resolved"):
        query += " AND c.status = %s"
        params.append(status_filter)
    if category_filter in ("Electrical", "Plumbing", "Wi-Fi"):
        query += " AND c.category = %s"
        params.append(category_filter)
    query += " ORDER BY c.date_lodged DESC, c.complaint_id DESC"

    cur.execute(query, tuple(params))
    complaints_list = cur.fetchall()
    cur.close()

    return render_template(
        "complaints.html",
        complaints=complaints_list,
        students=students_list,
        status_filter=status_filter,
        category_filter=category_filter,
    )


@app.route("/settings", methods=["GET", "POST"])
@admin_required
def settings():
    conn = get_db_connection()
    cur = conn.cursor(dictionary=True)
    db_test_result = None

    if request.method == "POST":
        action = request.form.get("action", "save_settings")
        if action == "test_connection":
            try:
                cur.execute("SELECT VERSION() AS ver")
                ver = cur.fetchone()["ver"]
                cur.execute("SELECT COUNT(*) AS cnt FROM students")
                st_cnt = cur.fetchone()["cnt"]
                db_test_result = {
                    "ok": True,
                    "engine": f"MySQL {ver}",
                    "database": get_db_config()["database"],
                    "host": get_db_config()["host"],
                    "message": f"Connected successfully ({st_cnt} student records verified).",
                    "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                }
                flash("Database connection verified.", "success")
            except Exception as exc:
                db_test_result = {
                    "ok": False,
                    "engine": "MySQL",
                    "database": get_db_config()["database"],
                    "host": get_db_config()["host"],
                    "message": str(exc),
                    "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                }
                flash("Database connection test failed.", "error")
        else:
            fields = {
                "system_name": request.form.get("system_name", "").strip() or DEFAULT_SETTINGS["system_name"],
                "university_name": request.form.get("university_name", "").strip() or DEFAULT_SETTINGS["university_name"],
                "active_fee_period": request.form.get("active_fee_period", "").strip() or DEFAULT_SETTINGS["active_fee_period"],
                "default_monthly_rent": request.form.get("default_monthly_rent", "").strip() or DEFAULT_SETTINGS["default_monthly_rent"],
                "currency_symbol": request.form.get("currency_symbol", "").strip() or "$",
                "student_portal_enabled": "1" if request.form.get("student_portal_enabled") == "1" else "0",
                "student_self_register_enabled": "1" if request.form.get("student_self_register_enabled") == "1" else "0",
                "student_can_lodge_complaints": "1" if request.form.get("student_can_lodge_complaints") == "1" else "0",
                "student_show_fee_ledger": "1" if request.form.get("student_show_fee_ledger") == "1" else "0",
                "student_login_notice": request.form.get("student_login_notice", "").strip() or DEFAULT_SETTINGS["student_login_notice"],
            }
            for k, v in fields.items():
                cur.execute(
                    "INSERT INTO app_settings (setting_key, setting_value) VALUES (%s, %s) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)",
                    (k, v),
                )
            conn.commit()
            flash("Application settings saved to database.", "success")
            cur.close()
            return redirect(url_for("settings"))

    cur.close()
    return render_template("settings.html", db_test_result=db_test_result, db_config=get_db_config())


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=os.environ.get("FLASK_ENV") != "production")
