const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'schedule.db'));

// Initialize tables
db.exec(`
  CREATE TABLE IF NOT EXISTS teachers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS activities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    day TEXT NOT NULL,
    time_slot TEXT NOT NULL,
    teachers_needed INTEGER NOT NULL DEFAULT 1,
    description TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS availability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    teacher_id INTEGER NOT NULL,
    week_start TEXT NOT NULL,
    days TEXT NOT NULL,
    submitted_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (teacher_id) REFERENCES teachers(id),
    UNIQUE(teacher_id, week_start)
  );

  CREATE TABLE IF NOT EXISTS assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    activity_id INTEGER NOT NULL,
    teacher_id INTEGER NOT NULL,
    week_start TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    notified_at TEXT,
    confirmed_at TEXT,
    FOREIGN KEY (activity_id) REFERENCES activities(id),
    FOREIGN KEY (teacher_id) REFERENCES teachers(id),
    UNIQUE(activity_id, teacher_id, week_start)
  );
`);

module.exports = db;
