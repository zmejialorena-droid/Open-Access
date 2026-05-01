const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const fetch = require('node-fetch');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

// ---------- Helpers ----------
function newToken() { return crypto.randomBytes(32).toString('hex'); }
function newCode(len = 8) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
function nowISO() { return new Date().toISOString(); }

function durationToMs(value, unit) {
  const v = Number(value);
  switch (unit) {
    case 'minutes': return v * 60 * 1000;
    case 'hours': return v * 60 * 60 * 1000;
    case 'days': return v * 24 * 60 * 60 * 1000;
    case 'months': return v * 30 * 24 * 60 * 60 * 1000;
    case 'years': return v * 365 * 24 * 60 * 60 * 1000;
    default: return v * 24 * 60 * 60 * 1000;
  }
}

const DEFAULT_PERMS = { codes: true, channels: true, movies: true, folders: true, checker: true, subadmins: false, all_codes: false };
const SUPER_PERMS   = { codes: true, channels: true, movies: true, folders: true, checker: true, subadmins: true,  all_codes: true  };
function parsePerms(raw, role) {
  let p = {};
  try { p = raw ? JSON.parse(raw) : {}; } catch { p = {}; }
  if (role === 'super') return SUPER_PERMS;
  return { ...DEFAULT_PERMS, ...p };
}
function getAdminFromReq(req) {
  const token = req.cookies.admin_token || req.headers['x-admin-token'];
  if (!token) return null;
  const row = db.prepare(`
    SELECT s.*, a.id as admin_id, a.username, a.role, a.credits, a.allowed_units, a.default_duration, a.permissions
    FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
    WHERE s.token = ?`).get(token);
  if (!row) return null;
  return {
    sessionToken: token,
    id: row.admin_id,
    username: row.username,
    role: row.role,
    credits: row.credits,
    allowed_units: row.allowed_units ? JSON.parse(row.allowed_units) : ['minutes','hours','days','months','years'],
    default_duration: row.default_duration || 30,
    permissions: parsePerms(row.permissions, row.role),
  };
}
function requirePerm(perm) {
  return (req, res, next) => {
    const admin = getAdminFromReq(req);
    if (!admin) return res.status(401).json({ error: 'No autorizado' });
    if (!admin.permissions[perm]) return res.status(403).json({ error: 'No tienes permiso para esta función' });
    req.admin = admin;
    next();
  };
}

function requireAdmin(req, res, next) {
  const admin = getAdminFromReq(req);
  if (!admin) return res.status(401).json({ error: 'No autorizado' });
  req.admin = admin;
  next();
}
function requireSuperAdmin(req, res, next) {
  const admin = getAdminFromReq(req);
  if (!admin) return res.status(401).json({ error: 'No autorizado' });
  if (admin.role !== 'super') return res.status(403).json({ error: 'Solo super admin' });
  req.admin = admin;
  next();
}

function getUserFromReq(req) {
  const token = req.cookies.user_token || req.headers['x-user-token'];
  if (!token) return null;
  const row = db.prepare(`
    SELECT s.*, c.id as code_id, c.code, c.expires_at, c.disabled, c.created_by
    FROM user_sessions s JOIN codes c ON c.id = s.code_id
    WHERE s.token = ?`).get(token);
  if (!row) return null;
  if (row.disabled) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return {
    sessionToken: token,
    code_id: row.code_id,
    code: row.code,
    expires_at: row.expires_at,
  };
}
function requireUser(req, res, next) {
  const u = getUserFromReq(req);
  if (!u) return res.status(401).json({ error: 'Sesión expirada o inválida' });
  req.user = u;
  next();
}

// ---------- Admin auth ----------
app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Faltan credenciales' });
  const a = db.prepare('SELECT * FROM admins WHERE username = ?').get(String(username).trim());
  if (!a) return res.status(401).json({ error: 'Credenciales inválidas' });
  if (!bcrypt.compareSync(password, a.password_hash)) return res.status(401).json({ error: 'Credenciales inválidas' });
  const token = newToken();
  db.prepare('INSERT INTO admin_sessions (token, admin_id, created_at) VALUES (?, ?, ?)').run(token, a.id, nowISO());
  res.cookie('admin_token', token, { httpOnly: true, sameSite: 'lax', maxAge: 30 * 24 * 60 * 60 * 1000 });
  res.json({ ok: true, role: a.role, username: a.username });
});

app.post('/api/admin/logout', (req, res) => {
  const t = req.cookies.admin_token;
  if (t) db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(t);
  res.clearCookie('admin_token');
  res.json({ ok: true });
});

app.get('/api/admin/me', requireAdmin, (req, res) => {
  res.json({ admin: req.admin });
});

// ---------- Codes management ----------
function sanitizeCustomCode(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
}
app.post('/api/admin/codes', requirePerm('codes'), (req, res) => {
  const { value, unit, note = '', client_name = '', code: customCode = '' } = req.body || {};
  const cli = String(client_name || '').trim();
  if (!cli) return res.status(400).json({ error: 'El nombre del cliente es requerido' });
  const allowed = req.admin.allowed_units;
  const u = unit || (allowed.includes('days') ? 'days' : allowed[0]);
  if (!allowed.includes(u)) return res.status(403).json({ error: `No tienes permiso para crear códigos en ${u || 'esa unidad'}` });
  const v = Number(value || req.admin.default_duration || 30);
  if (!v || v < 1) return res.status(400).json({ error: 'Duración inválida' });

  if (req.admin.role === 'sub') {
    if ((req.admin.credits || 0) < 1) return res.status(400).json({ error: `Créditos insuficientes (tienes ${req.admin.credits})` });
  }

  let code = sanitizeCustomCode(customCode);
  if (code) {
    if (code.length < 4) return res.status(400).json({ error: 'El código personalizado debe tener al menos 4 caracteres' });
    const dup = db.prepare('SELECT 1 FROM codes WHERE code = ?').get(code);
    if (dup) return res.status(400).json({ error: 'Ese código ya existe, usa otro' });
  } else {
    let attempts = 0;
    do { code = newCode(8); attempts++; }
    while (db.prepare('SELECT 1 FROM codes WHERE code = ?').get(code) && attempts < 20);
  }
  const expiresAt = new Date(Date.now() + durationToMs(v, u)).toISOString();
  const info = db.prepare(`INSERT INTO codes (code, client_name, created_at, expires_at, duration_value, duration_unit, created_by, note, used)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(code, cli, nowISO(), expiresAt, v, u, req.admin.id, note);
  if (req.admin.role === 'sub') {
    db.prepare('UPDATE admins SET credits = credits - 1 WHERE id = ?').run(req.admin.id);
  }
  res.json({ ok: true, codes: [{ id: info.lastInsertRowid, code, client_name: cli, expires_at: expiresAt }] });
});

app.get('/api/admin/codes', requirePerm('codes'), (req, res) => {
  let rows;
  if (req.admin.permissions.all_codes) {
    rows = db.prepare(`
      SELECT c.*, a.username as creator
      FROM codes c LEFT JOIN admins a ON a.id = c.created_by
      ORDER BY c.created_at DESC`).all();
  } else {
    rows = db.prepare(`
      SELECT c.*, a.username as creator
      FROM codes c LEFT JOIN admins a ON a.id = c.created_by
      WHERE c.created_by = ?
      ORDER BY c.created_at DESC`).all(req.admin.id);
  }
  const now = Date.now();
  rows.forEach(r => {
    r.is_active = !r.disabled && new Date(r.expires_at).getTime() > now;
    r.ms_left = Math.max(0, new Date(r.expires_at).getTime() - now);
  });
  res.json({ codes: rows });
});

app.patch('/api/admin/codes/:id', requirePerm('codes'), (req, res) => {
  const id = Number(req.params.id);
  const code = db.prepare('SELECT * FROM codes WHERE id = ?').get(id);
  if (!code) return res.status(404).json({ error: 'Código no encontrado' });
  if (!req.admin.permissions.all_codes && code.created_by !== req.admin.id) {
    return res.status(403).json({ error: 'No puedes modificar este código' });
  }
  const { adjustValue, adjustUnit, adjustDays, disabled, note, client_name } = req.body || {};
  const updates = [];
  const params = [];
  // adjustDays kept for back-compat
  if (typeof adjustDays === 'number' && adjustDays !== 0) {
    const newExpires = new Date(new Date(code.expires_at).getTime() + adjustDays * 86400000).toISOString();
    updates.push('expires_at = ?'); params.push(newExpires);
  }
  // adjustValue + adjustUnit lets the admin add or subtract any amount in any unit
  if (typeof adjustValue === 'number' && adjustValue !== 0 && adjustUnit) {
    const ms = durationToMs(Math.abs(adjustValue), adjustUnit) * (adjustValue < 0 ? -1 : 1);
    const newExpires = new Date(new Date(code.expires_at).getTime() + ms).toISOString();
    updates.push('expires_at = ?'); params.push(newExpires);
  }
  if (typeof disabled === 'boolean') { updates.push('disabled = ?'); params.push(disabled ? 1 : 0); }
  if (typeof note === 'string') { updates.push('note = ?'); params.push(note); }
  if (typeof client_name === 'string') { updates.push('client_name = ?'); params.push(client_name.trim()); }
  if (!updates.length) return res.json({ ok: true });
  params.push(id);
  db.prepare(`UPDATE codes SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  res.json({ ok: true });
});

app.delete('/api/admin/codes/:id', requirePerm('codes'), (req, res) => {
  const id = Number(req.params.id);
  const code = db.prepare('SELECT * FROM codes WHERE id = ?').get(id);
  if (!code) return res.status(404).json({ error: 'No encontrado' });
  if (!req.admin.permissions.all_codes && code.created_by !== req.admin.id) {
    return res.status(403).json({ error: 'No puedes borrar este código' });
  }
  db.prepare('DELETE FROM user_sessions WHERE code_id = ?').run(id);
  db.prepare('DELETE FROM codes WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const now = Date.now();
  let codes;
  if (req.admin.permissions.all_codes) {
    codes = db.prepare('SELECT expires_at, disabled FROM codes').all();
  } else {
    codes = db.prepare('SELECT expires_at, disabled FROM codes WHERE created_by = ?').all(req.admin.id);
  }
  const total = codes.length;
  const active = codes.filter(c => !c.disabled && new Date(c.expires_at).getTime() > now).length;
  const expired = total - active;
  const channels = db.prepare('SELECT COUNT(*) as c FROM channels').get().c;
  const folders = db.prepare('SELECT COUNT(*) as c FROM folders').get().c;
  const movies = db.prepare('SELECT COUNT(*) as c FROM movies').get().c;
  res.json({ total, active, expired, channels, folders, movies });
});

// ---------- Sub-admin management (super only) ----------
app.post('/api/admin/subadmins', requireSuperAdmin, (req, res) => {
  const { username, password, allowed_units = ['days'], credits = 0, default_duration = 30, permissions = {} } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Usuario y clave requeridos' });
  const exists = db.prepare('SELECT 1 FROM admins WHERE username = ?').get(username.trim());
  if (exists) return res.status(400).json({ error: 'Ya existe un admin con ese usuario' });
  const hash = bcrypt.hashSync(password, 10);
  const perms = { ...DEFAULT_PERMS, ...permissions, subadmins: false }; // sub-admins can never manage other sub-admins
  db.prepare(`INSERT INTO admins (username, password_hash, role, credits, allowed_units, default_duration, permissions, created_at)
    VALUES (?, ?, 'sub', ?, ?, ?, ?, ?)`).run(
    username.trim(), hash, Number(credits) || 0,
    JSON.stringify(allowed_units), Number(default_duration) || 30,
    JSON.stringify(perms), nowISO()
  );
  res.json({ ok: true });
});

app.get('/api/admin/subadmins', requireSuperAdmin, (req, res) => {
  const rows = db.prepare(`SELECT id, username, role, credits, allowed_units, default_duration, permissions, created_at
    FROM admins WHERE role = 'sub' ORDER BY created_at DESC`).all();
  rows.forEach(r => {
    r.allowed_units = JSON.parse(r.allowed_units || '[]');
    r.permissions = parsePerms(r.permissions, 'sub');
  });
  res.json({ subadmins: rows });
});

app.patch('/api/admin/subadmins/:id', requireSuperAdmin, (req, res) => {
  const id = Number(req.params.id);
  const { credits, allowed_units, default_duration, password, permissions } = req.body || {};
  const updates = [], params = [];
  if (typeof credits === 'number') { updates.push('credits = ?'); params.push(credits); }
  if (typeof credits === 'string' && credits.match(/^[+-]\d+$/)) {
    const cur = db.prepare('SELECT credits FROM admins WHERE id = ?').get(id);
    if (!cur) return res.status(404).json({ error: 'No encontrado' });
    updates.push('credits = ?'); params.push(cur.credits + Number(credits));
  }
  if (Array.isArray(allowed_units)) { updates.push('allowed_units = ?'); params.push(JSON.stringify(allowed_units)); }
  if (typeof default_duration === 'number') { updates.push('default_duration = ?'); params.push(default_duration); }
  if (password) { updates.push('password_hash = ?'); params.push(bcrypt.hashSync(password, 10)); }
  if (permissions && typeof permissions === 'object') {
    const perms = { ...DEFAULT_PERMS, ...permissions, subadmins: false };
    updates.push('permissions = ?'); params.push(JSON.stringify(perms));
  }
  if (!updates.length) return res.json({ ok: true });
  params.push(id);
  db.prepare(`UPDATE admins SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  res.json({ ok: true });
});

app.delete('/api/admin/subadmins/:id', requireSuperAdmin, (req, res) => {
  const id = Number(req.params.id);
  const a = db.prepare('SELECT * FROM admins WHERE id = ?').get(id);
  if (!a || a.role !== 'sub') return res.status(404).json({ error: 'No encontrado' });
  db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').run(id);
  db.prepare('DELETE FROM admins WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- Folders & Channels ----------
app.get('/api/admin/folders', requirePerm('folders'), (req, res) => {
  const folders = db.prepare('SELECT * FROM folders ORDER BY name ASC').all();
  folders.forEach(f => {
    f.channel_count = db.prepare('SELECT COUNT(*) as c FROM channels WHERE folder_id = ?').get(f.id).c;
  });
  res.json({ folders });
});

app.post('/api/admin/folders', requirePerm('folders'), (req, res) => {
  const { name } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nombre requerido' });
  const info = db.prepare('INSERT INTO folders (name, created_at) VALUES (?, ?)').run(name.trim(), nowISO());
  res.json({ ok: true, id: info.lastInsertRowid });
});

app.delete('/api/admin/folders/:id', requirePerm('folders'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE channels SET folder_id = NULL WHERE folder_id = ?').run(id);
  db.prepare('DELETE FROM folders WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.get('/api/admin/channels', requirePerm('channels'), (req, res) => {
  const folderId = req.query.folder_id ? Number(req.query.folder_id) : null;
  let rows;
  if (folderId !== null) {
    rows = db.prepare('SELECT * FROM channels WHERE folder_id = ? ORDER BY name ASC').all(folderId);
  } else {
    rows = db.prepare('SELECT * FROM channels ORDER BY name ASC').all();
  }
  res.json({ channels: rows });
});

app.patch('/api/admin/channels/:id', requirePerm('channels'), (req, res) => {
  const id = Number(req.params.id);
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
  if (!ch) return res.status(404).json({ error: 'Canal no encontrado' });
  const { name, url, logo, folder_id, category } = req.body || {};
  const updates = [], params = [];
  if (typeof name === 'string' && name.trim()) { updates.push('name = ?'); params.push(name.trim()); }
  if (typeof url === 'string' && url.trim()) { updates.push('url = ?'); params.push(url.trim()); updates.push('status = ?'); params.push('unknown'); }
  if (typeof logo === 'string') { updates.push('logo = ?'); params.push(logo.trim() || null); }
  if (folder_id !== undefined) { updates.push('folder_id = ?'); params.push(folder_id ? Number(folder_id) : null); }
  if (typeof category === 'string') { updates.push('category = ?'); params.push(category.trim() || null); }
  if (!updates.length) return res.json({ ok: true });
  params.push(id);
  db.prepare(`UPDATE channels SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  res.json({ ok: true });
});

// Parse M3U or text format. Supports: standard #EXTM3U with #EXTINF:-1,Name and url,
// OR plain "name,url" / "name|url" lines, OR just URL per line, OR a name on one line
// followed by one or more URLs (the second URL of the same name becomes "Name 2", etc.).
function parseM3U(text) {
  const lines = text.split(/\r?\n/);
  const channels = [];
  let pendingName = null;
  let pendingLogo = null;
  let pendingGroup = null;
  let lastFreeName = null; // for free-form "name then urls" blocks
  let lastFreeNameCount = 0;
  for (let raw of lines) {
    const line = raw.trim();
    if (!line) { /* keep state */ continue; }
    if (line.toUpperCase().startsWith('#EXTM3U')) continue;
    if (line.toUpperCase().startsWith('#EXTINF')) {
      const commaIdx = line.indexOf(',');
      pendingName = commaIdx >= 0 ? line.substring(commaIdx + 1).trim() : null;
      const logoM = line.match(/tvg-logo="([^"]+)"/i);
      pendingLogo = logoM ? logoM[1] : null;
      const grpM = line.match(/group-title="([^"]+)"/i);
      pendingGroup = grpM ? grpM[1] : null;
      lastFreeName = null; lastFreeNameCount = 0;
      continue;
    }
    if (line.startsWith('#')) continue;

    const isUrlOnly = /^https?:\/\//i.test(line);
    const inline = line.match(/^(.+?)\s*[,|]\s*(https?:\/\/.+)$/i);

    if (isUrlOnly) {
      let name, group, logo;
      if (pendingName) {
        name = pendingName; group = pendingGroup; logo = pendingLogo;
        lastFreeName = pendingName; lastFreeNameCount = 1;
      } else if (lastFreeName) {
        // second/third URL after a name → "Name 2", "Name 3" ...
        lastFreeNameCount++;
        name = `${lastFreeName} ${lastFreeNameCount}`;
        group = null; logo = null;
      } else {
        name = (line.split('/').pop() || 'Canal').substring(0, 40);
        group = null; logo = null;
      }
      channels.push({ name, url: line, logo, group });
      pendingName = pendingLogo = pendingGroup = null;
    } else if (inline) {
      const name = inline[1].trim();
      const url = inline[2].trim();
      channels.push({ name, url, logo: pendingLogo, group: pendingGroup });
      pendingName = pendingLogo = pendingGroup = null;
      lastFreeName = name; lastFreeNameCount = 1;
    } else {
      // Plain name line (no URL on it). Stash for the next URL line(s).
      lastFreeName = line;
      lastFreeNameCount = 0;
      pendingName = null; pendingLogo = null; pendingGroup = null;
    }
  }
  return channels;
}

app.post('/api/admin/channels/import', requirePerm('channels'), upload.array('files', 200), (req, res) => {
  const folderId = req.body.folder_id ? Number(req.body.folder_id) : null;
  let allText = '';
  if (req.files && req.files.length) {
    for (const f of req.files) {
      // Use the original filename (without extension) as a stash name so the parser
      // can pair "name file → urls" if no #EXTINF/#name line is present
      const baseName = (f.originalname || '').replace(/\.[^.]+$/, '').trim();
      const txt = f.buffer.toString('utf-8');
      const stripped = txt.replace(/^\uFEFF/, '');
      const startsWithUrl = /^\s*https?:\/\//i.test(stripped);
      const hasExtInf = /#EXTINF/i.test(stripped);
      // If the file is a plain list of URLs and we have a filename, prefix it as
      // a "free name" line so the parser names the channels after the file.
      if (baseName && !hasExtInf && startsWithUrl) {
        allText += '\n' + baseName + '\n' + stripped;
      } else {
        allText += '\n' + stripped;
      }
    }
  }
  if (req.body.text) allText += '\n' + req.body.text;
  if (!allText.trim()) return res.status(400).json({ error: 'No se proporcionó contenido' });
  const parsed = parseM3U(allText);
  if (!parsed.length) return res.status(400).json({ error: 'No se encontraron canales válidos' });
  const insert = db.prepare(`INSERT INTO channels (name, url, logo, folder_id, group_name, category, created_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown')`);
  let added = 0;
  const tx = db.transaction(() => {
    for (const c of parsed) {
      let fid = folderId;
      if (fid === null && c.group) {
        let row = db.prepare('SELECT id FROM folders WHERE name = ?').get(c.group);
        if (!row) {
          const r = db.prepare('INSERT INTO folders (name, created_at) VALUES (?, ?)').run(c.group, nowISO());
          fid = r.lastInsertRowid;
        } else fid = row.id;
      }
      insert.run(c.name, c.url, c.logo || null, fid, c.group || null, c.group || null, nowISO());
      added++;
    }
  });
  tx();
  res.json({ ok: true, added });
});

app.post('/api/admin/channels', requirePerm('channels'), (req, res) => {
  const { name, url, folder_id, logo, category } = req.body || {};
  if (!name || !url) return res.status(400).json({ error: 'Nombre y URL requeridos' });
  const info = db.prepare(`INSERT INTO channels (name, url, logo, folder_id, category, created_at, status)
    VALUES (?, ?, ?, ?, ?, ?, 'unknown')`).run(name, url, logo || null, folder_id || null, category || null, nowISO());
  res.json({ ok: true, id: info.lastInsertRowid });
});

app.delete('/api/admin/channels/:id', requirePerm('channels'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM channels WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.post('/api/admin/channels/bulk-delete', requirePerm('channels'), (req, res) => {
  const { ids = [] } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'IDs requeridos' });
  const stmt = db.prepare('DELETE FROM channels WHERE id = ?');
  const tx = db.transaction(() => { for (const id of ids) stmt.run(Number(id)); });
  tx();
  res.json({ ok: true, removed: ids.length });
});

// ---------- Movies ----------
app.get('/api/admin/movies', requirePerm('movies'), (req, res) => {
  const rows = db.prepare('SELECT * FROM movies ORDER BY created_at DESC').all();
  res.json({ movies: rows });
});

app.post('/api/admin/movies', requirePerm('movies'), (req, res) => {
  const { title, url, poster, category, year, description } = req.body || {};
  if (!title || !url) return res.status(400).json({ error: 'Título y URL requeridos' });
  const info = db.prepare(`INSERT INTO movies (title, url, poster, category, year, description, created_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown')`).run(
    title.trim(), url.trim(), poster || null, category || null,
    year ? Number(year) : null, description || null, nowISO()
  );
  res.json({ ok: true, id: info.lastInsertRowid });
});

app.delete('/api/admin/movies/:id', requirePerm('movies'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM movies WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.post('/api/admin/movies/bulk-delete', requirePerm('movies'), (req, res) => {
  const { ids = [] } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'IDs requeridos' });
  const stmt = db.prepare('DELETE FROM movies WHERE id = ?');
  const tx = db.transaction(() => { for (const id of ids) stmt.run(Number(id)); });
  tx();
  res.json({ ok: true, removed: ids.length });
});

// Parse an M3U/text-style movies list. Reuses parseM3U for channel-style entries
// where group-title becomes the category.
app.post('/api/admin/movies/import', requirePerm('movies'), upload.array('files', 50), (req, res) => {
  const defaultCategory = (req.body.category || '').trim() || null;
  let allText = '';
  if (req.files && req.files.length) {
    for (const f of req.files) allText += '\n' + f.buffer.toString('utf-8');
  }
  if (req.body.text) allText += '\n' + req.body.text;
  if (!allText.trim()) return res.status(400).json({ error: 'No se proporcionó contenido' });
  const parsed = parseM3U(allText);
  if (!parsed.length) return res.status(400).json({ error: 'No se encontraron películas válidas' });
  const insert = db.prepare(`INSERT INTO movies (title, url, poster, category, created_at, status)
    VALUES (?, ?, ?, ?, ?, 'unknown')`);
  let added = 0;
  const tx = db.transaction(() => {
    for (const c of parsed) {
      insert.run(c.name, c.url, c.logo || null, c.group || defaultCategory, nowISO());
      added++;
    }
  });
  tx();
  res.json({ ok: true, added });
});

let movieCheckInProgress = false;
let movieCheckProgress = { running: false, total: 0, done: 0, ok: 0, fail: 0 };

app.post('/api/admin/movies/check', requirePerm('checker'), async (req, res) => {
  if (movieCheckInProgress) return res.status(409).json({ error: 'Ya hay una verificación en curso' });
  const { ids } = req.body || {};
  let movies;
  if (Array.isArray(ids) && ids.length) {
    const placeholders = ids.map(() => '?').join(',');
    movies = db.prepare(`SELECT id, url FROM movies WHERE id IN (${placeholders})`).all(...ids);
  } else {
    movies = db.prepare('SELECT id, url FROM movies').all();
  }
  movieCheckInProgress = true;
  movieCheckProgress = { running: true, total: movies.length, done: 0, ok: 0, fail: 0 };
  res.json({ ok: true, total: movies.length });

  const concurrency = 8;
  let idx = 0;
  async function worker() {
    while (idx < movies.length) {
      const my = idx++;
      const m = movies[my];
      const r = await checkUrl(m.url);
      const status = r.ok ? 'ok' : 'bad';
      db.prepare('UPDATE movies SET status = ?, last_check = ?, check_reason = ? WHERE id = ?')
        .run(status, nowISO(), r.reason || '', m.id);
      movieCheckProgress.done++;
      if (r.ok) movieCheckProgress.ok++; else movieCheckProgress.fail++;
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, movies.length); i++) workers.push(worker());
  Promise.all(workers).finally(() => {
    movieCheckInProgress = false;
    movieCheckProgress.running = false;
  });
});

app.get('/api/admin/movies/check/progress', requirePerm('checker'), (req, res) => {
  res.json(movieCheckProgress);
});

// ---------- Packages ----------
app.get('/api/admin/packages', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT * FROM packages ORDER BY name ASC').all();
  res.json({ packages: rows });
});

app.post('/api/admin/packages', requireSuperAdmin, (req, res) => {
  const { name, price, duration_value, duration_unit, active = 1 } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nombre requerido' });
  if (!duration_value || !duration_unit) return res.status(400).json({ error: 'Duración requerida' });
  const validUnits = ['minutes','hours','days','months','years'];
  if (!validUnits.includes(duration_unit)) return res.status(400).json({ error: 'Unidad inválida' });
  const info = db.prepare(`INSERT INTO packages (name, price, duration_value, duration_unit, active, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(
    name.trim(), Math.max(0, Number(price) || 1),
    Number(duration_value) || 30, duration_unit, active ? 1 : 0, nowISO()
  );
  res.json({ ok: true, id: info.lastInsertRowid });
});

app.patch('/api/admin/packages/:id', requireSuperAdmin, (req, res) => {
  const id = Number(req.params.id);
  const { name, price, duration_value, duration_unit, active } = req.body || {};
  const updates = [], params = [];
  if (typeof name === 'string' && name.trim()) { updates.push('name = ?'); params.push(name.trim()); }
  if (typeof price === 'number') { updates.push('price = ?'); params.push(Math.max(0, price)); }
  if (typeof duration_value === 'number') { updates.push('duration_value = ?'); params.push(duration_value); }
  if (typeof duration_unit === 'string') { updates.push('duration_unit = ?'); params.push(duration_unit); }
  if (typeof active === 'number' || typeof active === 'boolean') { updates.push('active = ?'); params.push(active ? 1 : 0); }
  if (!updates.length) return res.json({ ok: true });
  params.push(id);
  db.prepare(`UPDATE packages SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  res.json({ ok: true });
});

app.delete('/api/admin/packages/:id', requireSuperAdmin, (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM packages WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- M3U8 health check ----------
async function checkUrl(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(url, { method: 'GET', signal: controller.signal, headers: { 'User-Agent': 'Mozilla/5.0 SUPERTV-Checker' } });
    clearTimeout(timer);
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    // Try to read a bit
    const text = await r.text();
    if (text.includes('#EXTM3U') || ct.includes('mpegurl') || ct.includes('m3u') || url.toLowerCase().includes('.m3u8')) {
      // Looks like an m3u8 playlist
      if (text.includes('#EXTM3U')) return { ok: true, reason: 'OK' };
      return { ok: r.ok, reason: 'OK (sin EXTM3U)' };
    }
    return { ok: r.ok, reason: 'Respuesta OK' };
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, reason: e.name === 'AbortError' ? 'Timeout' : (e.message || 'Error') };
  }
}

let checkInProgress = false;
let checkProgress = { running: false, total: 0, done: 0, ok: 0, fail: 0 };

app.post('/api/admin/channels/check', requirePerm('checker'), async (req, res) => {
  if (checkInProgress) return res.status(409).json({ error: 'Ya hay una verificación en curso' });
  const { ids } = req.body || {};
  let channels;
  if (Array.isArray(ids) && ids.length) {
    const placeholders = ids.map(() => '?').join(',');
    channels = db.prepare(`SELECT id, url FROM channels WHERE id IN (${placeholders})`).all(...ids);
  } else {
    channels = db.prepare('SELECT id, url FROM channels').all();
  }
  checkInProgress = true;
  checkProgress = { running: true, total: channels.length, done: 0, ok: 0, fail: 0 };
  res.json({ ok: true, total: channels.length });

  // Run in background with limited concurrency
  const concurrency = 8;
  let idx = 0;
  async function worker() {
    while (idx < channels.length) {
      const my = idx++;
      const ch = channels[my];
      const r = await checkUrl(ch.url);
      const status = r.ok ? 'ok' : 'bad';
      db.prepare('UPDATE channels SET status = ?, last_check = ?, check_reason = ? WHERE id = ?')
        .run(status, nowISO(), r.reason || '', ch.id);
      checkProgress.done++;
      if (r.ok) checkProgress.ok++; else checkProgress.fail++;
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, channels.length); i++) workers.push(worker());
  Promise.all(workers).finally(() => {
    checkInProgress = false;
    checkProgress.running = false;
  });
});

app.get('/api/admin/channels/check/progress', requirePerm('checker'), (req, res) => {
  res.json(checkProgress);
});

// ---------- User-facing endpoints ----------
// A session is considered "stale" (the device is gone) if we haven't heard from it
// in this many ms. Active devices ping /api/me every minute, so 5 minutes is safe.
const SESSION_STALE_MS = 5 * 60 * 1000;
const USER_COOKIE_MS   = 365 * 24 * 60 * 60 * 1000; // 1 year — only kicked by another device

app.post('/api/login', (req, res) => {
  const { code, force } = req.body || {};
  const myCookieToken = req.cookies.user_token;
  if (!code) return res.status(400).json({ error: 'Ingresa tu código', reason: 'empty' });
  const c = db.prepare('SELECT * FROM codes WHERE code = ?').get(String(code).trim().toUpperCase());
  if (!c) return res.status(404).json({ error: 'código no existe', reason: 'not_found' });
  if (c.disabled) return res.status(403).json({ error: 'Código deshabilitado', reason: 'disabled' });
  if (new Date(c.expires_at).getTime() <= Date.now()) return res.status(403).json({ error: 'Código expirado', reason: 'expired' });

  // Single-device enforcement.
  // Look at any other active session for this code that is NOT mine.
  const others = db.prepare(`SELECT token, last_seen, created_at FROM user_sessions WHERE code_id = ? AND token != ?`)
    .all(c.id, myCookieToken || '');
  const now = Date.now();
  const liveOther = others.find(s => {
    const ls = s.last_seen ? new Date(s.last_seen).getTime() : new Date(s.created_at).getTime();
    return (now - ls) < SESSION_STALE_MS;
  });
  if (liveOther && !force) {
    return res.status(409).json({ error: 'código en uso en otro dispositivo', reason: 'in_use' });
  }
  // If forcing or the other session is stale, kick all other sessions for this code.
  if (others.length) {
    db.prepare('DELETE FROM user_sessions WHERE code_id = ? AND token != ?').run(c.id, myCookieToken || '');
  }

  if (!c.used_at) db.prepare('UPDATE codes SET used_at = ?, used = 1 WHERE id = ?').run(nowISO(), c.id);

  // Reuse the cookie token if valid for this code, otherwise create a new one
  let token = null;
  if (myCookieToken) {
    const own = db.prepare('SELECT 1 FROM user_sessions WHERE token = ? AND code_id = ?').get(myCookieToken, c.id);
    if (own) token = myCookieToken;
  }
  if (!token) {
    token = newToken();
    db.prepare('INSERT INTO user_sessions (token, code_id, created_at, last_seen) VALUES (?, ?, ?, ?)')
      .run(token, c.id, nowISO(), nowISO());
  } else {
    db.prepare('UPDATE user_sessions SET last_seen = ? WHERE token = ?').run(nowISO(), token);
  }
  res.cookie('user_token', token, { httpOnly: true, sameSite: 'lax', maxAge: USER_COOKIE_MS });
  res.json({ ok: true, expires_at: c.expires_at });
});

app.post('/api/logout', (req, res) => {
  const t = req.cookies.user_token;
  if (t) db.prepare('DELETE FROM user_sessions WHERE token = ?').run(t);
  res.clearCookie('user_token');
  res.json({ ok: true });
});

app.get('/api/me', requireUser, (req, res) => {
  const ms = new Date(req.user.expires_at).getTime() - Date.now();
  // Heartbeat: refresh last_seen + extend cookie so persistent sessions stay alive
  db.prepare('UPDATE user_sessions SET last_seen = ? WHERE token = ?').run(nowISO(), req.user.sessionToken);
  res.cookie('user_token', req.user.sessionToken, { httpOnly: true, sameSite: 'lax', maxAge: USER_COOKIE_MS });
  res.json({ code: req.user.code, expires_at: req.user.expires_at, ms_left: Math.max(0, ms) });
});

// Kept for back-compat but no longer needed by the user UI.
app.get('/api/folders', requireUser, (req, res) => {
  const folders = db.prepare(`SELECT f.id, f.name,
    (SELECT COUNT(*) FROM channels c WHERE c.folder_id = f.id AND c.status != 'bad') as channel_count
    FROM folders f ORDER BY f.name ASC`).all();
  const orphans = db.prepare("SELECT COUNT(*) as c FROM channels WHERE folder_id IS NULL AND status != 'bad'").get().c;
  if (orphans > 0) folders.unshift({ id: 0, name: 'Sin carpeta', channel_count: orphans });
  res.json({ folders });
});

app.get('/api/search', requireUser, (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q || q.length < 2) return res.json({ channels: {}, movies: {}, total: 0 });
  const like = '%' + q.replace(/[%_]/g, m => '\\' + m) + '%';
  const channelRows = db.prepare(`
    SELECT c.id, c.name, c.url, c.logo, f.id as folder_id, f.name as folder_name
    FROM channels c
    LEFT JOIN folders f ON c.folder_id = f.id
    WHERE c.name LIKE ? ESCAPE '\\' AND c.status != 'bad'
    ORDER BY f.name, c.name
    LIMIT 200
  `).all(like);
  const movieRows = db.prepare(`
    SELECT id, title, url, poster, category, year
    FROM movies
    WHERE title LIKE ? ESCAPE '\\' AND status != 'bad'
    ORDER BY category, title
    LIMIT 200
  `).all(like);
  const channels = {};
  for (const c of channelRows) {
    const key = c.folder_name || 'Sin carpeta';
    (channels[key] = channels[key] || []).push({ id: c.id, name: c.name, url: c.url, logo: c.logo });
  }
  const movies = {};
  for (const m of movieRows) {
    const key = m.category || 'Sin categoría';
    (movies[key] = movies[key] || []).push({ id: m.id, title: m.title, url: m.url, poster: m.poster, year: m.year });
  }
  res.json({ channels, movies, total: channelRows.length + movieRows.length });
});

app.get('/api/movie-categories', requireUser, (req, res) => {
  const rows = db.prepare(`SELECT category as name, COUNT(*) as movie_count
    FROM movies WHERE status != 'bad' GROUP BY category ORDER BY category ASC`).all();
  // Replace null categories with "Sin categoría"
  rows.forEach(r => { if (!r.name) r.name = 'Sin categoría'; });
  res.json({ categories: rows });
});

app.get('/api/movies', requireUser, (req, res) => {
  const cat = req.query.category;
  let rows;
  if (cat === 'Sin categoría' || cat === '__none__') {
    rows = db.prepare("SELECT id, title, url, poster, category, year, description FROM movies WHERE category IS NULL AND status != 'bad' ORDER BY title ASC").all();
  } else if (cat) {
    rows = db.prepare("SELECT id, title, url, poster, category, year, description FROM movies WHERE category = ? AND status != 'bad' ORDER BY title ASC").all(cat);
  } else {
    rows = db.prepare("SELECT id, title, url, poster, category, year, description FROM movies WHERE status != 'bad' ORDER BY title ASC").all();
  }
  res.json({ movies: rows });
});

app.get('/api/channels', requireUser, (req, res) => {
  // Flat list of every channel that's not marked as broken.
  const rows = db.prepare(`SELECT id, name, url, logo, group_name, category
    FROM channels WHERE status != 'bad' ORDER BY name ASC`).all();
  res.json({ channels: rows });
});

// Page routes (SPA-style)
app.get(/^\/admin(\/.*)?$/, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get(/^\/app(\/.*)?$/, (req, res) => res.sendFile(path.join(__dirname, 'public', 'app.html')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error('[server] error:', err);
  res.status(500).json({ error: err.message || 'Error del servidor' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`SUPERTV servidor corriendo en http://0.0.0.0:${PORT}`);
});
