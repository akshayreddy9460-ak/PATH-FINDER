// Pathfinder backend: serves the page and a small REST API backed by SQLite.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(path.join(__dirname, 'pathfinder.db'));
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS goals (id INTEGER PRIMARY KEY, user TEXT, title TEXT, due TEXT);
  CREATE TABLE IF NOT EXISTS steps (id INTEGER PRIMARY KEY, goal_id INTEGER
    REFERENCES goals(id) ON DELETE CASCADE, title TEXT, done INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, user TEXT, title TEXT,
    day TEXT, done INTEGER DEFAULT 0);
`);

const clean = (v) => String(v ?? '').trim().slice(0, 120);

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10000) throw new Error('Request too large');
  }
  return JSON.parse(raw || '{}');
}

async function api(req, res, url) {
  const user = clean(req.headers['x-user']);
  if (!user) return send(res, 400, { error: 'Missing user' });
  const [, , type, id] = url.pathname.split('/');

  if (req.method === 'GET' && type === 'data') {
    const goals = db.prepare('SELECT * FROM goals WHERE user = ?').all(user);
    const stepQuery = db.prepare('SELECT * FROM steps WHERE goal_id = ?');
    goals.forEach((g) => (g.steps = stepQuery.all(g.id)));
    const tasks = db.prepare('SELECT * FROM tasks WHERE user = ?').all(user);
    return send(res, 200, { goals, tasks });
  }

  if (req.method === 'POST' && type === 'goals') {
    const { title, due, steps } = await readBody(req);
    if (!clean(title) || !Array.isArray(steps)) return send(res, 400, { error: 'Add a goal and steps' });
    const goal = db.prepare('INSERT INTO goals (user, title, due) VALUES (?, ?, ?)')
      .run(user, clean(title), clean(due));
    const add = db.prepare('INSERT INTO steps (goal_id, title) VALUES (?, ?)');
    steps.map(clean).filter(Boolean).slice(0, 20).forEach((s) => add.run(goal.lastInsertRowid, s));
    return send(res, 201, { ok: true });
  }

  if (req.method === 'POST' && type === 'tasks') {
    const { title, day } = await readBody(req);
    if (!clean(title)) return send(res, 400, { error: 'Write a task first' });
    db.prepare('INSERT INTO tasks (user, title, day) VALUES (?, ?, ?)').run(user, clean(title), clean(day));
    return send(res, 201, { ok: true });
  }

  // Every update and delete checks that the row belongs to this user.
  const owned = {
    goals: 'id = ? AND user = ?',
    tasks: 'id = ? AND user = ?',
    steps: 'id = ? AND goal_id IN (SELECT id FROM goals WHERE user = ?)',
  }[type];
  if (owned && req.method === 'PATCH' && type !== 'goals') {
    db.prepare(`UPDATE ${type} SET done = 1 - done WHERE ${owned}`).run(Number(id), user);
    return send(res, 200, { ok: true });
  }
  if (owned && req.method === 'DELETE') {
    db.prepare(`DELETE FROM ${type} WHERE ${owned}`).run(Number(id), user);
    return send(res, 200, { ok: true });
  }
  send(res, 404, { error: 'Not found' });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  } catch (err) {
    console.error(err);
    send(res, 500, { error: 'Something went wrong' });
  }
}).listen(process.env.PORT || 3000, () => console.log('Pathfinder running on http://localhost:' + (process.env.PORT || 3000)));
