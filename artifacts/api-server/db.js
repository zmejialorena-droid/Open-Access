const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, 'supertv.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'sub',
  credits INTEGER DEFAULT 0,
  allowed_units TEXT DEFAULT '["minutes","hours","days","months","years"]',
  default_duration INTEGER DEFAULT 30,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL,
  created_at TEXT,
  FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  created_at TEXT,
  expires_at TEXT,
  duration_value INTEGER,
  duration_unit TEXT,
  created_by INTEGER,
  note TEXT,
  used INTEGER DEFAULT 0,
  used_at TEXT,
  disabled INTEGER DEFAULT 0,
  FOREIGN KEY (created_by) REFERENCES admins(id)
);

CREATE TABLE IF NOT EXISTS user_sessions (
  token TEXT PRIMARY KEY,
  code_id INTEGER NOT NULL,
  created_at TEXT,
  FOREIGN KEY (code_id) REFERENCES codes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  logo TEXT,
  folder_id INTEGER,
  group_name TEXT,
  status TEXT DEFAULT 'unknown',
  last_check TEXT,
  check_reason TEXT,
  created_at TEXT,
  FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_channels_folder ON channels(folder_id);
CREATE INDEX IF NOT EXISTS idx_channels_status ON channels(status);
CREATE INDEX IF NOT EXISTS idx_codes_created_by ON codes(created_by);

CREATE TABLE IF NOT EXISTS movies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  poster TEXT,
  category TEXT,
  year INTEGER,
  description TEXT,
  status TEXT DEFAULT 'unknown',
  last_check TEXT,
  check_reason TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_movies_category ON movies(category);
CREATE INDEX IF NOT EXISTS idx_movies_status ON movies(status);

CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  price INTEGER NOT NULL DEFAULT 1,
  duration_value INTEGER NOT NULL DEFAULT 30,
  duration_unit TEXT NOT NULL DEFAULT 'days',
  active INTEGER DEFAULT 1,
  created_at TEXT
);
`);

// ---------- Migrations: safely add new columns ----------
function safeAddColumn(table, column, definition) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`); }
  catch (e) { /* already exists */ }
}
safeAddColumn('codes', 'client_name', 'TEXT');
safeAddColumn('admins', 'permissions', 'TEXT');
safeAddColumn('channels', 'category', 'TEXT');
safeAddColumn('user_sessions', 'last_seen', 'TEXT');
safeAddColumn('user_sessions', 'device_label', 'TEXT');

// Seed super admin
const ADMIN_USER = 'ADMIN@ADMIN';
const ADMIN_PASS = '850221';
const exists = db.prepare('SELECT 1 FROM admins WHERE username = ?').get(ADMIN_USER);
if (!exists) {
  const hash = bcrypt.hashSync(ADMIN_PASS, 10);
  db.prepare(`INSERT INTO admins (username, password_hash, role, credits, allowed_units, default_duration, permissions, created_at)
    VALUES (?, ?, 'super', 999999, ?, 30, ?, ?)`).run(
    ADMIN_USER, hash,
    JSON.stringify(['minutes','hours','days','months','years']),
    JSON.stringify({ codes: true, channels: true, movies: true, folders: true, checker: true, subadmins: true, all_codes: true }),
    new Date().toISOString()
  );
  console.log('[db] super admin creado:', ADMIN_USER);
}

module.exports = db;
