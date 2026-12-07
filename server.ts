import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import dotenv from 'dotenv';
import express, { Request, Response, NextFunction } from 'express';
import nunjucks from 'nunjucks';
import {
  validateAllocationRules,
  normalizePositiveMoney,
  Gender,
  HostelGenderType,
} from './src/lib/hostelRules.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = path.resolve(process.cwd(), 'hostel_management.db');
const SESSION_SECRET = process.env.SECRET_KEY || crypto.randomBytes(32).toString('hex');
const SESSION_COOKIE_NAME = 'hostel_session';

const DEFAULT_SETTINGS: Record<string, string> = {
  system_name: 'Hallway Residence Portal',
  university_name: 'Northbridge University',
  active_fee_period: 'Fall 2026',
  default_monthly_rent: '450.00',
  currency_symbol: '$',
  student_portal_enabled: '1',
  student_self_register_enabled: '1',
  student_login_notice:
    'Sign in with your personal Gmail address and password, or create a new student account with your Gmail.',
  student_can_lodge_complaints: '1',
  student_show_fee_ledger: '1',
};

// ---------------------------------------------------------------------------
// SQLite Database (mirrors schema.sql for live preview)
// ---------------------------------------------------------------------------
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hostels (
      hostel_id INTEGER PRIMARY KEY AUTOINCREMENT,
      hostel_name TEXT NOT NULL UNIQUE,
      gender_type TEXT NOT NULL CHECK (gender_type IN ('Boys', 'Girls'))
    );

    CREATE TABLE IF NOT EXISTS rooms (
      room_id INTEGER PRIMARY KEY AUTOINCREMENT,
      hostel_id INTEGER NOT NULL,
      room_number TEXT NOT NULL,
      floor INTEGER NOT NULL,
      capacity INTEGER NOT NULL,
      monthly_rent REAL NOT NULL,
      FOREIGN KEY (hostel_id) REFERENCES hostels(hostel_id) ON DELETE CASCADE,
      UNIQUE (hostel_id, room_number)
    );

    CREATE TABLE IF NOT EXISTS students (
      student_id INTEGER PRIMARY KEY AUTOINCREMENT,
      roll_number TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      gender TEXT NOT NULL CHECK (gender IN ('Male', 'Female')),
      department TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      year_of_study TEXT NOT NULL DEFAULT '1st Year',
      guardian_name TEXT NOT NULL DEFAULT '',
      emergency_contact TEXT NOT NULL,
      home_address TEXT NOT NULL DEFAULT '',
      password_hash TEXT NULL,
      login_enabled INTEGER NOT NULL DEFAULT 1,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      last_login TEXT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_students_email_lower ON students(LOWER(email));

    CREATE TABLE IF NOT EXISTS allocations (
      allocation_id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      room_id INTEGER NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NULL,
      FOREIGN KEY (student_id) REFERENCES students(student_id) ON DELETE CASCADE,
      FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS fees (
      fee_id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      payment_date TEXT NULL,
      amount REAL NOT NULL,
      fee_period TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Due' CHECK (status IN ('Paid', 'Due')),
      FOREIGN KEY (student_id) REFERENCES students(student_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS complaints (
      complaint_id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('Electrical', 'Plumbing', 'Wi-Fi')),
      description TEXT NOT NULL,
      date_lodged TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Resolved')),
      FOREIGN KEY (student_id) REFERENCES students(student_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admins (
      admin_id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL DEFAULT 'Chief Hostel Warden',
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  const hostelCount = (db.prepare('SELECT COUNT(*) AS cnt FROM hostels').get() as { cnt: number }).cnt;
  if (hostelCount === 0) {
    const insertHostel = db.prepare('INSERT OR IGNORE INTO hostels (hostel_id, hostel_name, gender_type) VALUES (?, ?, ?)');
    insertHostel.run(1, 'Cedar North Hall', 'Boys');
    insertHostel.run(2, "Oakridge Men's Residence", 'Boys');
    insertHostel.run(3, 'Maple Courtyard Hall', 'Girls');
    insertHostel.run(4, "Willow Women's Annex", 'Girls');

    const insertRoom = db.prepare(
      'INSERT OR IGNORE INTO rooms (room_id, hostel_id, room_number, floor, capacity, monthly_rent) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertRoom.run(1, 1, '101', 1, 2, 450.0);
    insertRoom.run(2, 1, '102', 1, 2, 450.0);
    insertRoom.run(3, 1, '201', 2, 3, 390.0);
    insertRoom.run(4, 2, '105', 1, 2, 480.0);
    insertRoom.run(5, 3, '101', 1, 2, 460.0);
    insertRoom.run(6, 3, '204', 2, 2, 460.0);
    insertRoom.run(7, 4, '302', 3, 1, 560.0);

    const demoStudentPasswordHash = hashPassword(process.env.DEMO_STUDENT_PASSWORD || 'Student@123');
    const insertStudent = db.prepare(`
      INSERT OR IGNORE INTO students (
        student_id, roll_number, name, gender, department, email, phone,
        year_of_study, guardian_name, emergency_contact, home_address, password_hash, login_enabled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertStudent.run(1, 'CS2026-001', 'Aarav Mehta', 'Male', 'Computer Science', 'aarav.mehta.cs26@gmail.com', '+1-555-0141', '2nd Year', 'Rajesh Mehta', '+1-555-0191', '428 Pine Crest Ave, Seattle, WA', demoStudentPasswordHash, 1);
    insertStudent.run(2, 'EE2026-014', 'Daniel Brooks', 'Male', 'Electrical Engineering', 'daniel.brooks.ee26@gmail.com', '+1-555-0142', '3rd Year', 'Claire Brooks', '+1-555-0192', '910 Harbor Ridge Rd, Portland, OR', demoStudentPasswordHash, 1);
    insertStudent.run(3, 'ME2026-009', 'Rohan Kulkarni', 'Male', 'Mechanical Engineering', 'rohan.kulkarni.me26@gmail.com', '+1-555-0143', '1st Year', 'Sunita Kulkarni', '+1-555-0193', '175 Meadowbrook Ln, Austin, TX', null, 1);
    insertStudent.run(4, 'CS2026-018', 'Ananya Rao', 'Female', 'Computer Science', 'ananya.rao.cs26@gmail.com', '+1-555-0144', '2nd Year', 'Vikram Rao', '+1-555-0194', '612 Birchwood Ct, San Jose, CA', demoStudentPasswordHash, 1);
    insertStudent.run(5, 'BT2026-005', 'Sophia Lin', 'Female', 'Biotechnology', 'sophia.lin.bt26@gmail.com', '+1-555-0145', '4th Year', 'Michael Lin', '+1-555-0195', '84 Sunset Terrace, Sacramento, CA', null, 1);
    insertStudent.run(6, 'AR2026-011', 'Maya Patel', 'Female', 'Architecture', 'maya.patel.ar26@gmail.com', '+1-555-0146', '3rd Year', 'Neha Patel', '+1-555-0196', '305 Oak Hollow Dr, Denver, CO', null, 0);

    const insertAlloc = db.prepare('INSERT OR IGNORE INTO allocations (allocation_id, student_id, room_id, start_date, end_date) VALUES (?, ?, ?, ?, ?)');
    insertAlloc.run(1, 1, 1, '2026-08-20', null);
    insertAlloc.run(2, 2, 1, '2026-08-21', null);
    insertAlloc.run(3, 3, 2, '2026-09-01', null);
    insertAlloc.run(4, 4, 5, '2026-08-20', null);
    insertAlloc.run(5, 5, 6, '2026-08-22', null);

    const insertFee = db.prepare('INSERT OR IGNORE INTO fees (fee_id, student_id, payment_date, amount, fee_period, status) VALUES (?, ?, ?, ?, ?, ?)');
    insertFee.run(1, 1, '2026-09-02', 450.0, 'Fall 2026', 'Paid');
    insertFee.run(2, 2, null, 450.0, 'Fall 2026', 'Due');
    insertFee.run(3, 3, null, 450.0, 'Fall 2026', 'Due');
    insertFee.run(4, 4, '2026-09-04', 460.0, 'Fall 2026', 'Paid');
    insertFee.run(5, 5, '2026-09-05', 460.0, 'Fall 2026', 'Paid');
    insertFee.run(6, 6, null, 560.0, 'Fall 2026', 'Due');

    const insertComp = db.prepare('INSERT OR IGNORE INTO complaints (complaint_id, student_id, category, description, date_lodged, status) VALUES (?, ?, ?, ?, ?, ?)');
    insertComp.run(1, 1, 'Wi-Fi', 'Intermittent packet loss on Cedar North 1st floor access point after 9 PM.', '2026-11-28', 'Open');
    insertComp.run(2, 2, 'Electrical', 'Overhead desk lamp ballast flickers in Room 101.', '2026-11-22', 'Resolved');
    insertComp.run(3, 4, 'Plumbing', 'Low hot water pressure in Maple Courtyard Room 101 washroom.', '2026-12-01', 'Open');
  }

  const upsertSetting = db.prepare('INSERT OR IGNORE INTO app_settings (setting_key, setting_value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    upsertSetting.run(k, v);
  }
}

initDatabase();

// ---------------------------------------------------------------------------
// Security & Session Helpers
// ---------------------------------------------------------------------------
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string | null): boolean {
  if (!storedHash || !storedHash.startsWith('scrypt:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, hashHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface SessionData {
  admin_username?: string;
  admin_name?: string;
  student_id?: number;
  student_name?: string;
  flashes?: Array<[string, string]>;
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie || '';
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function signSession(data: SessionData): string {
  const payload = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function readSession(req: Request): SessionData {
  const cookies = parseCookies(req);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) return {};
  const dotIdx = raw.indexOf('.');
  if (dotIdx === -1) return {};
  const payload = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return {};
  }
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as SessionData;
  } catch {
    return {};
  }
}

function writeSessionCookie(req: Request, res: Response, data: SessionData) {
  const token = encodeURIComponent(signSession(data));
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const flags = isHttps
    ? 'HttpOnly; Path=/; SameSite=None; Secure; Partitioned'
    : 'HttpOnly; Path=/; SameSite=Lax';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=${token}; ${flags}`);
}

interface AppRequest extends Request {
  sessionData: SessionData;
  flashQueue: Array<[string, string]>;
}

function pushFlash(req: AppRequest, res: Response, category: 'success' | 'error', message: string) {
  const flashes = req.sessionData.flashes ? [...req.sessionData.flashes] : [];
  flashes.push([category, message]);
  req.sessionData.flashes = flashes;
  writeSessionCookie(req, res, req.sessionData);
}

function fetchSettings(): Record<string, string> {
  const settings = { ...DEFAULT_SETTINGS };
  const rows = db.prepare('SELECT setting_key, setting_value FROM app_settings').all() as Array<{
    setting_key: string;
    setting_value: string;
  }>;
  for (const row of rows) {
    settings[row.setting_key] = row.setting_value;
  }
  return settings;
}

function hasAdminAccount(): boolean {
  const envUser = (process.env.ADMIN_USERNAME || '').trim();
  const envPass = (process.env.ADMIN_PASSWORD || '').trim();
  if (envUser && envPass) return true;
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM admins').get() as { cnt: number };
  return row.cnt > 0;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function nowIso(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

// ---------------------------------------------------------------------------
// Express + Nunjucks Setup
// ---------------------------------------------------------------------------
const app = express();
app.set('trust proxy', 1);
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.use('/static', express.static(path.resolve(process.cwd(), 'static')));

const nunjucksEnv = nunjucks.configure(path.resolve(process.cwd(), 'templates'), {
  autoescape: true,
  express: app,
  noCache: true,
});

nunjucksEnv.addFilter('money', (val: unknown) => {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return '0.00';
  return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
});

nunjucksEnv.addFilter('string', (val: unknown) => String(val ?? ''));

function urlFor(endpoint: string, kwargs?: Record<string, unknown>): string {
  const params: Record<string, string> = {};
  if (kwargs && typeof kwargs === 'object') {
    for (const [k, v] of Object.entries(kwargs)) {
      if (k === '__keywords' || v === undefined || v === null || v === '') continue;
      params[k] = String(v);
    }
  }
  if (endpoint === 'static') {
    return `/static/${params.filename || ''}`;
  }
  const routeMap: Record<string, string> = {
    dashboard: '/',
    hostels: '/hostels',
    rooms: '/rooms',
    students: '/students',
    allocations: '/allocations',
    fees: '/fees',
    complaints: '/complaints',
    settings: '/settings',
    admin_login: '/admin/login',
    admin_logout: '/admin/logout',
    student_login: '/student/login',
    student_register: '/student/register',
    student_logout: '/student/logout',
    student_portal: '/student/portal',
  };
  let basePath = routeMap[endpoint] || '/';
  if (endpoint === 'student_detail') {
    basePath = `/students/${params.student_id || ''}`;
    delete params.student_id;
  }
  const qs = new URLSearchParams(params).toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

app.use((req: Request, res: Response, next: NextFunction) => {
  const appReq = req as AppRequest;
  const sess = readSession(req);
  const outgoingFlashes = Array.isArray(sess.flashes) ? sess.flashes : [];
  if (outgoingFlashes.length > 0) {
    delete sess.flashes;
    writeSessionCookie(req, res, sess);
  }
  appReq.sessionData = sess;
  appReq.flashQueue = outgoingFlashes;

  res.locals.url_for = urlFor;
  res.locals.get_flashed_messages = (_withCategories?: boolean) => appReq.flashQueue;
  res.locals.app_settings = fetchSettings();
  res.locals.current_admin = sess.admin_username || null;
  res.locals.current_admin_name = sess.admin_name || null;
  res.locals.current_student_id = sess.student_id || null;
  res.locals.current_student_name = sess.student_name || null;
  res.locals.current_path = req.path;
  res.locals.today_iso = todayIso();
  next();
});

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const appReq = req as AppRequest;
  if (!appReq.sessionData.admin_username) {
    if (hasAdminAccount()) {
      pushFlash(appReq, res, 'error', 'Please sign in as an administrator to continue.');
    }
    return res.redirect('/admin/login');
  }
  next();
}

function requireStudent(req: Request, res: Response, next: NextFunction) {
  const appReq = req as AppRequest;
  if (!appReq.sessionData.student_id) {
    pushFlash(appReq, res, 'error', 'Please sign in with your student Gmail and password to access the student portal.');
    return res.redirect('/student/login');
  }
  const settings = fetchSettings();
  if (settings.student_portal_enabled !== '1') {
    delete appReq.sessionData.student_id;
    delete appReq.sessionData.student_name;
    pushFlash(appReq, res, 'error', 'The student portal has been temporarily disabled by the Hostel Administrator.');
    return res.redirect('/student/login');
  }
  const st = db
    .prepare('SELECT student_id, login_enabled FROM students WHERE student_id = ?')
    .get(appReq.sessionData.student_id) as { student_id: number; login_enabled: number } | undefined;
  if (!st || !st.login_enabled) {
    delete appReq.sessionData.student_id;
    delete appReq.sessionData.student_name;
    pushFlash(appReq, res, 'error', 'Your student login access has been disabled by the Hostel Administrator.');
    return res.redirect('/student/login');
  }
  next();
}

// ---------------------------------------------------------------------------
// Health Check
// ---------------------------------------------------------------------------
app.get('/health', (_req, res) => {
  try {
    db.prepare('SELECT 1 AS ok').get();
    res.json({ status: 'ok', database: 'connected' });
  } catch (err) {
    res.status(500).json({ status: 'error', detail: String(err) });
  }
});

// ---------------------------------------------------------------------------
// Admin & Student Login Routes
// ---------------------------------------------------------------------------
app.get('/admin/login', (req, res) => {
  const appReq = req as AppRequest;
  if (appReq.sessionData.admin_username) return res.redirect('/');
  res.render('admin_login.html', { setup_required: !hasAdminAccount() });
});

app.post('/admin/login', (req, res) => {
  const appReq = req as AppRequest;
  if (appReq.sessionData.admin_username) return res.redirect('/');
  const setupRequired = !hasAdminAccount();
  const action = String(req.body.action || 'login');
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');

  if (action === 'setup') {
    if (!setupRequired) {
      pushFlash(appReq, res, 'error', 'An administrator account already exists. Please sign in.');
      return res.redirect('/admin/login');
    }
    const fullName = String(req.body.full_name || '').trim() || 'Chief Hostel Warden';
    const confirmPassword = String(req.body.confirm_password || '');
    if (username.length < 3) {
      pushFlash(appReq, res, 'error', 'Admin username must be at least 3 characters.');
      return res.redirect('/admin/login');
    }
    if (password.length < 6) {
      pushFlash(appReq, res, 'error', 'Password must be at least 6 characters.');
      return res.redirect('/admin/login');
    }
    if (password !== confirmPassword) {
      pushFlash(appReq, res, 'error', 'Passwords do not match.');
      return res.redirect('/admin/login');
    }
    db.prepare('INSERT INTO admins (username, full_name, password_hash) VALUES (?, ?, ?)').run(
      username,
      fullName,
      hashPassword(password),
    );
    appReq.sessionData.admin_username = username;
    appReq.sessionData.admin_name = fullName;
    pushFlash(appReq, res, 'success', 'Administrator account created and signed in.');
    return res.redirect('/');
  }

  const envUser = (process.env.ADMIN_USERNAME || '').trim();
  const envPass = (process.env.ADMIN_PASSWORD || '').trim();
  if (envUser && envPass && username === envUser && password === envPass) {
    appReq.sessionData.admin_username = envUser;
    appReq.sessionData.admin_name = 'Hostel Administrator';
    pushFlash(appReq, res, 'success', 'Signed in as administrator.');
    return res.redirect('/');
  }

  const admin = db
    .prepare('SELECT admin_id, username, full_name, password_hash FROM admins WHERE username = ?')
    .get(username) as { admin_id: number; username: string; full_name: string; password_hash: string } | undefined;

  if (admin && verifyPassword(password, admin.password_hash)) {
    appReq.sessionData.admin_username = admin.username;
    appReq.sessionData.admin_name = admin.full_name;
    pushFlash(appReq, res, 'success', `Welcome back, ${admin.full_name}.`);
    return res.redirect('/');
  }

  pushFlash(appReq, res, 'error', 'Invalid administrator username or password.');
  return res.redirect('/admin/login');
});

app.all('/admin/logout', (req, res) => {
  const appReq = req as AppRequest;
  delete appReq.sessionData.admin_username;
  delete appReq.sessionData.admin_name;
  pushFlash(appReq, res, 'success', 'Signed out of administrator session.');
  res.redirect('/admin/login');
});

app.get('/student/login', (req, res) => {
  const appReq = req as AppRequest;
  if (appReq.sessionData.student_id) return res.redirect('/student/portal');
  const settings = fetchSettings();
  const prefillEmail = String(req.query.email || '').trim().toLowerCase();
  res.render('student_login.html', {
    portal_enabled: settings.student_portal_enabled === '1',
    prefill_email: prefillEmail,
  });
});

app.post('/student/login', (req, res) => {
  const appReq = req as AppRequest;
  const settings = fetchSettings();
  const portalEnabled = settings.student_portal_enabled === '1';
  if (!portalEnabled) {
    pushFlash(appReq, res, 'error', 'Student portal login is currently disabled by the Hostel Administrator.');
    return res.redirect('/student/login');
  }

  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email || !email.includes('@') || !password) {
    pushFlash(appReq, res, 'error', 'Please enter both your Gmail address and password.');
    return res.redirect(urlFor('student_login', { email }));
  }

  const student = db
    .prepare('SELECT student_id, roll_number, email, name, password_hash, login_enabled FROM students WHERE LOWER(email) = ?')
    .get(email) as
    | { student_id: number; roll_number: string; email: string; name: string; password_hash: string | null; login_enabled: number }
    | undefined;

  if (!student) {
    pushFlash(
      appReq,
      res,
      'error',
      'No student account found for that Gmail address. Switch to Create New Account to register with this Gmail.',
    );
    return res.redirect(urlFor('student_login', { email }));
  }
  if (!student.login_enabled) {
    pushFlash(appReq, res, 'error', 'Your student login account is disabled. Please contact the Hostel Office.');
    return res.redirect(urlFor('student_login', { email }));
  }
  if (!student.password_hash) {
    pushFlash(appReq, res, 'error', 'Your portal password has not been set yet. Ask the Hostel Administrator to issue one.');
    return res.redirect(urlFor('student_login', { email }));
  }
  if (!verifyPassword(password, student.password_hash)) {
    pushFlash(appReq, res, 'error', 'Incorrect password. Please try again or contact the Hostel Office for a reset.');
    return res.redirect(urlFor('student_login', { email }));
  }

  db.prepare('UPDATE students SET last_login = ? WHERE student_id = ?').run(nowIso(), student.student_id);
  appReq.sessionData.student_id = student.student_id;
  appReq.sessionData.student_name = student.name;
  pushFlash(appReq, res, 'success', `Signed in as ${student.name} (${student.email}).`);
  return res.redirect('/student/portal');
});

app.get('/student/register', (req, res) => {
  const appReq = req as AppRequest;
  if (appReq.sessionData.student_id) return res.redirect('/student/portal');
  const settings = fetchSettings();
  const prefillEmail = String(req.query.email || '').trim().toLowerCase();
  res.render('student_register.html', {
    portal_enabled: settings.student_portal_enabled === '1',
    self_register_enabled: settings.student_self_register_enabled === '1',
    prefill_email: prefillEmail,
  });
});

app.post('/student/register', (req, res) => {
  const appReq = req as AppRequest;
  if (appReq.sessionData.student_id) return res.redirect('/student/portal');
  const settings = fetchSettings();
  const portalEnabled = settings.student_portal_enabled === '1';
  const selfRegisterEnabled = settings.student_self_register_enabled === '1';

  if (!portalEnabled || !selfRegisterEnabled) {
    pushFlash(appReq, res, 'error', 'New student account creation is currently disabled by the Hostel Administrator.');
    return res.redirect('/student/register');
  }

  const email = String(req.body.email || '').trim().toLowerCase();
  const name = String(req.body.name || '').trim();
  const rollNumber = String(req.body.roll_number || '').trim();
  const gender = String(req.body.gender || '');
  const department = String(req.body.department || '').trim();
  const yearOfStudy = String(req.body.year_of_study || '1st Year').trim() || '1st Year';
  const emergencyContact = String(req.body.emergency_contact || '').trim();
  const phone = String(req.body.phone || '').trim();
  const guardianName = String(req.body.guardian_name || '').trim();
  const password = String(req.body.password || '');
  const confirmPassword = String(req.body.confirm_password || '');

  const domainPart = email.split('@')[1] || '';
  if (!email || !email.includes('@') || !domainPart.includes('.')) {
    pushFlash(appReq, res, 'error', 'Please enter a valid Gmail address.');
    return res.redirect(urlFor('student_register', { email }));
  }

  if (!name || !rollNumber || !['Male', 'Female'].includes(gender) || !department || !emergencyContact) {
    pushFlash(appReq, res, 'error', 'Full name, roll number, gender, department, and emergency contact are required.');
    return res.redirect(urlFor('student_register', { email }));
  }

  if (password.length < 6) {
    pushFlash(appReq, res, 'error', 'Password must be at least 6 characters.');
    return res.redirect(urlFor('student_register', { email }));
  }

  if (password !== confirmPassword) {
    pushFlash(appReq, res, 'error', 'Passwords do not match.');
    return res.redirect(urlFor('student_register', { email }));
  }

  const existingByEmail = db.prepare('SELECT student_id FROM students WHERE LOWER(email) = ?').get(email) as
    | { student_id: number }
    | undefined;
  if (existingByEmail) {
    pushFlash(appReq, res, 'error', 'An account with that Gmail address already exists. Please sign in with your password.');
    return res.redirect(urlFor('student_login', { email }));
  }

  const existingByRoll = db.prepare('SELECT student_id FROM students WHERE roll_number = ?').get(rollNumber) as
    | { student_id: number }
    | undefined;
  if (existingByRoll) {
    pushFlash(
      appReq,
      res,
      'error',
      'That roll number is already registered. Contact the Hostel Office or sign in with your existing Gmail.',
    );
    return res.redirect(urlFor('student_register', { email }));
  }

  try {
    const result = db
      .prepare(`
        INSERT INTO students (
          roll_number, name, gender, department, email, phone,
          year_of_study, guardian_name, emergency_contact, home_address,
          password_hash, login_enabled, last_login
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `)
      .run(
        rollNumber,
        name,
        gender,
        department,
        email,
        phone,
        yearOfStudy,
        guardianName,
        emergencyContact,
        '',
        hashPassword(password),
        nowIso(),
      );

    const newStudentId = Number(result.lastInsertRowid);
    appReq.sessionData.student_id = newStudentId;
    appReq.sessionData.student_name = name;
    pushFlash(appReq, res, 'success', `Welcome, ${name}! Your student account (${email}) has been created and signed in.`);
    return res.redirect('/student/portal');
  } catch (err) {
    pushFlash(appReq, res, 'error', `Could not create student account: ${String(err)}`);
    return res.redirect(urlFor('student_register', { email }));
  }
});

app.all('/student/logout', (req, res) => {
  const appReq = req as AppRequest;
  delete appReq.sessionData.student_id;
  delete appReq.sessionData.student_name;
  pushFlash(appReq, res, 'success', 'Signed out of student portal.');
  res.redirect('/student/login');
});

app.get('/student/portal', requireStudent, (req, res) => {
  const appReq = req as AppRequest;
  const studentId = appReq.sessionData.student_id!;
  const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(studentId);
  const activeAllocation = db
    .prepare(`
      SELECT a.*, r.room_number, r.floor, r.capacity, r.monthly_rent, h.hostel_name, h.gender_type
      FROM allocations a
      JOIN rooms r ON a.room_id = r.room_id
      JOIN hostels h ON r.hostel_id = h.hostel_id
      WHERE a.student_id = ? AND a.end_date IS NULL
      ORDER BY a.start_date DESC
      LIMIT 1
    `)
    .get(studentId) as { room_id: number } | undefined;

  const roommates = activeAllocation
    ? db
        .prepare(`
          SELECT s.name, s.roll_number, s.department
          FROM allocations a
          JOIN students s ON a.student_id = s.student_id
          WHERE a.room_id = ? AND a.end_date IS NULL AND s.student_id <> ?
        `)
        .all(activeAllocation.room_id, studentId)
    : [];

  const fees = db.prepare('SELECT * FROM fees WHERE student_id = ? ORDER BY fee_id DESC').all(studentId);
  const complaints = db
    .prepare('SELECT * FROM complaints WHERE student_id = ? ORDER BY date_lodged DESC, complaint_id DESC')
    .all(studentId);

  res.render('student_portal.html', {
    student,
    active_allocation: activeAllocation || null,
    roommates,
    fees,
    complaints,
  });
});

app.post('/student/portal', requireStudent, (req, res) => {
  const appReq = req as AppRequest;
  const studentId = appReq.sessionData.student_id!;
  const settings = fetchSettings();
  const action = String(req.body.action || '');

  if (action === 'lodge_complaint') {
    if (settings.student_can_lodge_complaints !== '1') {
      pushFlash(appReq, res, 'error', 'Complaint submission from the student portal is currently disabled by the admin.');
    } else {
      const category = String(req.body.category || '');
      const description = String(req.body.description || '').trim();
      if (!['Electrical', 'Plumbing', 'Wi-Fi'].includes(category) || !description) {
        pushFlash(appReq, res, 'error', 'Please select a category and enter a complaint description.');
      } else {
        db.prepare(
          "INSERT INTO complaints (student_id, category, description, date_lodged, status) VALUES (?, ?, ?, ?, 'Open')",
        ).run(studentId, category, description, todayIso());
        pushFlash(appReq, res, 'success', 'Your maintenance complaint has been logged.');
      }
    }
  } else if (action === 'change_password') {
    const currentPw = String(req.body.current_password || '');
    const newPw = String(req.body.new_password || '');
    const confirmPw = String(req.body.confirm_password || '');
    const row = db.prepare('SELECT password_hash FROM students WHERE student_id = ?').get(studentId) as
      | { password_hash: string | null }
      | undefined;
    if (!row || !verifyPassword(currentPw, row.password_hash)) {
      pushFlash(appReq, res, 'error', 'Current password is incorrect.');
    } else if (newPw.length < 6 || newPw !== confirmPw) {
      pushFlash(appReq, res, 'error', 'New passwords must match and be at least 6 characters.');
    } else {
      db.prepare('UPDATE students SET password_hash = ?, must_change_password = 0 WHERE student_id = ?').run(
        hashPassword(newPw),
        studentId,
      );
      pushFlash(appReq, res, 'success', 'Your portal password has been updated.');
    }
  }
  res.redirect('/student/portal');
});

// ---------------------------------------------------------------------------
// Admin Dashboard & Core Modules
// ---------------------------------------------------------------------------
app.get('/', requireAdmin, (_req, res) => {
  const totalHostels = (db.prepare('SELECT COUNT(*) AS cnt FROM hostels').get() as { cnt: number }).cnt;
  const roomStats = db
    .prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(capacity), 0) AS total_cap FROM rooms')
    .get() as { cnt: number; total_cap: number };
  const occupiedBeds = (
    db.prepare('SELECT COUNT(*) AS cnt FROM allocations WHERE end_date IS NULL').get() as { cnt: number }
  ).cnt;
  const availableRooms = (
    db
      .prepare(`
        SELECT COUNT(*) AS cnt FROM (
          SELECT r.room_id, r.capacity, COUNT(a.allocation_id) AS occ
          FROM rooms r
          LEFT JOIN allocations a ON r.room_id = a.room_id AND a.end_date IS NULL
          GROUP BY r.room_id, r.capacity
          HAVING occ < r.capacity
        )
      `)
      .get() as { cnt: number }
  ).cnt;
  const totalStudents = (db.prepare('SELECT COUNT(*) AS cnt FROM students').get() as { cnt: number }).cnt;
  const feeStats = db
    .prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_due FROM fees WHERE status = 'Due'")
    .get() as { cnt: number; total_due: number };
  const openComplaints = (
    db.prepare("SELECT COUNT(*) AS cnt FROM complaints WHERE status = 'Open'").get() as { cnt: number }
  ).cnt;

  const hostelSummary = db
    .prepare(`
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
    `)
    .all();

  const recentDueFees = db
    .prepare(`
      SELECT f.*, s.name AS student_name, s.roll_number
      FROM fees f
      JOIN students s ON f.student_id = s.student_id
      WHERE f.status = 'Due'
      ORDER BY f.fee_id DESC
      LIMIT 5
    `)
    .all();

  const recentOpenComplaints = db
    .prepare(`
      SELECT c.*, s.name AS student_name, s.roll_number
      FROM complaints c
      JOIN students s ON c.student_id = s.student_id
      WHERE c.status = 'Open'
      ORDER BY c.date_lodged DESC, c.complaint_id DESC
      LIMIT 5
    `)
    .all();

  res.render('dashboard.html', {
    metrics: {
      total_hostels: totalHostels,
      total_rooms: roomStats.cnt,
      total_capacity: Number(roomStats.total_cap || 0),
      occupied_beds: occupiedBeds,
      available_beds: Math.max(0, Number(roomStats.total_cap || 0) - occupiedBeds),
      available_rooms: availableRooms,
      total_students: totalStudents,
      due_fees_count: feeStats.cnt,
      due_fees_amount: Number(feeStats.total_due || 0),
      open_complaints: openComplaints,
    },
    hostel_summary: hostelSummary,
    recent_due_fees: recentDueFees,
    recent_open_complaints: recentOpenComplaints,
  });
});

// Hostels CRUD
app.get('/hostels', requireAdmin, (_req, res) => {
  const hostels = db
    .prepare(`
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
    `)
    .all();
  res.render('hostels.html', { hostels });
});

app.post('/hostels', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const action = String(req.body.action || '');
  if (action === 'create') {
    const hostelName = String(req.body.hostel_name || '').trim();
    const genderType = String(req.body.gender_type || '');
    if (!hostelName || !['Boys', 'Girls'].includes(genderType)) {
      pushFlash(appReq, res, 'error', 'Hostel name and valid gender type (Boys/Girls) are required.');
    } else {
      try {
        db.prepare('INSERT INTO hostels (hostel_name, gender_type) VALUES (?, ?)').run(hostelName, genderType);
        pushFlash(appReq, res, 'success', `Hostel '${hostelName}' added.`);
      } catch (err) {
        pushFlash(appReq, res, 'error', `Could not add hostel: ${String(err)}`);
      }
    }
  } else if (action === 'update') {
    const hostelId = Number(req.body.hostel_id);
    const hostelName = String(req.body.hostel_name || '').trim();
    const genderType = String(req.body.gender_type || '');
    if (!hostelId || !hostelName || !['Boys', 'Girls'].includes(genderType)) {
      pushFlash(appReq, res, 'error', 'Valid hostel ID, name, and gender type are required.');
    } else {
      try {
        db.prepare('UPDATE hostels SET hostel_name = ?, gender_type = ? WHERE hostel_id = ?').run(
          hostelName,
          genderType,
          hostelId,
        );
        pushFlash(appReq, res, 'success', `Hostel '${hostelName}' updated.`);
      } catch (err) {
        pushFlash(appReq, res, 'error', `Could not update hostel: ${String(err)}`);
      }
    }
  } else if (action === 'delete') {
    const hostelId = Number(req.body.hostel_id);
    db.prepare('DELETE FROM hostels WHERE hostel_id = ?').run(hostelId);
    pushFlash(appReq, res, 'success', 'Hostel block deleted.');
  }
  res.redirect('/hostels');
});

// Rooms CRUD
app.get('/rooms', requireAdmin, (req, res) => {
  const hostelFilter = String(req.query.hostel_id || '').trim();
  const availabilityFilter = String(req.query.availability || 'all').trim();
  const hostels = db.prepare('SELECT * FROM hostels ORDER BY hostel_name').all();

  let query = `
    SELECT r.*, h.hostel_name, h.gender_type,
           COUNT(a.allocation_id) AS occupied_count
    FROM rooms r
    JOIN hostels h ON r.hostel_id = h.hostel_id
    LEFT JOIN allocations a ON r.room_id = a.room_id AND a.end_date IS NULL
  `;
  const params: Array<string | number> = [];
  if (hostelFilter) {
    query += ' WHERE r.hostel_id = ?';
    params.push(Number(hostelFilter));
  }
  query += ' GROUP BY r.room_id, h.hostel_name, h.gender_type ORDER BY h.hostel_name, r.floor, r.room_number';

  const rawRooms = db.prepare(query).all(...params) as Array<Record<string, unknown>>;
  const filteredRooms = rawRooms
    .map((r) => {
      const occ = Number(r.occupied_count || 0);
      const cap = Number(r.capacity || 0);
      return {
        ...r,
        occupied_count: occ,
        available_beds: Math.max(0, cap - occ),
        is_full: occ >= cap,
      };
    })
    .filter((r) => {
      if (availabilityFilter === 'available') return !r.is_full;
      if (availabilityFilter === 'full') return r.is_full;
      return true;
    });

  res.render('rooms.html', {
    rooms: filteredRooms,
    hostels,
    hostel_filter: hostelFilter,
    availability_filter: availabilityFilter,
  });
});

app.post('/rooms', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const action = String(req.body.action || '');
  if (action === 'create' || action === 'update') {
    const roomId = Number(req.body.room_id);
    const hostelId = Number(req.body.hostel_id);
    const roomNumber = String(req.body.room_number || '').trim();
    const floor = Number(req.body.floor);
    const capacity = Number(req.body.capacity);
    const monthlyRent = normalizePositiveMoney(String(req.body.monthly_rent || ''));

    if (!hostelId || !roomNumber || !Number.isInteger(floor) || !Number.isInteger(capacity) || capacity < 1 || monthlyRent === null) {
      pushFlash(appReq, res, 'error', 'Please fill all room fields with valid positive values.');
    } else {
      try {
        if (action === 'create') {
          db.prepare(
            'INSERT INTO rooms (hostel_id, room_number, floor, capacity, monthly_rent) VALUES (?, ?, ?, ?, ?)',
          ).run(hostelId, roomNumber, floor, capacity, monthlyRent);
          pushFlash(appReq, res, 'success', `Room ${roomNumber} added.`);
        } else {
          db.prepare(
            'UPDATE rooms SET hostel_id = ?, room_number = ?, floor = ?, capacity = ?, monthly_rent = ? WHERE room_id = ?',
          ).run(hostelId, roomNumber, floor, capacity, monthlyRent, roomId);
          pushFlash(appReq, res, 'success', `Room ${roomNumber} updated.`);
        }
      } catch (err) {
        pushFlash(appReq, res, 'error', `Could not save room: ${String(err)}`);
      }
    }
  } else if (action === 'delete') {
    db.prepare('DELETE FROM rooms WHERE room_id = ?').run(Number(req.body.room_id));
    pushFlash(appReq, res, 'success', 'Room deleted.');
  }
  res.redirect('/rooms');
});

// Students CRUD & Login Controls
app.get('/students', requireAdmin, (req, res) => {
  const q = String(req.query.q || '').trim();
  const loginFilter = String(req.query.login_status || 'all').trim();

  let query = `
    SELECT s.*,
           r.room_number, h.hostel_name,
           (SELECT COUNT(*) FROM fees f WHERE f.student_id = s.student_id AND f.status = 'Due') AS due_count
    FROM students s
    LEFT JOIN allocations a ON s.student_id = a.student_id AND a.end_date IS NULL
    LEFT JOIN rooms r ON a.room_id = r.room_id
    LEFT JOIN hostels h ON r.hostel_id = h.hostel_id
    WHERE 1=1
  `;
  const params: Array<string> = [];
  if (q) {
    const like = `%${q}%`;
    query += ' AND (s.name LIKE ? OR s.email LIKE ? OR s.roll_number LIKE ? OR s.department LIKE ?)';
    params.push(like, like, like, like);
  }
  if (loginFilter === 'enabled') query += ' AND s.login_enabled = 1';
  else if (loginFilter === 'disabled') query += ' AND s.login_enabled = 0';
  else if (loginFilter === 'no_password') query += ' AND s.password_hash IS NULL';

  query += ' ORDER BY s.student_id ASC';
  const students = db.prepare(query).all(...params);
  res.render('students.html', { students, q, login_filter: loginFilter });
});

app.post('/students', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const action = String(req.body.action || '');

  if (action === 'create') {
    const rollNumber = String(req.body.roll_number || '').trim();
    const name = String(req.body.name || '').trim();
    const gender = String(req.body.gender || '');
    const department = String(req.body.department || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const yearOfStudy = String(req.body.year_of_study || '1st Year').trim() || '1st Year';
    const guardianName = String(req.body.guardian_name || '').trim();
    const emergencyContact = String(req.body.emergency_contact || '').trim();
    const homeAddress = String(req.body.home_address || '').trim();
    const portalPassword = String(req.body.portal_password || '');
    const loginEnabled = req.body.login_enabled === '1' ? 1 : 0;

    if (!rollNumber || !name || !['Male', 'Female'].includes(gender) || !department || !email || !email.includes('@') || !emergencyContact) {
      pushFlash(appReq, res, 'error', 'Roll number, name, gender, department, valid Gmail address, and emergency contact are required.');
    } else {
      const pwHash = portalPassword ? hashPassword(portalPassword) : null;
      try {
        db.prepare(`
          INSERT INTO students (
            roll_number, name, gender, department, email, phone,
            year_of_study, guardian_name, emergency_contact, home_address,
            password_hash, login_enabled
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          rollNumber,
          name,
          gender,
          department,
          email,
          phone,
          yearOfStudy,
          guardianName,
          emergencyContact,
          homeAddress,
          pwHash,
          loginEnabled,
        );
        pushFlash(appReq, res, 'success', `Student '${name}' (${rollNumber}) added.`);
      } catch (err) {
        pushFlash(appReq, res, 'error', `Could not add student: ${String(err)}`);
      }
    }
  } else if (action === 'update') {
    const studentId = Number(req.body.student_id);
    const rollNumber = String(req.body.roll_number || '').trim();
    const name = String(req.body.name || '').trim();
    const gender = String(req.body.gender || '');
    const department = String(req.body.department || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const yearOfStudy = String(req.body.year_of_study || '1st Year').trim() || '1st Year';
    const guardianName = String(req.body.guardian_name || '').trim();
    const emergencyContact = String(req.body.emergency_contact || '').trim();
    const homeAddress = String(req.body.home_address || '').trim();

    if (!studentId || !rollNumber || !name || !['Male', 'Female'].includes(gender) || !department || !email || !email.includes('@') || !emergencyContact) {
      pushFlash(appReq, res, 'error', 'All required student fields including a valid Gmail address must be completed.');
    } else {
      try {
        db.prepare(`
          UPDATE students
          SET roll_number=?, name=?, gender=?, department=?, email=?, phone=?,
              year_of_study=?, guardian_name=?, emergency_contact=?, home_address=?
          WHERE student_id=?
        `).run(
          rollNumber,
          name,
          gender,
          department,
          email,
          phone,
          yearOfStudy,
          guardianName,
          emergencyContact,
          homeAddress,
          studentId,
        );
        pushFlash(appReq, res, 'success', `Student '${name}' updated.`);
      } catch (err) {
        pushFlash(appReq, res, 'error', `Could not update student: ${String(err)}`);
      }
    }
  } else if (action === 'set_password') {
    const studentId = Number(req.body.student_id);
    const newPassword = String(req.body.new_password || '');
    if (newPassword.length < 4) {
      pushFlash(appReq, res, 'error', 'Student portal password must be at least 4 characters.');
    } else {
      db.prepare('UPDATE students SET password_hash = ?, login_enabled = 1 WHERE student_id = ?').run(
        hashPassword(newPassword),
        studentId,
      );
      pushFlash(appReq, res, 'success', 'Student portal password updated and login access enabled.');
    }
  } else if (action === 'toggle_login') {
    const studentId = Number(req.body.student_id);
    const st = db.prepare('SELECT name, login_enabled FROM students WHERE student_id = ?').get(studentId) as
      | { name: string; login_enabled: number }
      | undefined;
    if (st) {
      const nextState = st.login_enabled ? 0 : 1;
      db.prepare('UPDATE students SET login_enabled = ? WHERE student_id = ?').run(nextState, studentId);
      pushFlash(appReq, res, 'success', `Portal login ${nextState ? 'enabled' : 'disabled'} for ${st.name}.`);
    }
  } else if (action === 'update_portal_controls') {
    const updates: Record<string, string> = {
      student_portal_enabled: req.body.student_portal_enabled === '1' ? '1' : '0',
      student_self_register_enabled: req.body.student_self_register_enabled === '1' ? '1' : '0',
      student_can_lodge_complaints: req.body.student_can_lodge_complaints === '1' ? '1' : '0',
      student_show_fee_ledger: req.body.student_show_fee_ledger === '1' ? '1' : '0',
      student_login_notice:
        String(req.body.student_login_notice || '').trim() || DEFAULT_SETTINGS.student_login_notice,
    };
    const upsert = db.prepare(
      'INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value',
    );
    for (const [k, v] of Object.entries(updates)) {
      upsert.run(k, v);
    }
    pushFlash(appReq, res, 'success', 'Student login page controls updated.');
  } else if (action === 'delete') {
    db.prepare('DELETE FROM students WHERE student_id = ?').run(Number(req.body.student_id));
    pushFlash(appReq, res, 'success', 'Student record deleted.');
  }

  res.redirect('/students');
});

app.get('/students/:student_id', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const studentId = Number(req.params.student_id);
  const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(studentId);
  if (!student) {
    pushFlash(appReq, res, 'error', 'Student not found.');
    return res.redirect('/students');
  }
  const allocations = db
    .prepare(`
      SELECT a.*, r.room_number, r.floor, r.monthly_rent, h.hostel_name, h.gender_type
      FROM allocations a
      JOIN rooms r ON a.room_id = r.room_id
      JOIN hostels h ON r.hostel_id = h.hostel_id
      WHERE a.student_id = ?
      ORDER BY a.start_date DESC, a.allocation_id DESC
    `)
    .all(studentId);
  const fees = db.prepare('SELECT * FROM fees WHERE student_id = ? ORDER BY fee_id DESC').all(studentId);
  const complaints = db.prepare('SELECT * FROM complaints WHERE student_id = ? ORDER BY date_lodged DESC').all(studentId);

  res.render('student_detail.html', { student, allocations, fees, complaints });
});

app.post('/students/:student_id', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const studentId = Number(req.params.student_id);
  const action = String(req.body.action || '');
  if (action === 'set_password') {
    const newPassword = String(req.body.new_password || '');
    if (newPassword.length < 4) {
      pushFlash(appReq, res, 'error', 'Password must be at least 4 characters.');
    } else {
      db.prepare('UPDATE students SET password_hash = ?, login_enabled = 1 WHERE student_id = ?').run(
        hashPassword(newPassword),
        studentId,
      );
      pushFlash(appReq, res, 'success', 'Student portal password updated.');
    }
  } else if (action === 'toggle_login') {
    const row = db.prepare('SELECT login_enabled FROM students WHERE student_id = ?').get(studentId) as
      | { login_enabled: number }
      | undefined;
    if (row) {
      db.prepare('UPDATE students SET login_enabled = ? WHERE student_id = ?').run(row.login_enabled ? 0 : 1, studentId);
      pushFlash(appReq, res, 'success', 'Student portal access updated.');
    }
  }
  res.redirect(`/students/${studentId}`);
});

// Allocations CRUD
app.get('/allocations', requireAdmin, (req, res) => {
  const statusFilter = String(req.query.status || 'active').trim();
  const students = db.prepare('SELECT student_id, roll_number, name, gender, department FROM students ORDER BY name').all();
  const rooms = db
    .prepare(`
      SELECT r.room_id, r.room_number, r.capacity, r.monthly_rent, h.hostel_name, h.gender_type,
             COUNT(a.allocation_id) AS occupied_count
      FROM rooms r
      JOIN hostels h ON r.hostel_id = h.hostel_id
      LEFT JOIN allocations a ON r.room_id = a.room_id AND a.end_date IS NULL
      GROUP BY r.room_id, r.room_number, r.capacity, r.monthly_rent, h.hostel_name, h.gender_type
      ORDER BY h.hostel_name, r.room_number
    `)
    .all();

  let query = `
    SELECT a.*, s.name AS student_name, s.roll_number, s.gender AS student_gender,
           r.room_number, r.capacity, h.hostel_name, h.gender_type
    FROM allocations a
    JOIN students s ON a.student_id = s.student_id
    JOIN rooms r ON a.room_id = r.room_id
    JOIN hostels h ON r.hostel_id = h.hostel_id
  `;
  if (statusFilter === 'active') query += ' WHERE a.end_date IS NULL';
  else if (statusFilter === 'ended') query += ' WHERE a.end_date IS NOT NULL';
  query += ' ORDER BY a.allocation_id DESC';

  const allocations = db.prepare(query).all();
  res.render('allocations.html', { allocations, students, rooms, status_filter: statusFilter });
});

app.post('/allocations', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const action = String(req.body.action || '');

  if (action === 'create') {
    const studentId = Number(req.body.student_id);
    const roomId = Number(req.body.room_id);
    const startDate = String(req.body.start_date || '').trim();
    const endDate = String(req.body.end_date || '').trim() || null;

    if (!studentId || !roomId || !startDate) {
      pushFlash(appReq, res, 'error', 'Student, room, and start date are required.');
    } else {
      const student = db.prepare('SELECT student_id, name, gender FROM students WHERE student_id = ?').get(studentId) as
        | { student_id: number; name: string; gender: Gender }
        | undefined;
      const room = db
        .prepare(`
          SELECT r.room_id, r.room_number, r.capacity, h.hostel_name, h.gender_type,
                 COUNT(a.allocation_id) AS occupied_count
          FROM rooms r
          JOIN hostels h ON r.hostel_id = h.hostel_id
          LEFT JOIN allocations a ON r.room_id = a.room_id AND a.end_date IS NULL
          WHERE r.room_id = ?
          GROUP BY r.room_id, r.room_number, r.capacity, h.hostel_name, h.gender_type
        `)
        .get(roomId) as
        | {
            room_id: number;
            room_number: string;
            capacity: number;
            hostel_name: string;
            gender_type: HostelGenderType;
            occupied_count: number;
          }
        | undefined;
      const activeCount = (
        db.prepare('SELECT COUNT(*) AS cnt FROM allocations WHERE student_id = ? AND end_date IS NULL').get(studentId) as {
          cnt: number;
        }
      ).cnt;

      if (!student || !room) {
        pushFlash(appReq, res, 'error', 'Selected student or room does not exist.');
      } else {
        const error = validateAllocationRules({
          studentGender: student.gender,
          hostelGenderType: room.gender_type,
          occupiedCount: Number(room.occupied_count),
          capacity: Number(room.capacity),
          hasActiveAllocation: activeCount > 0,
          isEndDateSet: Boolean(endDate),
        });
        if (error) {
          pushFlash(appReq, res, 'error', error);
        } else {
          db.prepare('INSERT INTO allocations (student_id, room_id, start_date, end_date) VALUES (?, ?, ?, ?)').run(
            studentId,
            roomId,
            startDate,
            endDate,
          );
          pushFlash(appReq, res, 'success', `Allocated ${student.name} to ${room.hostel_name} Room ${room.room_number}.`);
        }
      }
    }
  } else if (action === 'vacate') {
    db.prepare('UPDATE allocations SET end_date = ? WHERE allocation_id = ?').run(todayIso(), Number(req.body.allocation_id));
    pushFlash(appReq, res, 'success', 'Allocation ended and bed released.');
  } else if (action === 'delete') {
    db.prepare('DELETE FROM allocations WHERE allocation_id = ?').run(Number(req.body.allocation_id));
    pushFlash(appReq, res, 'success', 'Allocation record deleted.');
  }
  res.redirect('/allocations');
});

// Fees CRUD
app.get('/fees', requireAdmin, (req, res) => {
  const statusFilter = String(req.query.status || 'All').trim();
  const periodFilter = String(req.query.fee_period || '').trim();
  const students = db.prepare('SELECT student_id, roll_number, name FROM students ORDER BY name').all();
  const periods = (
    db.prepare('SELECT DISTINCT fee_period FROM fees ORDER BY fee_period DESC').all() as Array<{ fee_period: string }>
  ).map((r) => r.fee_period);

  let query = `
    SELECT f.*, s.name AS student_name, s.roll_number
    FROM fees f
    JOIN students s ON f.student_id = s.student_id
    WHERE 1=1
  `;
  const params: Array<string> = [];
  if (statusFilter === 'Paid' || statusFilter === 'Due') {
    query += ' AND f.status = ?';
    params.push(statusFilter);
  }
  if (periodFilter) {
    query += ' AND f.fee_period = ?';
    params.push(periodFilter);
  }
  query += ' ORDER BY f.fee_id DESC';

  const fees = db.prepare(query).all(...params) as Array<{ amount: number; status: string }>;
  const totalPaid = fees.filter((f) => f.status === 'Paid').reduce((acc, f) => acc + Number(f.amount), 0);
  const totalDue = fees.filter((f) => f.status === 'Due').reduce((acc, f) => acc + Number(f.amount), 0);

  res.render('fees.html', {
    fees,
    students,
    periods,
    status_filter: statusFilter,
    period_filter: periodFilter,
    total_paid: totalPaid,
    total_due: totalDue,
  });
});

app.post('/fees', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const action = String(req.body.action || '');

  if (action === 'create' || action === 'update') {
    const feeId = Number(req.body.fee_id);
    const studentId = Number(req.body.student_id);
    const feePeriod = String(req.body.fee_period || '').trim();
    const status = String(req.body.status || 'Due');
    let paymentDate: string | null = String(req.body.payment_date || '').trim() || null;
    const amount = normalizePositiveMoney(String(req.body.amount || ''));

    if (status === 'Paid' && !paymentDate) paymentDate = todayIso();
    else if (status === 'Due') paymentDate = null;

    if (!studentId || !feePeriod || !['Paid', 'Due'].includes(status) || amount === null || amount <= 0) {
      pushFlash(appReq, res, 'error', 'Valid student, positive amount, fee period, and status are required.');
    } else if (action === 'create') {
      db.prepare('INSERT INTO fees (student_id, payment_date, amount, fee_period, status) VALUES (?, ?, ?, ?, ?)').run(
        studentId,
        paymentDate,
        amount,
        feePeriod,
        status,
      );
      pushFlash(appReq, res, 'success', 'Fee record created.');
    } else {
      db.prepare('UPDATE fees SET student_id=?, payment_date=?, amount=?, fee_period=?, status=? WHERE fee_id=?').run(
        studentId,
        paymentDate,
        amount,
        feePeriod,
        status,
        feeId,
      );
      pushFlash(appReq, res, 'success', 'Fee record updated.');
    }
  } else if (action === 'toggle_status') {
    const feeId = Number(req.body.fee_id);
    const row = db.prepare('SELECT status FROM fees WHERE fee_id = ?').get(feeId) as { status: string } | undefined;
    if (row) {
      if (row.status === 'Due') {
        db.prepare("UPDATE fees SET status='Paid', payment_date=? WHERE fee_id=?").run(todayIso(), feeId);
        pushFlash(appReq, res, 'success', 'Fee marked as Paid.');
      } else {
        db.prepare("UPDATE fees SET status='Due', payment_date=NULL WHERE fee_id=?").run(feeId);
        pushFlash(appReq, res, 'success', 'Fee marked as Due.');
      }
    }
  } else if (action === 'delete') {
    db.prepare('DELETE FROM fees WHERE fee_id = ?').run(Number(req.body.fee_id));
    pushFlash(appReq, res, 'success', 'Fee record deleted.');
  }
  res.redirect('/fees');
});

// Complaints CRUD
app.get('/complaints', requireAdmin, (req, res) => {
  const statusFilter = String(req.query.status || 'All').trim();
  const categoryFilter = String(req.query.category || 'All').trim();
  const students = db.prepare('SELECT student_id, roll_number, name FROM students ORDER BY name').all();

  let query = `
    SELECT c.*, s.name AS student_name, s.roll_number
    FROM complaints c
    JOIN students s ON c.student_id = s.student_id
    WHERE 1=1
  `;
  const params: Array<string> = [];
  if (statusFilter === 'Open' || statusFilter === 'Resolved') {
    query += ' AND c.status = ?';
    params.push(statusFilter);
  }
  if (['Electrical', 'Plumbing', 'Wi-Fi'].includes(categoryFilter)) {
    query += ' AND c.category = ?';
    params.push(categoryFilter);
  }
  query += ' ORDER BY c.date_lodged DESC, c.complaint_id DESC';

  const complaints = db.prepare(query).all(...params);
  res.render('complaints.html', {
    complaints,
    students,
    status_filter: statusFilter,
    category_filter: categoryFilter,
  });
});

app.post('/complaints', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const action = String(req.body.action || '');

  if (action === 'create' || action === 'update') {
    const complaintId = Number(req.body.complaint_id);
    const studentId = Number(req.body.student_id);
    const category = String(req.body.category || '');
    const description = String(req.body.description || '').trim();
    const dateLodged = String(req.body.date_lodged || '').trim() || todayIso();
    const status = String(req.body.status || 'Open');

    if (
      !studentId ||
      !['Electrical', 'Plumbing', 'Wi-Fi'].includes(category) ||
      !description ||
      !['Open', 'Resolved'].includes(status)
    ) {
      pushFlash(appReq, res, 'error', 'Valid student, category, description, and status are required.');
    } else if (action === 'create') {
      db.prepare(
        'INSERT INTO complaints (student_id, category, description, date_lodged, status) VALUES (?, ?, ?, ?, ?)',
      ).run(studentId, category, description, dateLodged, status);
      pushFlash(appReq, res, 'success', 'Complaint lodged.');
    } else {
      db.prepare(
        'UPDATE complaints SET student_id=?, category=?, description=?, date_lodged=?, status=? WHERE complaint_id=?',
      ).run(studentId, category, description, dateLodged, status, complaintId);
      pushFlash(appReq, res, 'success', 'Complaint updated.');
    }
  } else if (action === 'toggle_status') {
    const complaintId = Number(req.body.complaint_id);
    const row = db.prepare('SELECT status FROM complaints WHERE complaint_id = ?').get(complaintId) as
      | { status: string }
      | undefined;
    if (row) {
      const nextStatus = row.status === 'Open' ? 'Resolved' : 'Open';
      db.prepare('UPDATE complaints SET status = ? WHERE complaint_id = ?').run(nextStatus, complaintId);
      pushFlash(appReq, res, 'success', `Complaint marked as ${nextStatus}.`);
    }
  } else if (action === 'delete') {
    db.prepare('DELETE FROM complaints WHERE complaint_id = ?').run(Number(req.body.complaint_id));
    pushFlash(appReq, res, 'success', 'Complaint deleted.');
  }
  res.redirect('/complaints');
});

// Settings & Live DB Connection Diagnostics
function getPreviewDbConfig() {
  return {
    host: process.env.DB_HOST || 'local-sqlite-preview (MySQL config in app.py)',
    port: process.env.DB_PORT || '3306',
    database: process.env.DB_NAME || 'hostel_management',
    user: process.env.DB_USER || 'root',
  };
}

app.get('/settings', requireAdmin, (_req, res) => {
  res.render('settings.html', {
    db_test_result: null,
    db_config: getPreviewDbConfig(),
  });
});

app.post('/settings', requireAdmin, (req, res) => {
  const appReq = req as AppRequest;
  const action = String(req.body.action || 'save_settings');

  if (action === 'test_connection') {
    try {
      const ver = (db.prepare('SELECT sqlite_version() AS ver').get() as { ver: string }).ver;
      const stCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM students').get() as { cnt: number }).cnt;
      return res.render('settings.html', {
        db_config: getPreviewDbConfig(),
        db_test_result: {
          ok: true,
          engine: `SQLite ${ver} (MySQL schema parity)`,
          database: getPreviewDbConfig().database,
          host: getPreviewDbConfig().host,
          message: `Connected successfully (${stCnt} student records verified).`,
          checked_at: nowIso(),
        },
      });
    } catch (err) {
      return res.render('settings.html', {
        db_config: getPreviewDbConfig(),
        db_test_result: {
          ok: false,
          engine: 'Database',
          database: getPreviewDbConfig().database,
          host: getPreviewDbConfig().host,
          message: String(err),
          checked_at: nowIso(),
        },
      });
    }
  }

  const fields: Record<string, string> = {
    system_name: String(req.body.system_name || '').trim() || DEFAULT_SETTINGS.system_name,
    university_name: String(req.body.university_name || '').trim() || DEFAULT_SETTINGS.university_name,
    active_fee_period: String(req.body.active_fee_period || '').trim() || DEFAULT_SETTINGS.active_fee_period,
    default_monthly_rent: String(req.body.default_monthly_rent || '').trim() || DEFAULT_SETTINGS.default_monthly_rent,
    currency_symbol: String(req.body.currency_symbol || '').trim() || '$',
    student_portal_enabled: req.body.student_portal_enabled === '1' ? '1' : '0',
    student_self_register_enabled: req.body.student_self_register_enabled === '1' ? '1' : '0',
    student_can_lodge_complaints: req.body.student_can_lodge_complaints === '1' ? '1' : '0',
    student_show_fee_ledger: req.body.student_show_fee_ledger === '1' ? '1' : '0',
    student_login_notice:
      String(req.body.student_login_notice || '').trim() || DEFAULT_SETTINGS.student_login_notice,
  };
  const upsert = db.prepare(
    'INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value',
  );
  for (const [k, v] of Object.entries(fields)) {
    upsert.run(k, v);
  }
  pushFlash(appReq, res, 'success', 'Application settings saved to database.');
  res.redirect('/settings');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Hostel Management server listening on http://0.0.0.0:${PORT}`);
});

// Keep fs import referenced cleanly if needed for dist checks
void fs;
