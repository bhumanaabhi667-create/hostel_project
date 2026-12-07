# Hallway — University Hostel Management System

A complete University Hostel Management System built with **Python (Flask)**, **MySQL**, **Jinja2 HTML**, and **CSS**, featuring separate **Admin** and **Student** login portals, admin-controlled student portal access, room capacity and gender-matching allocation validation, fee tracking, complaint management, and Render deployment configuration.

---

## Features

- **Dual Login System**:
  - **Admin Portal (`/admin/login`)**: First-run administrator account setup (or environment-configured credentials via `ADMIN_USERNAME` / `ADMIN_PASSWORD`), plus full CRUD control over hostels, rooms, students, allocations, fees, complaints, settings, and student portal access.
  - **Student Portal (`/student/login` & `/student/portal`)**: Students sign in using their university roll number and admin-issued password to inspect their room allocation, fee ledger, and lodge or track maintenance complaints.
- **Full Admin Controls on Student Login**:
  - Enable or disable the entire Student Login Portal globally, and customize the notice banner shown on `/student/login`.
  - Set or reset any student's portal password, toggle individual student login access (`Active` / `Suspended`), and inspect complete student profiles (`/students/<id>`).
- **Validated Room Allocations**:
  - Prevents allocating a student if the room has reached capacity (`active allocations >= capacity`).
  - Enforces gender matching (`Male` students -> `Boys` hostels, `Female` students -> `Girls` hostels).
  - Prevents double-allocating a student who already has an active room assignment.
- **Live Occupancy, Fee Ledger & Complaints**:
  - Real-time SQL counts for hostels, rooms, available beds, due fees, and open complaints.
  - One-click **Mark Paid / Mark Due** on fee records and **Resolve / Reopen** on complaints.
  - Working persistent settings (`app_settings`) plus a live **Test Database Connection** check.

---

## Local Setup (Python + MySQL)

### 1. Import the MySQL Schema
Ensure MySQL 8.0+ is running locally, then import `schema.sql`:

```bash
mysql -u root -p < schema.sql
```

This creates the `hostel_management` database, all 8 tables (`hostels`, `rooms`, `students`, `allocations`, `fees`, `complaints`, `app_settings`, `admins`), and sample seed data.

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your MySQL credentials:

```bash
cp .env.example .env
```

Edit `.env`:
```ini
SECRET_KEY=your-long-random-secret-key
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=hostel_management
```

### 3. Install Python Dependencies & Run
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

Open `http://127.0.0.1:5000/admin/login` (or `http://127.0.0.1:3000` if `PORT=3000`). On first run, create your administrator account directly in the browser (unless `ADMIN_USERNAME` and `ADMIN_PASSWORD` are set in `.env`), then manage student portal passwords from the **Students** page.

---

## Deploying to Render

1. **Provision a Managed MySQL Database** (e.g., Aiven for MySQL, Railway MySQL, PlanetScale, or Clever Cloud) and run `schema.sql` against it.
2. **Push this repository to GitHub / GitLab**.
3. **Create a Web Service on Render** (or use **New -> Blueprint** with `render.yaml`):
   - **Runtime**: Python 3
   - **Build Command**: `pip install -r requirements.txt`
   - **Start Command**: `gunicorn app:app --bind 0.0.0.0:$PORT --workers 2 --threads 4`
4. **Set Environment Variables in Render Dashboard**:
   - `SECRET_KEY` (auto-generated or strong random string)
   - `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` (`hostel_management`)
   - Optional: `DB_SSL_CA` if your hosted MySQL provider requires TLS CA verification, and `ADMIN_USERNAME` / `ADMIN_PASSWORD`.
5. Deploy! Render automatically binds `$PORT` and serves the Flask app over HTTPS.
