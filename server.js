const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./db');
const { sendAssignmentNotification } = require('./notify');

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Get Monday of the current week as YYYY-MM-DD */
function currentWeekStart() {
  const d = new Date();
  const day = d.getDay(); // 0=Sun
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  d.setDate(diff);
  return d.toISOString().slice(0, 10);
}

// ─── Teachers ────────────────────────────────────────────────────────────────

// List all teachers
app.get('/api/teachers', (req, res) => {
  const teachers = db.prepare('SELECT * FROM teachers ORDER BY name').all();
  res.json(teachers);
});

// Register a new teacher
app.post('/api/teachers', (req, res) => {
  const { name, email } = req.body;
  if (!name || !email) return res.status(400).json({ error: '需要姓名和邮箱' });
  try {
    const stmt = db.prepare('INSERT INTO teachers (name, email) VALUES (?, ?)');
    const result = stmt.run(name, email);
    res.json({ id: result.lastInsertRowid, name, email });
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(409).json({ error: '该邮箱已注册' });
    throw e;
  }
});

// ─── Availability ─────────────────────────────────────────────────────────────

// Submit availability for a teacher
// Body: { teacher_id, week_start (optional, defaults to this week), days: ["周一","周三"] }
app.post('/api/availability', (req, res) => {
  const { teacher_id, days, week_start } = req.body;
  if (!teacher_id || !days || !Array.isArray(days)) {
    return res.status(400).json({ error: '需要 teacher_id 和 days 数组' });
  }
  const week = week_start || currentWeekStart();
  db.prepare(`
    INSERT INTO availability (teacher_id, week_start, days)
    VALUES (?, ?, ?)
    ON CONFLICT(teacher_id, week_start) DO UPDATE SET days = excluded.days, submitted_at = datetime('now')
  `).run(teacher_id, week, JSON.stringify(days));
  res.json({ ok: true, week_start: week, days });
});

// Get all availability for a given week
app.get('/api/availability', (req, res) => {
  const week = req.query.week || currentWeekStart();
  const rows = db.prepare(`
    SELECT a.*, t.name as teacher_name, t.email as teacher_email
    FROM availability a
    JOIN teachers t ON t.id = a.teacher_id
    WHERE a.week_start = ?
  `).all(week);
  rows.forEach(r => { r.days = JSON.parse(r.days); });
  res.json(rows);
});

// ─── Activities ───────────────────────────────────────────────────────────────

// List activities
app.get('/api/activities', (req, res) => {
  const activities = db.prepare('SELECT * FROM activities ORDER BY day, time_slot').all();
  res.json(activities);
});

// Create activity
app.post('/api/activities', (req, res) => {
  const { name, day, time_slot, teachers_needed = 1, description = '' } = req.body;
  if (!name || !day || !time_slot) return res.status(400).json({ error: '需要活动名、日期、时间段' });
  const result = db.prepare(
    'INSERT INTO activities (name, day, time_slot, teachers_needed, description) VALUES (?, ?, ?, ?, ?)'
  ).run(name, day, time_slot, teachers_needed, description);
  res.json({ id: result.lastInsertRowid, name, day, time_slot, teachers_needed, description });
});

// Delete activity
app.delete('/api/activities/:id', (req, res) => {
  db.prepare('DELETE FROM activities WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ─── Matching ─────────────────────────────────────────────────────────────────

/**
 * Auto-match: for each activity in the given week, assign teachers who are
 * available on that day (up to teachers_needed). Already-assigned teachers
 * are not duplicated.
 */
app.post('/api/match', async (req, res) => {
  const week = req.body.week_start || currentWeekStart();

  const activities = db.prepare('SELECT * FROM activities').all();
  const availRows = db.prepare(`
    SELECT a.teacher_id, a.days, t.name, t.email
    FROM availability a
    JOIN teachers t ON t.id = a.teacher_id
    WHERE a.week_start = ?
  `).all(week);

  // Build map: day -> list of available teachers
  const dayTeachers = {};
  availRows.forEach(row => {
    const days = JSON.parse(row.days);
    days.forEach(day => {
      if (!dayTeachers[day]) dayTeachers[day] = [];
      dayTeachers[day].push({ id: row.teacher_id, name: row.name, email: row.email });
    });
  });

  const results = [];

  for (const activity of activities) {
    const candidates = dayTeachers[activity.day] || [];

    // Teachers already assigned to this activity this week
    const existing = db.prepare(`
      SELECT teacher_id FROM assignments
      WHERE activity_id = ? AND week_start = ?
    `).all(activity.id, week).map(r => r.teacher_id);

    const needed = activity.teachers_needed - existing.length;
    if (needed <= 0) continue;

    // Assign teachers not yet assigned, preferring those with fewer assignments
    const eligible = candidates.filter(t => !existing.includes(t.id));

    // Sort by current assignment count (load balancing)
    eligible.sort((a, b) => {
      const countA = db.prepare('SELECT COUNT(*) as c FROM assignments WHERE teacher_id = ? AND week_start = ?').get(a.id, week).c;
      const countB = db.prepare('SELECT COUNT(*) as c FROM assignments WHERE teacher_id = ? AND week_start = ?').get(b.id, week).c;
      return countA - countB;
    });

    const toAssign = eligible.slice(0, needed);

    for (const teacher of toAssign) {
      db.prepare(`
        INSERT OR IGNORE INTO assignments (activity_id, teacher_id, week_start, status)
        VALUES (?, ?, ?, 'pending')
      `).run(activity.id, teacher.id, week);

      results.push({ activity: activity.name, teacher: teacher.name, day: activity.day });
    }
  }

  res.json({ ok: true, week_start: week, assigned: results });
});

// ─── Notifications ────────────────────────────────────────────────────────────

// Send notifications for all pending assignments in a week
app.post('/api/notify', async (req, res) => {
  const week = req.body.week_start || currentWeekStart();

  const pending = db.prepare(`
    SELECT asgn.id, asgn.teacher_id, asgn.activity_id,
           t.name as teacher_name, t.email as teacher_email,
           act.name as activity_name, act.day, act.time_slot
    FROM assignments asgn
    JOIN teachers t ON t.id = asgn.teacher_id
    JOIN activities act ON act.id = asgn.activity_id
    WHERE asgn.week_start = ? AND asgn.status = 'pending'
  `).all(week);

  const sent = [];
  for (const row of pending) {
    const confirmUrl = `${BASE_URL}/confirm?id=${row.id}&token=${Buffer.from(`${row.id}:${row.teacher_id}`).toString('base64')}`;
    try {
      const result = await sendAssignmentNotification({
        teacherName: row.teacher_name,
        teacherEmail: row.teacher_email,
        activityName: row.activity_name,
        day: row.day,
        timeSlot: row.time_slot,
        weekStart: week,
        confirmUrl,
      });
      db.prepare("UPDATE assignments SET status='notified', notified_at=datetime('now') WHERE id=?").run(row.id);
      sent.push({ teacher: row.teacher_name, activity: row.activity_name, previewUrl: result.previewUrl });
    } catch (e) {
      console.error('[notify] Failed for', row.teacher_email, e.message);
    }
  }

  res.json({ ok: true, sent });
});

// ─── Confirmation ─────────────────────────────────────────────────────────────

// Teacher confirms via email link: GET /confirm?id=X&token=Y
app.get('/confirm', (req, res) => {
  const { id, token } = req.query;
  if (!id || !token) return res.status(400).send('无效链接');

  const assignment = db.prepare(`
    SELECT asgn.*, t.name as teacher_name, act.name as activity_name, act.day, act.time_slot
    FROM assignments asgn
    JOIN teachers t ON t.id = asgn.teacher_id
    JOIN activities act ON act.id = asgn.activity_id
    WHERE asgn.id = ?
  `).get(id);

  if (!assignment) return res.status(404).send('排班记录不存在');

  // Verify token
  const expected = Buffer.from(`${assignment.id}:${assignment.teacher_id}`).toString('base64');
  if (token !== expected) return res.status(403).send('链接无效');

  db.prepare("UPDATE assignments SET status='confirmed', confirmed_at=datetime('now') WHERE id=?").run(id);

  res.send(`
    <!DOCTYPE html><html lang="zh"><head><meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>确认成功</title>
    <style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f0fdf4}
    .card{background:#fff;border-radius:12px;padding:40px;text-align:center;box-shadow:0 4px 20px rgba(0,0,0,.08)}
    h1{color:#16a34a;font-size:2rem;margin:0 0 12px}p{color:#555}</style></head>
    <body><div class="card">
      <h1>✅ 确认成功！</h1>
      <p>${assignment.teacher_name} 老师，您已确认参加：</p>
      <p><strong>${assignment.activity_name}</strong> — ${assignment.day} ${assignment.time_slot}</p>
    </div></body></html>
  `);
});

// ─── Schedule overview ────────────────────────────────────────────────────────

// Get full schedule (assignments with details) for a week
app.get('/api/schedule', (req, res) => {
  const week = req.query.week || currentWeekStart();
  const rows = db.prepare(`
    SELECT asgn.id, asgn.status, asgn.week_start,
           t.name as teacher_name, t.email as teacher_email,
           act.name as activity_name, act.day, act.time_slot, act.teachers_needed
    FROM assignments asgn
    JOIN teachers t ON t.id = asgn.teacher_id
    JOIN activities act ON act.id = asgn.activity_id
    WHERE asgn.week_start = ?
    ORDER BY act.day, act.time_slot, t.name
  `).all(week);
  res.json(rows);
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`排班工具运行中: http://localhost:${PORT}`);
});
