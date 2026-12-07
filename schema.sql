-- University Hostel Management System - MySQL Schema & Sample Data
-- Database: hostel_management

CREATE DATABASE IF NOT EXISTS hostel_management
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE hostel_management;

-- 1. Hostels Table
CREATE TABLE IF NOT EXISTS hostels (
  hostel_id INT AUTO_INCREMENT PRIMARY KEY,
  hostel_name VARCHAR(120) NOT NULL UNIQUE,
  gender_type ENUM('Boys', 'Girls') NOT NULL
) ENGINE=InnoDB;

-- 2. Rooms Table
CREATE TABLE IF NOT EXISTS rooms (
  room_id INT AUTO_INCREMENT PRIMARY KEY,
  hostel_id INT NOT NULL,
  room_number VARCHAR(20) NOT NULL,
  floor INT NOT NULL,
  capacity INT NOT NULL,
  monthly_rent DECIMAL(10, 2) NOT NULL,
  CONSTRAINT fk_rooms_hostel
    FOREIGN KEY (hostel_id) REFERENCES hostels(hostel_id)
    ON DELETE CASCADE,
  CONSTRAINT uq_hostel_room UNIQUE (hostel_id, room_number)
) ENGINE=InnoDB;

-- 3. Students Table (includes profile & admin-controlled portal login columns)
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
) ENGINE=InnoDB;

-- 4. Allocations Table
CREATE TABLE IF NOT EXISTS allocations (
  allocation_id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  room_id INT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NULL,
  CONSTRAINT fk_allocations_student
    FOREIGN KEY (student_id) REFERENCES students(student_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_allocations_room
    FOREIGN KEY (room_id) REFERENCES rooms(room_id)
    ON DELETE CASCADE
) ENGINE=InnoDB;

-- 5. Fees Table
CREATE TABLE IF NOT EXISTS fees (
  fee_id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  payment_date DATE NULL,
  amount DECIMAL(10, 2) NOT NULL,
  fee_period VARCHAR(60) NOT NULL,
  status ENUM('Paid', 'Due') NOT NULL DEFAULT 'Due',
  CONSTRAINT fk_fees_student
    FOREIGN KEY (student_id) REFERENCES students(student_id)
    ON DELETE CASCADE
) ENGINE=InnoDB;

-- 6. Complaints Table
CREATE TABLE IF NOT EXISTS complaints (
  complaint_id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  category ENUM('Electrical', 'Plumbing', 'Wi-Fi') NOT NULL,
  description TEXT NOT NULL,
  date_lodged DATE NOT NULL,
  status ENUM('Open', 'Resolved') NOT NULL DEFAULT 'Open',
  CONSTRAINT fk_complaints_student
    FOREIGN KEY (student_id) REFERENCES students(student_id)
    ON DELETE CASCADE
) ENGINE=InnoDB;

-- 7. Application Settings Table
CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(80) PRIMARY KEY,
  setting_value VARCHAR(500) NOT NULL
) ENGINE=InnoDB;

-- 8. Admin Accounts Table
CREATE TABLE IF NOT EXISTS admins (
  admin_id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(80) NOT NULL UNIQUE,
  full_name VARCHAR(120) NOT NULL DEFAULT 'Chief Hostel Warden',
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- Optional Sample Seed Data (Idempotent Inserts)
-- ---------------------------------------------------------------------------

INSERT IGNORE INTO hostels (hostel_id, hostel_name, gender_type) VALUES
  (1, 'Cedar North Hall', 'Boys'),
  (2, 'Oakridge Men''s Residence', 'Boys'),
  (3, 'Maple Courtyard Hall', 'Girls'),
  (4, 'Willow Women''s Annex', 'Girls');

INSERT IGNORE INTO rooms (room_id, hostel_id, room_number, floor, capacity, monthly_rent) VALUES
  (1, 1, '101', 1, 2, 450.00),
  (2, 1, '102', 1, 2, 450.00),
  (3, 1, '201', 2, 3, 390.00),
  (4, 2, '105', 1, 2, 480.00),
  (5, 3, '101', 1, 2, 460.00),
  (6, 3, '204', 2, 2, 460.00),
  (7, 4, '302', 3, 1, 560.00);

INSERT IGNORE INTO students (
  student_id, roll_number, name, gender, department, email, phone,
  year_of_study, guardian_name, emergency_contact, home_address, password_hash, login_enabled
) VALUES
  (1, 'CS2026-001', 'Aarav Mehta', 'Male', 'Computer Science', 'aarav.mehta.cs26@gmail.com', '+1-555-0141', '2nd Year', 'Rajesh Mehta', '+1-555-0191', '428 Pine Crest Ave, Seattle, WA', 'pbkdf2:sha256:600000$hallwayseed2026a$574a032bace24c0e92756155f4909be3da32c4d2f2031bae3e5cb951f5812892', 1),
  (2, 'EE2026-014', 'Daniel Brooks', 'Male', 'Electrical Engineering', 'daniel.brooks.ee26@gmail.com', '+1-555-0142', '3rd Year', 'Claire Brooks', '+1-555-0192', '910 Harbor Ridge Rd, Portland, OR', 'pbkdf2:sha256:600000$hallwayseed2026a$574a032bace24c0e92756155f4909be3da32c4d2f2031bae3e5cb951f5812892', 1),
  (3, 'ME2026-009', 'Rohan Kulkarni', 'Male', 'Mechanical Engineering', 'rohan.kulkarni.me26@gmail.com', '+1-555-0143', '1st Year', 'Sunita Kulkarni', '+1-555-0193', '175 Meadowbrook Ln, Austin, TX', NULL, 1),
  (4, 'CS2026-018', 'Ananya Rao', 'Female', 'Computer Science', 'ananya.rao.cs26@gmail.com', '+1-555-0144', '2nd Year', 'Vikram Rao', '+1-555-0194', '612 Birchwood Ct, San Jose, CA', 'pbkdf2:sha256:600000$hallwayseed2026a$574a032bace24c0e92756155f4909be3da32c4d2f2031bae3e5cb951f5812892', 1),
  (5, 'BT2026-005', 'Sophia Lin', 'Female', 'Biotechnology', 'sophia.lin.bt26@gmail.com', '+1-555-0145', '4th Year', 'Michael Lin', '+1-555-0195', '84 Sunset Terrace, Sacramento, CA', NULL, 1),
  (6, 'AR2026-011', 'Maya Patel', 'Female', 'Architecture', 'maya.patel.ar26@gmail.com', '+1-555-0146', '3rd Year', 'Neha Patel', '+1-555-0196', '305 Oak Hollow Dr, Denver, CO', NULL, 0);

INSERT IGNORE INTO allocations (allocation_id, student_id, room_id, start_date, end_date) VALUES
  (1, 1, 1, '2026-08-20', NULL),
  (2, 2, 1, '2026-08-21', NULL),
  (3, 3, 2, '2026-09-01', NULL),
  (4, 4, 5, '2026-08-20', NULL),
  (5, 5, 6, '2026-08-22', NULL);

INSERT IGNORE INTO fees (fee_id, student_id, payment_date, amount, fee_period, status) VALUES
  (1, 1, '2026-09-02', 450.00, 'Fall 2026', 'Paid'),
  (2, 2, NULL, 450.00, 'Fall 2026', 'Due'),
  (3, 3, NULL, 450.00, 'Fall 2026', 'Due'),
  (4, 4, '2026-09-04', 460.00, 'Fall 2026', 'Paid'),
  (5, 5, '2026-09-05', 460.00, 'Fall 2026', 'Paid'),
  (6, 6, NULL, 560.00, 'Fall 2026', 'Due');

INSERT IGNORE INTO complaints (complaint_id, student_id, category, description, date_lodged, status) VALUES
  (1, 1, 'Wi-Fi', 'Intermittent packet loss on Cedar North 1st floor access point after 9 PM.', '2026-11-28', 'Open'),
  (2, 2, 'Electrical', 'Overhead desk lamp ballast flickers in Room 101.', '2026-11-22', 'Resolved'),
  (3, 4, 'Plumbing', 'Low hot water pressure in Maple Courtyard Room 101 washroom.', '2026-12-01', 'Open');

INSERT IGNORE INTO app_settings (setting_key, setting_value) VALUES
  ('system_name', 'Hallway Residence Portal'),
  ('university_name', 'Northbridge University'),
  ('active_fee_period', 'Fall 2026'),
  ('default_monthly_rent', '450.00'),
  ('currency_symbol', '$'),
  ('student_portal_enabled', '1'),
  ('student_self_register_enabled', '1'),
  ('student_login_notice', 'Sign in with your personal Gmail address or create a new student account.'),
  ('student_can_lodge_complaints', '1'),
  ('student_show_fee_ledger', '1');
