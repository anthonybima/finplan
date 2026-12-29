/**
 * FinPlan Cloud: the FinPlan server (email + password accounts, SQLite storage). Zero npm dependencies (Node 22 `node:sqlite`).
 *
 * Stores, in one SQLite file (DATA_DIR/finplan.db): accounts, sessions, OAuth clients/tokens, FinPlan data (one row per
 * record, readable by the server: see docs/SQLITE_SPEC.md) and the legacy end-to-end encrypted sync copies.
 * The browser sends a PBKDF2-derived login key, which is hashed again here with scrypt: the password never reaches the server.
 *
 *   POST /api/signup   {email, key}           → {token, email}
 *   POST /api/login    {email, key}           → {token, email}
 *   POST /api/logout                          (Bearer)
 *   GET  /api/me                              (Bearer) → {email, files, bytes}
 *   POST /api/password {key, newKey}          (Bearer) → {token}   (other sessions are signed out)
 *   GET  /api/data                            (Bearer) → {rev, data: AppData | null}; ETag, 304 on If-None-Match
 *   GET  /api/data/rev                        (Bearer) → {rev}
 *   PUT  /api/data {baseRev?, settings?|settingsPatch?, upsert?, patch?, delete?, replace?}   (Bearer) → {rev}
 *   DELETE /api/data                          (Bearer) → {rev}     (wipe everything)
 *   GET  /api/data/export                     (Bearer) → AppData JSON download
 *   GET|POST /api/files, GET|PUT|DELETE /api/files/:id   (Bearer) legacy encrypted copies
 *   GET  /api/pluang/status, POST /api/pluang/{connect,finish,call,disconnect}, GET /api/pluang/callback   (Bearer; callback: state)
 *                                             read-only bridge to Pluang's official MCP server (tokens encrypted at rest)
 *   GET  /api/health
 *   /mcp + /oauth/* + /.well-known/*          Claude connector (OAuth 2.1 + MCP)
 *
 *   Passkeys (Face ID / fingerprint / Windows Hello via WebAuthn), step-up, per-user security rules, recovery codes:
 *   POST /api/passkey/login/{options,verify} · POST /api/recovery/login (public) · GET /api/passkey · POST /api/passkey/register/{options,verify}
 *   PATCH|DELETE /api/passkey/:id · POST /api/stepup/{passkey/options,passkey/verify,password} · GET|PUT /api/security · POST /api/security/ack · POST /api/recovery/generate
 *
 *   GET  /api/invite/:code                   is an invite / reset link still usable → {valid, email?, reset?}
 *   GET|POST /api/admin/users|invites, DELETE /api/admin/invites/:id, DELETE /api/admin/users/:id {confirm: email},
 *   POST /api/admin/users/:id/reset            owner only: list users · invite someone (single-use link) · revoke · remove a member · password-reset link
 *
 * Sign-up policy (env): ALLOWED_EMAILS="a@x.com,b@y.com" → only those; otherwise SIGNUP=first (default: only the
 * first account, then closed) | open | closed. The owner (first account) can always invite people with a single-use link.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.umask(0o077);
const DATA = process.env.DATA_DIR || '/data';
const PORT = Number(process.env.PORT) || 8080;
const ALLOWED = (process.env.ALLOWED_EMAILS || '').split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
const SIGNUP = (process.env.SIGNUP || 'first').toLowerCase();
const MAX_BODY = 25 * 1024 * 1024;          // one request body / one stored copy
const MAX_FILES = 40;                       // legacy copies per user
const MAX_BYTES = 250 * 1024 * 1024;        // legacy copies per user
const SESSION_DAYS = 30;
const IDLE_MIN = Number(process.env.SESSION_IDLE_MIN) || 60; // write throttle = IDLE_MIN/60 (1 min by default); a session with no real activity (not background polling) for this long is signed out
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };
const PART = 200000;                        // max characters per MCP part (data_get serves 150000)

/* ------------------------------------------------------------------ storage (SQLite) */

await fs.mkdir(DATA, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path.join(DATA, 'finplan.db'));
const T = (f) => (r) => (r[f] == null ? null : String(r[f]));
const N = (f) => (r) => (typeof r[f] === 'number' || (typeof r[f] === 'string' && r[f] !== '') ? (Number.isFinite(+r[f]) ? +r[f] : null) : null);
/** One map drives every data read/write: key = the row's id field, cols = indexed columns derived from the row (full row JSON lives in `data`). */
const COLLECTIONS = {
  accounts:  { key: 'id', cols: { name: T('name'), kind: T('kind'), asset_class: T('assetClass'), grp: T('group'), currency: T('currency'), balance: N('balance'), fx_balance: N('fxBalance'), synced: T('synced'), updated: T('updatedAt') } },
  txns:      { key: 'id', cols: { date: T('date'), amount: N('amount'), type: T('type'), category: T('category'), account: T('account'), note: T('note') } },
  budgets:   { key: 'category', cols: { category: T('category'), lim: N('limit') } },
  goals:     { key: 'id', cols: { name: T('name'), target: N('target'), current: N('current'), target_date: T('targetDate') } },
  snapshots: { key: 'date', cols: { date: T('date'), net_worth: N('netWorth'), assets: N('assets'), liabilities: N('liabilities') } },
  holdings:  { key: 'id', cols: { source: T('source'), symbol: T('symbol'), asset_class: T('assetClass'), qty: N('qty'), avg_price: N('avgPrice'), price: N('price'), currency: T('currency') } },
  policies:  { key: 'id', cols: { name: T('name'), insurer: T('insurer'), type: T('type'), coverage: N('coverage'), premium: N('premium'), currency: T('currency') } },
  allocations: { key: 'id', cols: { date: T('date'), amount: N('amount'), status: T('status'), txn: T('txn') } },
  devices:   { key: 'id', cols: { name: T('name'), status: T('status'), last_seen: T('lastSeen') } },
};
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS meta_kv (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, created TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0, name TEXT);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, exp INTEGER NOT NULL, created INTEGER NOT NULL, last_used INTEGER);
CREATE TABLE IF NOT EXISTS oauth_clients (id TEXT PRIMARY KEY, name TEXT, redirect_uris TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_tokens (token_hash TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, exp INTEGER NOT NULL, client TEXT);
CREATE TABLE IF NOT EXISTS sync_files (id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT, app_properties TEXT, modified TEXT, size INTEGER, body TEXT);
CREATE TABLE IF NOT EXISTS user_data (uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, rev INTEGER NOT NULL DEFAULT 0, settings TEXT, version INTEGER, updated TEXT);
CREATE TABLE IF NOT EXISTS accounts (uid TEXT NOT NULL, id TEXT NOT NULL, name TEXT, kind TEXT, asset_class TEXT, grp TEXT, currency TEXT, balance REAL, fx_balance REAL, synced TEXT, updated TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS txns (uid TEXT NOT NULL, id TEXT NOT NULL, date TEXT, amount REAL, type TEXT, category TEXT, account TEXT, note TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE INDEX IF NOT EXISTS txns_date ON txns(uid, date);
CREATE TABLE IF NOT EXISTS holdings (uid TEXT NOT NULL, id TEXT NOT NULL, source TEXT, symbol TEXT, asset_class TEXT, qty REAL, avg_price REAL, price REAL, currency TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS budgets (uid TEXT NOT NULL, id TEXT NOT NULL, category TEXT, lim REAL, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS goals (uid TEXT NOT NULL, id TEXT NOT NULL, name TEXT, target REAL, current REAL, target_date TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS snapshots (uid TEXT NOT NULL, id TEXT NOT NULL, date TEXT, net_worth REAL, assets REAL, liabilities REAL, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS policies (uid TEXT NOT NULL, id TEXT NOT NULL, name TEXT, insurer TEXT, type TEXT, coverage REAL, premium REAL, currency TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS allocations (uid TEXT NOT NULL, id TEXT NOT NULL, date TEXT, amount REAL, status TEXT, txn TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS devices (uid TEXT NOT NULL, id TEXT NOT NULL, name TEXT, status TEXT, last_seen TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS pluang_auth (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, client_id TEXT, client_secret TEXT, redirect_uri TEXT, access_token TEXT, refresh_token TEXT, expires_at INTEGER, scope TEXT, pending_state TEXT, pending_verifier TEXT, pending_at INTEGER, created_at INTEGER);
CREATE INDEX IF NOT EXISTS pluang_state ON pluang_auth(pending_state);
CREATE TABLE IF NOT EXISTS audit (at TEXT NOT NULL, uid TEXT, event TEXT NOT NULL, detail TEXT);`);

const stmts = new Map(); // sql → prepared statement
const st = (sql) => { let s = stmts.get(sql); if (!s) stmts.set(sql, (s = db.prepare(sql))); return s; };
const one = (sql, ...a) => st(sql).get(...a);
const all = (sql, ...a) => st(sql).all(...a);
const run = (sql, ...a) => st(sql).run(...a);
const addCol = (table, col, def) => { if (!all(`PRAGMA table_info(${table})`).some((c) => c.name === col)) { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); return true; } return false; }; // older database
if (addCol('sessions', 'last_used', 'INTEGER')) db.exec(`UPDATE sessions SET last_used=${Date.now()}`);
addCol('users', 'role', "TEXT NOT NULL DEFAULT 'member'");
addCol('users', 'webauthn_handle', 'TEXT');      // random per-user id for passkeys (not the uid, not the email)
addCol('users', 'security', 'TEXT');             // per-user security rules (JSON; unset keys use SEC_DEFAULTS)
addCol('sessions', 'stepup_at', 'INTEGER NOT NULL DEFAULT 0'); // last biometric / password confirmation
db.exec(`CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, public_key TEXT NOT NULL, alg INTEGER NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, transports TEXT, name TEXT, created_at INTEGER NOT NULL, last_used INTEGER, backed_up INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS passkeys_uid ON passkeys(uid);
CREATE TABLE IF NOT EXISTS recovery_codes (uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, code_hash TEXT NOT NULL, used_at INTEGER, PRIMARY KEY (uid, code_hash));
CREATE TABLE IF NOT EXISTS sign_ins (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL, device TEXT, method TEXT, is_new INTEGER NOT NULL DEFAULT 0, sid TEXT, ack INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS sign_ins_uid ON sign_ins(uid, id)`);
if (!one("SELECT 1 FROM users WHERE role='owner'")) run("UPDATE users SET role='owner' WHERE rowid=(SELECT MIN(rowid) FROM users)"); // the earliest account owns the server
db.exec(`CREATE TABLE IF NOT EXISTS invites (code_hash TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL DEFAULT 'invite', uid TEXT REFERENCES users(id) ON DELETE CASCADE, email TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, used_by TEXT)`); // kind: invite = new account · reset = new password for uid
const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
for (const [name, c] of Object.entries(COLLECTIONS)) {
  const cols = [...Object.keys(c.cols), 'rev', 'data'];
  c.upsert = db.prepare(`INSERT INTO ${name} (uid, id, ${cols}) VALUES (${Array(cols.length + 2).fill('?')}) ON CONFLICT(uid, id) DO UPDATE SET ${cols.map((x) => `${x}=excluded.${x}`)}`);
  c.del = db.prepare(`DELETE FROM ${name} WHERE uid=? AND id=?`);
  c.clear = db.prepare(`DELETE FROM ${name} WHERE uid=?`);
  c.all = db.prepare(`SELECT data FROM ${name} WHERE uid=? ORDER BY rowid`);
  c.get = db.prepare(`SELECT data FROM ${name} WHERE uid=? AND id=?`);
}
const audit = (uid, event, detail) => run('INSERT INTO audit (at, uid, event, detail) VALUES (?,?,?,?)', new Date().toISOString(), uid, event, JSON.stringify(detail));

/* ---- legacy sync copies */
const fileMeta = (r) => ({ id: r.id, name: r.name, modifiedTime: r.modified, size: r.size, appProperties: JSON.parse(r.app_properties || '{}') });
const listFiles = (uid) => all('SELECT id, name, app_properties, modified, size FROM sync_files WHERE uid=? ORDER BY modified DESC', uid).map(fileMeta);
const usage = (uid) => { const u = one('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM sync_files WHERE uid=?', uid); return { files: u.n, bytes: u.bytes }; };

/* ---- FinPlan data */
function readData(uid) {
  const ud = one('SELECT rev, settings FROM user_data WHERE uid=?', uid);
  if (!ud || ud.settings == null) return { rev: ud?.rev ?? 0, data: null };
  const data = { version: 1, settings: JSON.parse(ud.settings) };
  for (const [name, c] of Object.entries(COLLECTIONS)) data[name] = c.all.all(uid).map((r) => JSON.parse(r.data));
  return { rev: ud.rev, data };
}
const revOf = (uid) => one('SELECT rev FROM user_data WHERE uid=?', uid)?.rev ?? 0;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const goodKey = (k) => typeof k === 'string' && k.length > 0 && k.length <= 100;
/** Validates a PUT body, then applies it in ONE transaction. `wipe` = DELETE /api/data. Returns {rev}. */
function applyData(uid, b, wipe = false) {
  if (!isObj(b)) throw new HttpError(400, 'Bad request');
  if (b.settings !== undefined && !isObj(b.settings)) throw new HttpError(400, 'settings must be an object');
  if (b.settingsPatch !== undefined && (!isObj(b.settingsPatch) || b.settings !== undefined)) throw new HttpError(400, 'settingsPatch must be an object (not with settings)');
  const ops = {}; // collection → { up: row[], del: id[] }
  // patch: {collection: [{<key>, field: value | null}]} merges the named fields into existing rows (null removes a field)
  for (const [field, kind] of [['upsert', 'up'], ['delete', 'del'], ['patch', 'patch']]) {
    if (b[field] === undefined) continue;
    if (!isObj(b[field])) throw new HttpError(400, `${field} must be an object`);
    for (const [name, list] of Object.entries(b[field])) {
      const c = COLLECTIONS[name];
      if (!c) throw new HttpError(400, `Unknown collection ${name}`);
      if (!Array.isArray(list)) throw new HttpError(400, `${field}.${name} must be an array`);
      for (const x of list) if (kind === 'del' ? !goodKey(x) : !isObj(x) || !goodKey(x[c.key])) throw new HttpError(400, `Bad ${name} ${kind === 'del' ? 'id' : 'row'}`);
      (ops[name] ??= { up: [], del: [], patch: [] })[kind] = list;
    }
  }
  const counts = { up: 0, del: 0, patched: 0, missing: 0, settings: b.settings !== undefined || b.settingsPatch !== undefined, replace: !!(b.replace || wipe) };
  /** Shallow merge; null deletes a field; the key field is never changed. */
  const merge = (base, p, key) => { const o = { ...base }; for (const [k, v] of Object.entries(p)) if (k !== key) { if (v === null) delete o[k]; else o[k] = v; } return o; };
  const rev = tx(() => {
    run('INSERT INTO user_data (uid) VALUES (?) ON CONFLICT(uid) DO NOTHING', uid);
    const cur = one('SELECT rev, settings FROM user_data WHERE uid=?', uid);
    const rev = cur.rev + 1;
    if (counts.replace) for (const c of Object.values(COLLECTIONS)) c.clear.run(uid);
    if (wipe) run('DELETE FROM pluang_auth WHERE user_id=?', uid); // wiping everything also drops the Pluang sign-in
    for (const [name, o] of Object.entries(ops)) {
      const c = COLLECTIONS[name];
      for (const id of o.del || []) c.del.run(uid, id);
      for (const r of o.up || []) c.upsert.run(uid, r[c.key], ...Object.values(c.cols).map((f) => f(r)), rev, JSON.stringify(r));
      for (const p of o.patch || []) {
        const row = c.get.get(uid, p[c.key]);
        if (!row) { counts.missing++; continue; }
        const r = merge(JSON.parse(row.data), p, c.key);
        c.upsert.run(uid, r[c.key], ...Object.values(c.cols).map((f) => f(r)), rev, JSON.stringify(r)); counts.patched++;
      }
      counts.up += o.up?.length || 0; counts.del += o.del?.length || 0;
    }
    const settings = wipe ? null : b.settings !== undefined ? JSON.stringify(b.settings)
      : b.settingsPatch !== undefined ? JSON.stringify(merge(JSON.parse(cur.settings || '{}'), b.settingsPatch, '')) : cur.settings;
    run('UPDATE user_data SET rev=?, settings=?, version=1, updated=? WHERE uid=?', rev, settings, new Date().toISOString(), uid);
    audit(uid, wipe ? 'data.delete' : 'data.put', counts);
    return rev;
  });
  return { rev, ...(counts.patched || counts.missing ? { patched: counts.patched, missing: counts.missing } : {}) };
}

/* ---- backups (VACUUM INTO, newest 14 kept) and one-time import of the old JSON files */
async function backup() {
  const dir = path.join(DATA, 'backups'); await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, `finplan-${new Date().toISOString().slice(0, 10)}.db`);
  await fs.rm(f, { force: true }); run('VACUUM INTO ?', f);
  for (const n of (await fs.readdir(dir)).filter((x) => /^finplan-\d{4}-\d\d-\d\d\.db$/.test(x)).sort().slice(0, -14)) await fs.rm(path.join(dir, n), { force: true });
}
async function migrateJson() {
  if (one("SELECT v FROM meta_kv WHERE k='schema_version'")) return;
  const readJson = async (p, d) => { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return d; } };
  const users = await readJson(path.join(DATA, 'users.json'), {}), sessions = await readJson(path.join(DATA, 'sessions.json'), {});
  const oauth = { clients: {}, tokens: {}, ...(await readJson(path.join(DATA, 'oauth.json'), {})) };
  const FILES = path.join(DATA, 'files'), files = [];
  for (const uid of await fs.readdir(FILES).catch(() => []))
    for (const n of await fs.readdir(path.join(FILES, uid)).catch(() => []))
      if (/^[a-f0-9]{24}\.json$/.test(n)) { const f = await readJson(path.join(FILES, uid, n), null); if (f && f.id === n.slice(0, -5) && typeof f.body === 'string') files.push({ uid, ...f }); }
  tx(() => {
    for (const [email, u] of Object.entries(users)) run('INSERT OR IGNORE INTO users (id, email, salt, hash, created, fails, lock_until) VALUES (?,?,?,?,?,?,?)', u.id, email, u.salt, u.hash, u.created || new Date().toISOString(), u.fails || 0, u.lockUntil || 0);
    const ids = new Set(all('SELECT id FROM users').map((r) => r.id));
    for (const [h, s] of Object.entries(sessions)) if (ids.has(s.uid)) run('INSERT OR IGNORE INTO sessions (token_hash, uid, exp, created, last_used) VALUES (?,?,?,?,?)', h, s.uid, s.exp, s.created || 0, Date.now());
    for (const [id, c] of Object.entries(oauth.clients)) run('INSERT OR IGNORE INTO oauth_clients VALUES (?,?,?,?)', id, c.name || null, JSON.stringify(c.redirect_uris || []), c.created || 0);
    for (const [h, t] of Object.entries(oauth.tokens)) if (ids.has(t.uid)) run('INSERT OR IGNORE INTO oauth_tokens VALUES (?,?,?,?,?)', h, t.uid, t.kind, t.exp, t.client || null);
    for (const f of files) if (ids.has(f.uid)) run('INSERT OR IGNORE INTO sync_files VALUES (?,?,?,?,?,?,?)', f.id, f.uid, f.name ?? null, JSON.stringify(f.appProperties || {}), f.modifiedTime || null, f.size ?? Buffer.byteLength(f.body), f.body);
  });
  for (const n of ['users.json', 'sessions.json', 'oauth.json', 'files']) if (await fs.stat(path.join(DATA, n)).catch(() => null)) await fs.rename(path.join(DATA, n), path.join(DATA, `${n}.migrated`)).catch((e) => console.error('rename', n, e.message));
  run("INSERT OR REPLACE INTO meta_kv VALUES ('schema_version', '1')");
  console.log(`migrated JSON storage: ${Object.keys(users).length} user(s), ${files.length} copy(ies)`);
}
await migrateJson();
await backup().catch((e) => console.error('backup', e.message));

/* ------------------------------------------------------------------ crypto helpers */

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const scrypt = (key, salt) => new Promise((res, rej) => crypto.scrypt(key, Buffer.from(salt, 'hex'), 32, SCRYPT, (e, b) => (e ? rej(e) : res(b.toString('hex')))));
const same = (a, b) => { const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const DUMMY_SALT = crypto.randomBytes(16).toString('hex');

/** A new session (signing in just confirmed the user, so stepup_at = now) + a coarse record of the device for the new-device alert. */
function newSession(uid, req, method = 'password') {
  const token = crypto.randomBytes(32).toString('base64url'), now = Date.now();
  run('INSERT INTO sessions (token_hash, uid, exp, created, last_used, stepup_at) VALUES (?,?,?,?,?,?)', sha(token), uid, now + SESSION_DAYS * 864e5, now, now, now);
  recordSignIn(uid, sha(token), method, req);
  return token;
}

/* ------------------------------------------------------------------ rate limits */

const buckets = new Map(); // ip → { n, reset }
function limited(ip, max = 10, windowMs = 15 * 60e3) {
  const now = Date.now(); let b = buckets.get(ip);
  if (!b || b.reset < now) { b = { n: 0, reset: now + windowMs }; buckets.set(ip, b); }
  b.n++; return b.n > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
  for (const [k, c] of codes) if (c.exp < now) codes.delete(k);
  for (const [k, c] of chals) if (c.exp < now) chals.delete(k);
  for (const m of [uploads, snaps]) for (const [k, u] of m) if (u.exp < now) m.delete(k);
  run('DELETE FROM sessions WHERE exp<?', now); run('DELETE FROM oauth_tokens WHERE exp<?', now);
}, 10 * 60e3).unref();
setInterval(() => backup().catch((e) => console.error('backup', e.message)), 864e5).unref();

/* ------------------------------------------------------------------ http */

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const KEY = /^[a-f0-9]{64}$/;
const FILE_ID = /^[a-f0-9]{24}$/;
const codes = new Map();   // OAuth: sha(code) → {uid, client, redirect, challenge, exp, scope}
const uploads = new Map(); // MCP upload id → {uid, parts:[], size, exp}
const snaps = new Map();   // uid → {rev, text, exp}: data_get snapshot so all parts come from one revision

function send(res, status, body, type = 'application/json', extra = {}) {
  const text = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(text);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}
async function json(req, limit = 64 * 1024) {
  const ct = req.headers['content-type'] || '';
  if (!ct.startsWith('application/json')) throw new HttpError(415, 'JSON only');
  try { return JSON.parse(await readBody(req, limit)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Bad JSON'); }
}
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function auth(req, activity = true) { // activity=false: background polling must not keep the session alive
  const m = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(req.headers.authorization || '');
  const sid = m && sha(m[1]);
  const s = sid && one('SELECT s.uid, s.exp, s.last_used, s.stepup_at, u.email, u.role, u.security FROM sessions s JOIN users u ON u.id=s.uid WHERE s.token_hash=?', sid);
  if (!s || s.exp < Date.now()) throw new HttpError(401, 'Signed out. Sign in again.');
  const sec = parseSec(s.security), idle = idleOf(sec);
  if (Date.now() - s.last_used > idle * 60e3) { run('DELETE FROM sessions WHERE token_hash=?', sid); throw new HttpError(401, `Signed out after ${idle} minutes without activity. Sign in again.`); }
  if (activity && Date.now() - s.last_used > idle * 1e3) run('UPDATE sessions SET last_used=? WHERE token_hash=?', Date.now(), sid);
  if (s.exp - Date.now() < (SESSION_DAYS / 2) * 864e5) run('UPDATE sessions SET exp=? WHERE token_hash=?', Date.now() + SESSION_DAYS * 864e5, sid); // sliding
  return { uid: s.uid, email: s.email, role: s.role, sid, sec, stepup_at: s.stepup_at };
}
function cleanMeta(b) {
  const props = {};
  if (b.appProperties && typeof b.appProperties === 'object') for (const [k, v] of Object.entries(b.appProperties).slice(0, 12)) if (/^[A-Za-z0-9_]{1,40}$/.test(k)) props[k] = String(v).slice(0, 200);
  return { name: typeof b.name === 'string' ? b.name.slice(0, 120) : undefined, appProperties: props };
}
const userCount = () => one('SELECT COUNT(*) AS n FROM users').n;
function signupAllowed(email) {
  if (ALLOWED.length) return ALLOWED.includes(email);
  if (SIGNUP === 'open') return true;
  if (SIGNUP === 'first') return userCount() === 0;
  return false;
}

/* ------------------------------------------------------------------ invites + owner administration */
const INVITE_MSG = 'This invite link is invalid, expired or already used.';
const SIGNUP_CLOSED = 'New accounts need an invite link from the owner.';
const mintInvite = (me, { kind = 'invite', uid = null, email = null, days = 7 }) => {
  const code = crypto.randomBytes(32).toString('base64url'), now = Date.now(), id = crypto.randomBytes(8).toString('hex');
  const d = Math.min(30, Math.max(1, Math.floor(Number(days)) || 7)), expiresAt = now + d * 864e5;
  run('INSERT INTO invites (code_hash, id, kind, uid, email, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)', sha(code), id, kind, uid, email, me.uid, now, expiresAt);
  audit(me.uid, kind === 'reset' ? 'user.reset.create' : 'invite.create', { id, email, kind, uid, expiresAt });
  return { id, code, expiresAt };
};
/** The unused, unexpired invite for this code (and, when it is bound to an email, that email), else null. */
const findInvite = (code, email) => {
  const r = /^[A-Za-z0-9_-]{20,100}$/.test(String(code || '')) ? one('SELECT * FROM invites WHERE code_hash=? AND used_at IS NULL AND expires_at>?', sha(code), Date.now()) : null;
  return r && (!r.email || !email || r.email === email) ? r : null;
};
const inviteLink = (req, code) => `${originOf(req)}/?invite=${code}`;
const inviteStatus = (r) => (r.used_at ? 'used' : r.expires_at < Date.now() ? 'expired' : 'pending');
const dataStats = (uid) => {
  let rows = 0, bytes = one('SELECT COALESCE(SUM(size), 0) AS n FROM sync_files WHERE uid=?', uid).n;
  for (const name of Object.keys(COLLECTIONS)) { const r = one(`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(data)), 0) AS b FROM ${name} WHERE uid=?`, uid); rows += r.n; bytes += r.b; }
  return { rows, bytes };
};
function deleteUser(uid) {
  tx(() => { for (const c of Object.values(COLLECTIONS)) c.clear.run(uid); run('DELETE FROM users WHERE id=?', uid); }); // sessions, tokens, copies, Pluang, reset links follow by ON DELETE CASCADE
  for (const [k, c] of codes) if (c.uid === uid) codes.delete(k);
  for (const m of [snaps, plSess, plChat]) m.delete(uid);
}
/** Owner-only: users, invites, reset links. */
async function handleAdmin(req, res, p, m, me) {
  if (me.role !== 'owner') throw new HttpError(403, 'Only the owner can do this');
  if (limited(`adm:${me.uid}`, 120, 60e3)) throw new HttpError(429, 'Too many requests. Wait a minute.');
  const linkOut = (i) => ({ id: i.id, url: inviteLink(req, i.code), expiresAt: i.expiresAt });
  if (m === 'GET' && p === '/api/admin/users')
    return send(res, 200, all('SELECT id, email, role, created FROM users ORDER BY rowid').map((u) => ({ id: u.id, email: u.email, role: u.role, created_at: u.created, last_seen: one('SELECT MAX(last_used) AS t FROM sessions WHERE uid=?', u.id).t || null, passkeys: one('SELECT COUNT(*) AS n FROM passkeys WHERE uid=?', u.id).n, ...dataStats(u.id) })));
  if (m === 'GET' && p === '/api/admin/invites')
    return send(res, 200, all(`SELECT i.id, i.kind, i.email, i.created_at, i.expires_at, i.used_at, i.uid, t.email AS user_email, b.email AS used_by_email FROM invites i LEFT JOIN users t ON t.id=i.uid LEFT JOIN users b ON b.id=i.used_by ORDER BY i.created_at DESC LIMIT 200`)
      .map((r) => ({ id: r.id, kind: r.kind, email: r.email || r.user_email || null, created_at: r.created_at, expires_at: r.expires_at, used_at: r.used_at, used_by: r.used_by_email || null, status: inviteStatus(r) })));
  if (m === 'POST' && p === '/api/admin/invites') {
    requireStepUp(me);
    const b = await json(req); const email = b.email ? String(b.email).trim().toLowerCase() : null;
    if (email && !EMAIL.test(email)) throw new HttpError(400, 'Enter a valid email or leave it empty');
    if (email && one('SELECT 1 FROM users WHERE email=?', email)) throw new HttpError(409, 'This email already has an account');
    return send(res, 200, linkOut(mintInvite(me, { email, days: b.days })));
  }
  let mm;
  if (m === 'DELETE' && (mm = /^\/api\/admin\/invites\/([a-f0-9]{16})$/.exec(p))) {
    const r = one('SELECT id, used_at FROM invites WHERE id=?', mm[1]); if (!r) throw new HttpError(404, 'Not found');
    run('DELETE FROM invites WHERE id=?', r.id); if (!r.used_at) audit(me.uid, 'invite.revoke', { id: r.id });
    return send(res, 200, { ok: true });
  }
  if ((mm = /^\/api\/admin\/users\/([a-f0-9]{24})(\/reset)?$/.exec(p))) {
    const u = one('SELECT id, email, role FROM users WHERE id=?', mm[1]); if (!u) throw new HttpError(404, 'Not found');
    if (u.role === 'owner' || u.id === me.uid) throw new HttpError(403, 'The owner account cannot be changed here');
    if ((m === 'POST' && mm[2]) || (m === 'DELETE' && !mm[2])) requireStepUp(me);
    if (m === 'POST' && mm[2]) { const b = await json(req); return send(res, 200, linkOut(mintInvite(me, { kind: 'reset', uid: u.id, email: u.email, days: b.days ?? 2 }))); }
    if (m === 'DELETE' && !mm[2]) {
      const b = await json(req); if (String(b.confirm || '').trim().toLowerCase() !== u.email) throw new HttpError(400, 'Type the user’s email to confirm');
      deleteUser(u.id); audit(me.uid, 'user.delete', { id: u.id, email: u.email });
      return send(res, 200, { ok: true });
    }
  }
  throw new HttpError(404, 'Not found');
}

/* ------------------------------------------------------------------ market data (Yahoo Finance chart API, server-side: no CORS, cached) */
const MARKET_CACHE = new Map(); // key → {at, status, body}
const RANGES = new Set(['1d', '5d', '1mo', '3mo', '6mo', 'ytd', '1y', '5y']);
const INTERVALS = new Set(['2m', '5m', '15m', '30m', '60m', '1h', '1d', '1wk']);
/** Yahoo chart JSON for one symbol, cached: {status, body}. Shared by /api/market/chart (website) and the market_chart MCP tool (FinPlan in Claude). */
async function yahooChart(sym, range = '1mo', interval = '1d', ip = '') {
  if (!/^[A-Za-z0-9^=.\-]{1,20}$/.test(sym)) throw new HttpError(400, 'Bad symbol');
  if (!RANGES.has(range) || !INTERVALS.has(interval)) throw new HttpError(400, 'Bad range');
  const key = `${sym}|${range}|${interval}`; const hit = MARKET_CACHE.get(key);
  const ttl = range === '1d' ? 60e3 : range === '5d' ? 300e3 : 1800e3;
  if (hit && Date.now() - hit.at < ttl) return hit;
  if (limited(`mk:${ip}`, 240, 60e3)) throw new HttpError(429, 'Too many requests');
  let status = 502, body = JSON.stringify({ chart: { result: null, error: { description: 'Market data unavailable' } } });
  for (const base of (process.env.YAHOO_BASES || 'https://query1.finance.yahoo.com,https://query2.finance.yahoo.com').split(',')) {
    try {
      const r = await fetch(`${base}/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}&includePrePost=false`, { headers: { 'User-Agent': 'Mozilla/5.0 (FinPlan personal dashboard)', Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      const t = await r.text();
      if (r.ok || r.status === 404) { status = r.status; body = t; break; }
    } catch { /* try next host */ }
  }
  const out = { at: Date.now(), status, body };
  if (status === 200 || status === 404) { MARKET_CACHE.set(key, out); if (MARKET_CACHE.size > 2000) MARKET_CACHE.delete(MARKET_CACHE.keys().next().value); }
  return out;
}
async function marketChart(res, sym, q, ip) {
  const r = await yahooChart(sym, q.get('range') || '1mo', q.get('interval') || '1d', ip);
  res.writeHead(r.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(r.body);
}

function putFile(uid, id, b) {
  if (typeof b.body !== 'string' || !b.body) throw new HttpError(400, 'Empty file');
  if (id && !FILE_ID.test(id)) throw new HttpError(404, 'Not found');
  const prev = id && one('SELECT name FROM sync_files WHERE uid=? AND id=?', uid, id);
  if (id && !prev) throw new HttpError(404, 'Not found');
  const fid = id || crypto.randomBytes(12).toString('hex'), u = usage(uid);
  if (!id && u.files >= MAX_FILES) throw new HttpError(507, 'Too many copies stored');
  const size = Buffer.byteLength(b.body);
  if (size > MAX_BODY) throw new HttpError(413, 'Too large');
  if (one('SELECT COALESCE(SUM(size), 0) AS n FROM sync_files WHERE uid=? AND id<>?', uid, fid).n + size > MAX_BYTES) throw new HttpError(507, 'Storage full');
  const meta = cleanMeta(b), modified = new Date().toISOString();
  run('INSERT INTO sync_files VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, app_properties=excluded.app_properties, modified=excluded.modified, size=excluded.size, body=excluded.body',
    fid, uid, meta.name ?? prev?.name ?? null, JSON.stringify(meta.appProperties), modified, size, b.body);
  return { id: fid, name: meta.name ?? prev?.name, appProperties: meta.appProperties, modifiedTime: modified, size };
}
async function verifyLogin(email, key, ip) {
  if (limited(`auth:${ip}`)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
  email = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(email) || !KEY.test(String(key || ''))) throw new HttpError(400, 'Enter a valid email and password');
  const u = one('SELECT id, salt, hash, fails, lock_until FROM users WHERE email=?', email);
  if (u && u.lock_until > Date.now()) throw new HttpError(429, 'Too many wrong passwords. Wait 15 minutes.');
  const h = await scrypt(key, u ? u.salt : DUMMY_SALT);
  if (!u || !same(h, u.hash)) {
    if (u) { const f = (one('SELECT fails FROM users WHERE id=?', u.id).fails || 0) + 1; run('UPDATE users SET fails=?, lock_until=? WHERE id=?', f >= 8 ? 0 : f, f >= 8 ? Date.now() + 15 * 60e3 : 0, u.id); }
    throw new HttpError(401, 'Wrong email or password');
  }
  if (u.fails) run('UPDATE users SET fails=0 WHERE id=?', u.id);
  if (secOf(u.id).passkeyOnly) throw new HttpError(403, 'passkey_required'); // this account only signs in with a passkey (or a recovery code)
  return { uid: u.id, email };
}

/* ------------------------------------------------------------------ passkeys (WebAuthn) + per-user security rules */
// Face ID / Touch ID / Windows Hello / Android fingerprint sign-in. No libraries: a minimal CBOR reader and node:crypto.
// Only the public key is stored; the private key never leaves the user's device. User verification (biometric/PIN) is always required.
const SEC_DEFAULTS = { passkeyPrompt: true, stepUp: true, passkeyOnly: false, idleMinutes: 15, newDeviceAlert: true };
const IDLE_CHOICES = [15, 30, 60, 120];
const parseSec = (json) => { let j = {}; try { j = JSON.parse(json || '{}'); } catch { /* defaults */ } return { ...SEC_DEFAULTS, ...j }; };
const rawSec = (uid) => { try { return JSON.parse(one('SELECT security FROM users WHERE id=?', uid)?.security || '{}'); } catch { return {}; } };
const secOf = (uid) => parseSec(one('SELECT security FROM users WHERE id=?', uid)?.security);
const idleOf = (sec) => Math.min(IDLE_MIN, sec.idleMinutes); // the lower of the server's limit (SESSION_IDLE_MIN) and the user's choice
/** Sensitive actions need a confirmation (biometric or password) from the last `minutes`. `force` = even when the user switched the rule off. Client: 403 {error:'stepup'} → prompt → retry. */
function requireStepUp(me, minutes = 5, force = false) {
  if (!force && !me.sec.stepUp) return;
  if (Date.now() - (me.stepup_at || 0) > minutes * 60e3) throw new HttpError(403, 'stepup');
}

/** "iPhone · Safari": a coarse label (OS + browser) from the User-Agent; no version, no IP. */
function deviceLabel(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · ') || 'Unknown device';
}
function recordSignIn(uid, sid, method, req) {
  const device = deviceLabel(req?.headers?.['user-agent']);
  const had = one('SELECT COUNT(*) AS n, SUM(device=?) AS same FROM sign_ins WHERE uid=?', device, uid);
  run('INSERT INTO sign_ins (uid, at, device, method, is_new, sid) VALUES (?,?,?,?,?,?)', uid, Date.now(), device, method, had.n > 0 && !had.same ? 1 : 0, sid); // the first-ever sign-in is not "new"
  run('DELETE FROM sign_ins WHERE uid=? AND id NOT IN (SELECT id FROM sign_ins WHERE uid=? ORDER BY id DESC LIMIT 200)', uid, uid);
}

/* ---- CBOR (RFC 8949): what attestationObject and COSE keys use. Maps come back as Map, byte strings as Buffer. */
function cborDecode(buf, o = 0, depth = 0) {
  if (depth > 16) throw new Error('cbor: too deep');
  const need = (n) => { if (!(n >= 0) || o + n > buf.length) throw new Error('cbor: truncated'); };
  need(1);
  const ib = buf[o++], mt = ib >> 5, ai = ib & 31;
  let n = ai;
  if (ai >= 24 && ai <= 27) { const w = 1 << (ai - 24); need(w); n = w === 1 ? buf[o] : w === 2 ? buf.readUInt16BE(o) : w === 4 ? buf.readUInt32BE(o) : Number(buf.readBigUInt64BE(o)); if (mt !== 7) o += w; }
  else if (ai > 27) throw new Error('cbor: indefinite lengths are not supported');
  const sub = (len) => { need(len); const b = buf.subarray(o, o + len); o += len; return b; };
  const item = () => { const r = cborDecode(buf, o, depth + 1); o = r.end; return r.value; };
  let value;
  switch (mt) {
    case 0: value = n; break;
    case 1: value = -1 - n; break;
    case 2: value = Buffer.from(sub(n)); break;
    case 3: value = sub(n).toString('utf8'); break;
    case 4: { if (n > 4096) throw new Error('cbor: array too long'); value = []; for (let i = 0; i < n; i++) value.push(item()); break; }
    case 5: { if (n > 4096) throw new Error('cbor: map too long'); value = new Map(); for (let i = 0; i < n; i++) { const k = item(); value.set(k, item()); } break; }
    case 7:
      if (ai === 20 || ai === 21) value = ai === 21; else if (ai === 22) value = null; else if (ai === 23) value = undefined;
      else if (ai === 26) { value = buf.readFloatBE(o); o += 4; } else if (ai === 27) { value = buf.readDoubleBE(o); o += 8; } else throw new Error('cbor: unsupported simple value');
      break;
    default: throw new Error('cbor: unsupported type');
  }
  return { value, end: o };
}
/** authenticatorData: rpIdHash(32) flags(1) signCount(4) [aaguid(16) credIdLen(2) credId COSE-key] [extensions]. */
function parseAuthData(b) {
  if (!Buffer.isBuffer(b) || b.length < 37) throw new Error('authData too short');
  const flags = b[32], r = { rpIdHash: b.subarray(0, 32), up: !!(flags & 1), uv: !!(flags & 4), be: !!(flags & 8), bs: !!(flags & 16), at: !!(flags & 64), counter: b.readUInt32BE(33), cred: null };
  if (r.at) {
    if (b.length < 55) throw new Error('authData truncated');
    const len = b.readUInt16BE(53); if (b.length < 55 + len) throw new Error('authData truncated');
    const key = cborDecode(b, 55 + len);
    if (!(key.value instanceof Map)) throw new Error('credential key is not a COSE map');
    r.cred = { id: b.subarray(55, 55 + len), cose: key.value };
  }
  return r;
}
/** COSE public key → {alg, pem (SPKI)}: ES256 (-7, P-256), EdDSA (-8, Ed25519), RS256 (-257, ≥2048 bits). Anything else is refused. */
function coseKey(m) {
  const kty = m.get(1), alg = m.get(3), crv = m.get(-1);
  const g = (k) => { const v = m.get(k); if (!Buffer.isBuffer(v) || !v.length) throw new Error('bad COSE key'); return v.toString('base64url'); };
  const jwk = kty === 2 && alg === -7 && crv === 1 ? { kty: 'EC', crv: 'P-256', x: g(-2), y: g(-3) }
    : kty === 1 && alg === -8 && crv === 6 ? { kty: 'OKP', crv: 'Ed25519', x: g(-2) }
    : kty === 3 && alg === -257 ? { kty: 'RSA', n: g(-1), e: g(-2) } : null;
  if (!jwk) throw new Error('unsupported key type');
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  if (kty === 3 && key.asymmetricKeyDetails.modulusLength < 2048) throw new Error('RSA key too small');
  return { alg, pem: key.export({ type: 'spki', format: 'pem' }) };
}
const sigOk = (pem, alg, data, sig) => {
  const key = crypto.createPublicKey(pem);
  return alg === -7 ? crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, sig) : alg === -257 ? crypto.verify('sha256', data, key, sig) : crypto.verify(null, data, key, sig);
};

/* ---- challenges: server-issued, single use, short-lived, bound to a user + session (register, step-up) or to nobody (sign-in) */
const CHAL_TTL = Number(process.env.PASSKEY_CHALLENGE_MS) || 5 * 60e3;
const chals = new Map(); // challenge → {kind, uid?, sid?, exp}
function newChallenge(kind, bind = {}) {
  if (chals.size > 20000) throw new HttpError(429, 'Busy. Try again in a few minutes.');
  const c = b64url(crypto.randomBytes(32)); chals.set(c, { kind, ...bind, exp: Date.now() + CHAL_TTL }); return c;
}
const takeChallenge = (c, kind, bind = {}) => { const v = chals.get(c); chals.delete(c); return !!v && v.exp > Date.now() && v.kind === kind && Object.entries(bind).every(([k, x]) => v[k] === x); };

const PK_ORIGINS = (process.env.PASSKEY_ORIGINS || '').split(/[,;\s]+/).map((x) => x.replace(/\/$/, '')).filter(Boolean);
const rpIdOf = (origin) => process.env.PASSKEY_RP_ID || new URL(origin).hostname;
const originOk = (req, origin) => origin === originOf(req) || PK_ORIGINS.includes(origin);
const b64 = (s) => { if (typeof s !== 'string' || s.length > 20000) throw new Error('bad base64url'); return Buffer.from(s, 'base64url'); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

/** The checks every WebAuthn ceremony shares: clientDataJSON (type, challenge, origin) and authenticatorData (rpIdHash, UP, UV). `o.auth(response)` picks the authenticatorData bytes. */
function ceremony(req, c, o) {
  const no = (why) => { audit(o.bind?.uid ?? null, 'passkey.reject', { type: o.type, why }); throw new HttpError(o.status, o.msg); };
  try {
    const resp = c.response, raw = b64(resp.clientDataJSON), cd = JSON.parse(raw.toString('utf8')), authBuf = o.auth(resp), ad = parseAuthData(authBuf);
    if (cd.type !== o.type) no('type');
    if (typeof cd.challenge !== 'string' || !takeChallenge(cd.challenge, o.kind, o.bind)) no('challenge');
    if (cd.crossOrigin === true || typeof cd.origin !== 'string' || !originOk(req, cd.origin)) no('origin');
    if (!ad.rpIdHash.equals(sha256(rpIdOf(cd.origin)))) no('rpId');
    if (!ad.up) no('user presence');
    if (!ad.uv) no('user verification'); // biometric / PIN is mandatory
    return { raw, authBuf, ad };
  } catch (e) { if (e instanceof HttpError) throw e; return no('malformed'); }
}
const CRED_ID = /^[A-Za-z0-9_-]{1,512}$/;
const TRANSPORTS = ['internal', 'usb', 'nfc', 'ble', 'hybrid', 'smart-card'];
const rpOf = (req) => rpIdOf(originOf(req));

/** Registration: the new credential (attestation 'none' or anything: the statement is not needed) → a stored passkey. */
function registerPasskey(req, me, b) {
  const c = b.credential, bad = (m = 'Passkey was not accepted') => new HttpError(400, m);
  if (!isObj(c) || !isObj(c.response)) throw bad();
  const { ad } = ceremony(req, c, { type: 'webauthn.create', kind: 'reg', bind: { uid: me.uid, sid: me.sid }, status: 400, msg: 'Passkey was not accepted', auth: (r) => cborDecode(b64(r.attestationObject)).value.get('authData') });
  let key; try { key = coseKey(ad.cred.cose); } catch { throw bad('This device’s passkey type is not supported'); }
  const id = b64url(ad.cred.id);
  if (c.id !== id || !CRED_ID.test(id)) throw bad();
  if (one('SELECT COUNT(*) AS n FROM passkeys WHERE uid=?', me.uid).n >= 10) throw bad('You can have up to 10 passkeys. Remove one first.');
  const name = String(b.name || '').trim().slice(0, 60) || deviceLabel(req.headers['user-agent']);
  const transports = (Array.isArray(c.response.transports) ? c.response.transports : []).filter((t) => TRANSPORTS.includes(t)).join(',');
  try { run('INSERT INTO passkeys (id, uid, public_key, alg, sign_count, transports, name, created_at, backed_up) VALUES (?,?,?,?,?,?,?,?,?)', id, me.uid, key.pem, key.alg, ad.counter, transports, name, Date.now(), ad.bs ? 1 : 0); }
  catch { throw new HttpError(409, 'This passkey is already registered'); }
  audit(me.uid, 'passkey.register', { id, name, alg: key.alg, synced: ad.bs });
  return passkeyOut(one('SELECT * FROM passkeys WHERE id=?', id));
}
/** A sign-in / step-up assertion → the passkey row. Signature, counter and (when given) the owner are all checked; the challenge is spent either way. */
function verifyAssertion(req, c, kind, bind, uid) {
  if (!isObj(c) || !isObj(c.response)) throw new HttpError(400, 'Bad request');
  const fail = (why, pk) => { audit(pk?.uid ?? null, 'passkey.reject', { why }); throw new HttpError(401, 'Passkey sign-in failed'); };
  const pk = CRED_ID.test(String(c.id)) ? one('SELECT * FROM passkeys WHERE id=?', c.id) : null;
  const bucket = `pkc:${String(c.id).slice(0, 80)}`, b = buckets.get(bucket); // per credential: only FAILED attempts count
  if (b && b.reset > Date.now() && b.n >= 20) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
  try {
    const { ad, raw, authBuf } = ceremony(req, c, { type: 'webauthn.get', kind, bind, status: 401, msg: 'Passkey sign-in failed', auth: (r) => b64(r.authenticatorData) });
    if (!pk || (uid && pk.uid !== uid)) fail('unknown credential', pk);
    const handle = c.response.userHandle;
    if (handle && handle !== one('SELECT webauthn_handle FROM users WHERE id=?', pk.uid)?.webauthn_handle) fail('user handle', pk);
    let ok = false; try { ok = sigOk(pk.public_key, pk.alg, Buffer.concat([authBuf, sha256(raw)]), b64(c.response.signature)); } catch { /* bad signature bytes */ }
    if (!ok) fail('signature', pk);
    if (pk.sign_count > 0 && ad.counter > 0 && ad.counter <= pk.sign_count) { audit(pk.uid, 'passkey.clone_suspected', { id: pk.id, was: pk.sign_count, got: ad.counter }); fail('counter', pk); }
    run('UPDATE passkeys SET sign_count=?, last_used=?, backed_up=? WHERE id=?', Math.max(pk.sign_count, ad.counter), Date.now(), ad.bs ? 1 : 0, pk.id);
    return pk;
  } catch (e) { if (e.status === 401) limited(bucket, 20); throw e; }
}
const passkeyOut = (r) => ({ id: r.id, name: r.name, created_at: r.created_at, last_used: r.last_used, backed_up: !!r.backed_up, transports: r.transports ? r.transports.split(',') : [] });
const myPasskeys = (uid) => all('SELECT * FROM passkeys WHERE uid=? ORDER BY created_at', uid);

const FAKE_KEY = crypto.randomBytes(32); // an unknown email gets a stable fake credential id, so "does this email have a passkey" is not revealed
const requestOptions = (rows, challenge, rpId) => ({ challenge, rpId, userVerification: 'required', timeout: 60000, allowCredentials: rows.map((r) => ({ type: 'public-key', id: r.id })) });

/* ---- recovery codes: 10 one-time codes, only their hashes are stored */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const codeHash = (c) => sha(String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
const recoveryLeft = (uid) => one('SELECT COUNT(*) AS n FROM recovery_codes WHERE uid=? AND used_at IS NULL', uid).n;
function newRecoveryCodes(uid) {
  const codes = Array.from({ length: 10 }, () => Array.from(crypto.randomBytes(16), (x) => CODE_CHARS[x % 32]).join('').replace(/(.{4})(?=.)/g, '$1-'));
  tx(() => { run('DELETE FROM recovery_codes WHERE uid=?', uid); for (const c of codes) run('INSERT INTO recovery_codes (uid, code_hash) VALUES (?,?)', uid, codeHash(c)); });
  audit(uid, 'recovery.generate', {});
  return codes;
}

/** Public endpoints: passkey sign-in and recovery-code sign-in. Returns null when the path is not one of them. */
async function handlePublicAuth(req, res, p, m, ip) {
  if (m !== 'POST') return null;
  if (p === '/api/passkey/login/options') {
    if (limited(`pk:${ip}`, 60)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
    const email = String((await json(req))?.email || '').trim().toLowerCase(), known = EMAIL.test(email);
    const u = known ? one('SELECT id FROM users WHERE email=?', email) : null;
    let rows = u ? myPasskeys(u.id) : [];
    if (known && !rows.length) rows = [{ id: b64url(crypto.createHmac('sha256', FAKE_KEY).update(email).digest()) }];
    return send(res, 200, requestOptions(rows, newChallenge('login'), rpOf(req)));
  }
  if (p === '/api/passkey/login/verify') {
    if (limited(`pk:${ip}`, 60)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
    const pk = verifyAssertion(req, (await json(req)).credential, 'login', {}, null);
    const u = one('SELECT email, role FROM users WHERE id=?', pk.uid);
    audit(pk.uid, 'passkey.login', { id: pk.id });
    return send(res, 200, { token: newSession(pk.uid, req, 'passkey'), email: u.email, role: u.role });
  }
  if (p === '/api/recovery/login') {
    const b = await json(req), email = String(b.email || '').trim().toLowerCase();
    if (limited(`rec:${ip}`, 10) || limited(`rece:${email}`, 10)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
    const u = EMAIL.test(email) && one('SELECT id, role FROM users WHERE email=?', email);
    if (!u || run('UPDATE recovery_codes SET used_at=? WHERE uid=? AND code_hash=? AND used_at IS NULL', Date.now(), u.id, codeHash(b.code)).changes !== 1) throw new HttpError(401, 'Wrong email or recovery code');
    audit(u.id, 'recovery.login', { left: recoveryLeft(u.id) });
    return send(res, 200, { token: newSession(u.id, req, 'recovery'), email, role: u.role, reenroll: true, recoveryLeft: recoveryLeft(u.id) });
  }
  return null;
}

/** Signed-in endpoints: own passkeys, step-up, security rules, recovery codes. */
async function handleSecurity(req, res, p, m, me, ip) {
  if (limited(`sec:${me.uid}`, 120, 60e3)) throw new HttpError(429, 'Too many requests. Wait a minute.');
  const confirmed = () => { run('UPDATE sessions SET stepup_at=? WHERE token_hash=?', Date.now(), me.sid); audit(me.uid, 'stepup', {}); return send(res, 200, { ok: true }); };
  let mm;
  if (m === 'GET' && p === '/api/passkey') return send(res, 200, myPasskeys(me.uid).map(passkeyOut));
  if (m === 'POST' && p === '/api/passkey/register/options') {
    requireStepUp(me, 10, true);
    const u = one('SELECT email, name, webauthn_handle FROM users WHERE id=?', me.uid);
    const handle = u.webauthn_handle || (() => { const h = b64url(crypto.randomBytes(32)); run('UPDATE users SET webauthn_handle=? WHERE id=?', h, me.uid); return h; })();
    return send(res, 200, { rp: { id: rpOf(req), name: 'FinPlan' }, user: { id: handle, name: u.email, displayName: u.name || u.email }, challenge: newChallenge('reg', { uid: me.uid, sid: me.sid }),
      pubKeyCredParams: [-7, -8, -257].map((alg) => ({ type: 'public-key', alg })), authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      excludeCredentials: myPasskeys(me.uid).map((r) => ({ type: 'public-key', id: r.id, ...(r.transports ? { transports: r.transports.split(',') } : {}) })), attestation: 'none', timeout: 60000 });
  }
  if (m === 'POST' && p === '/api/passkey/register/verify') { requireStepUp(me, 10, true); return send(res, 200, registerPasskey(req, me, await json(req))); }
  if ((mm = /^\/api\/passkey\/([A-Za-z0-9_-]{1,512})$/.exec(p)) && (m === 'PATCH' || m === 'DELETE')) {
    const pk = one('SELECT id, uid FROM passkeys WHERE id=? AND uid=?', mm[1], me.uid); if (!pk) throw new HttpError(404, 'Not found');
    if (m === 'PATCH') {
      const name = String((await json(req)).name || '').trim().slice(0, 60); if (!name) throw new HttpError(400, 'Give it a name');
      run('UPDATE passkeys SET name=? WHERE id=?', name, pk.id); return send(res, 200, { ok: true });
    }
    requireStepUp(me, 5, true);
    if (me.sec.passkeyOnly && myPasskeys(me.uid).length <= 1) throw new HttpError(409, 'This is your last passkey and passkey-only sign-in is on. Turn it off first.');
    run('DELETE FROM passkeys WHERE id=?', pk.id); audit(me.uid, 'passkey.delete', { id: pk.id });
    return send(res, 200, { ok: true });
  }
  if (m === 'POST' && p === '/api/stepup/passkey/options') return send(res, 200, requestOptions(myPasskeys(me.uid), newChallenge('stepup', { uid: me.uid, sid: me.sid }), rpOf(req)));
  if (m === 'POST' && p === '/api/stepup/passkey/verify') {
    if (limited(`pk:${ip}`, 60)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
    verifyAssertion(req, (await json(req)).credential, 'stepup', { uid: me.uid, sid: me.sid }, me.uid); return confirmed();
  }
  if (m === 'POST' && p === '/api/stepup/password') { await verifyLogin(me.email, (await json(req)).key, ip); return confirmed(); }
  if (m === 'GET' && p === '/api/security') {
    return send(res, 200, { rules: me.sec, defaults: SEC_DEFAULTS, idleChoices: IDLE_CHOICES, idleMax: IDLE_MIN, idleEffective: idleOf(me.sec), passkeys: myPasskeys(me.uid).length, recoveryLeft: recoveryLeft(me.uid),
      recent: all('SELECT at, device, method, is_new, sid FROM sign_ins WHERE uid=? ORDER BY id DESC LIMIT 10', me.uid).map((r) => ({ at: r.at, device: r.device, method: r.method, isNew: !!r.is_new, current: r.sid === me.sid })),
      alerts: me.sec.newDeviceAlert ? all('SELECT at, device, method FROM sign_ins WHERE uid=? AND is_new=1 AND ack=0 AND sid<>? ORDER BY id DESC LIMIT 5', me.uid, me.sid) : [] });
  }
  if (m === 'POST' && p === '/api/security/ack') { run('UPDATE sign_ins SET ack=1 WHERE uid=?', me.uid); return send(res, 200, { ok: true }); }
  if (m === 'PUT' && p === '/api/security') {
    requireStepUp(me, 5, true);
    const b = await json(req), next = { ...me.sec }, stored = rawSec(me.uid); // `stored` keeps only what the user set, so a default that later changes still applies to those who never chose
    for (const k of Object.keys(SEC_DEFAULTS)) if (k in b) {
      if (k === 'idleMinutes' ? !IDLE_CHOICES.includes(b[k]) : typeof b[k] !== 'boolean') throw new HttpError(400, `Bad value for ${k}`);
      next[k] = stored[k] = b[k];
    }
    if (next.passkeyOnly && !me.sec.passkeyOnly) { // never lock the account owner out
      const n = myPasskeys(me.uid).length;
      if (n < 1 || (n < 2 && !recoveryLeft(me.uid))) throw new HttpError(409, 'Add a second passkey or generate recovery codes first');
    }
    run('UPDATE users SET security=? WHERE id=?', JSON.stringify(stored), me.uid); audit(me.uid, 'security.update', next);
    return send(res, 200, { rules: next, idleEffective: idleOf(next) });
  }
  if (m === 'POST' && p === '/api/recovery/generate') { requireStepUp(me, 5, true); return send(res, 200, { codes: newRecoveryCodes(me.uid) }); }
  throw new HttpError(404, 'Not found');
}

/* ------------------------------------------------------------------ OAuth 2.1 + MCP (FinPlan Cloud as a Claude connector) */
// Claude (claude.ai → Settings → Connectors → Add custom connector → https://<site>/mcp) registers itself (RFC 7591),
// sends you to /oauth/authorize (sign in with your FinPlan Cloud email + password, PKCE S256), and then calls the
// MCP tools below with a 1-hour access token (refresh token 30 days, rotated). The tools read/write the user's FinPlan
// data (data_get/data_put/data_rev) and the legacy encrypted copies.
const clientOf = (id) => { const r = one('SELECT name, redirect_uris FROM oauth_clients WHERE id=?', String(id || '')); return r && { name: r.name, redirect_uris: JSON.parse(r.redirect_uris) }; };
const ACCESS_TTL = 3600e3, REFRESH_TTL = 30 * 864e5;
const PUBLIC_URL = (process.env.PUBLIC_URL || (process.env.SITE_ADDRESS ? `https://${process.env.SITE_ADDRESS}` : '')).replace(/\/$/, '');
const originOf = (req) => PUBLIC_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains', 'X-Robots-Tag': 'noindex, nofollow',
};
function issueTokens(uid, client, scope) {
  const access = crypto.randomBytes(32).toString('base64url'), refresh = crypto.randomBytes(32).toString('base64url');
  run('INSERT INTO oauth_tokens VALUES (?,?,?,?,?)', sha(access), uid, 'access', Date.now() + ACCESS_TTL, client);
  run('INSERT INTO oauth_tokens VALUES (?,?,?,?,?)', sha(refresh), uid, 'refresh', Date.now() + REFRESH_TTL, client);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: scope || 'finplan' };
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function authorizePage(q, client, error) {
  const hidden = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'].map((k) => `<input type="hidden" name="${k}" value="${esc(q.get(k))}">`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect FinPlan Cloud</title>
<style>body{font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f6f8;color:#14212b;margin:0;display:grid;place-items:center;min-height:100vh}
.card{background:#fff;border-radius:16px;box-shadow:0 4px 24px #0001;padding:28px;width:min(400px,92vw)}h1{font-size:20px;margin:0 0 4px}.m{color:#5b6b78;font-size:13px}
label{display:block;font-size:13px;color:#4a5865;margin-top:12px}input[type=email],input[type=password]{box-sizing:border-box;width:100%;padding:10px 12px;border:1px solid #d5dde3;border-radius:10px;font:inherit;margin-top:4px}
button{width:100%;margin-top:18px;padding:11px;border:0;border-radius:10px;background:#0f766e;color:#fff;font:600 15px system-ui;cursor:pointer}button:disabled{opacity:.6}
.err{color:#b42318;font-size:13px;min-height:18px;margin-top:10px}ul{padding-left:18px;font-size:13px;color:#4a5865}</style></head>
<body><main class="card"><h1>Connect FinPlan Cloud</h1><div class="m"><b>${esc(client.name || 'Claude')}</b> wants to access your FinPlan data.</div>
<ul><li>It can read and save your FinPlan data stored on this server (accounts, transactions, holdings, goals, budgets).</li><li>It never sees your password.</li></ul>
<form id="f" autocomplete="on">${hidden}<label>FinPlan Cloud email<input type="email" name="email" autocomplete="username" required></label>
<label>Password<input type="password" name="password" autocomplete="current-password" required></label>
<button id="b" type="submit">Sign in &amp; allow</button><div class="err" id="e">${esc(error || '')}</div></form>
<div class="m">FinPlan Cloud sign-in. Your password never leaves this page in readable form.</div></main><script src="/oauth/authorize.js"></script></body></html>`;
}
const AUTHORIZE_JS = `(function(){var f=document.getElementById('f'),b=document.getElementById('b'),e=document.getElementById('e');
function hex(buf){return Array.from(new Uint8Array(buf),function(x){return x.toString(16).padStart(2,'0')}).join('')}
f.addEventListener('submit',async function(ev){ev.preventDefault();b.disabled=true;e.textContent='';var d=new FormData(f);var email=String(d.get('email')||'').trim().toLowerCase();
try{var base=await crypto.subtle.importKey('raw',new TextEncoder().encode(String(d.get('password')||'').normalize('NFKC')),'PBKDF2',false,['deriveBits']);
var key=hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new TextEncoder().encode('finplan-cloud-login:'+email),iterations:310000},base,256));
var body={email:email,key:key};['client_id','redirect_uri','state','code_challenge','code_challenge_method','scope','resource'].forEach(function(k){body[k]=d.get(k)||''});
var r=await fetch('/oauth/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});var j=await r.json();
if(!r.ok)throw new Error(j.error||'Sign-in failed');location.replace(j.redirect);}catch(x){e.textContent=x.message||'Sign-in failed';b.disabled=false}});})();`;

async function readForm(req) {
  const ct = req.headers['content-type'] || '';
  const raw = await readBody(req, 64 * 1024);
  if (ct.startsWith('application/json')) { try { return new Map(Object.entries(JSON.parse(raw))); } catch { throw new HttpError(400, 'Bad JSON'); } }
  return new Map(new URLSearchParams(raw));
}
function oauthError(res, status, error, desc) { send(res, status, { error, error_description: desc }); }

async function handleOAuth(req, res, p, m, ip) {
  const base = originOf(req);
  if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp')
    return send(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ['finplan'], bearer_methods_supported: ['header'] });
  if (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration')
    return send(res, 200, { issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`, revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['finplan'] });
  if (p === '/oauth/authorize.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); return res.end(AUTHORIZE_JS); }
  if (p === '/oauth/register' && m === 'POST') {
    if (limited(`reg:${ip}`, 20, 60 * 60e3)) return oauthError(res, 429, 'slow_down', 'Too many registrations');
    if (one('SELECT COUNT(*) AS n FROM oauth_clients').n > 500) return oauthError(res, 400, 'invalid_client_metadata', 'Too many clients');
    const b = Object.fromEntries(await readForm(req));
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
    if (!uris.length || uris.length > 10 || uris.some((u) => { try { const x = new URL(u); return !(x.protocol === 'https:' || (x.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(x.hostname))) || x.hash; } catch { return true; } }))
      return oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris must be https (or http://localhost)');
    const id = 'fpc_' + crypto.randomBytes(16).toString('hex');
    const cname = String(b.client_name || 'MCP client').slice(0, 80);
    run('INSERT INTO oauth_clients VALUES (?,?,?,?)', id, cname, JSON.stringify(uris), Date.now());
    console.log(`oauth client registered ${id} (${cname})`);
    return send(res, 201, { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: cname, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' });
  }
  if (p === '/oauth/authorize' && m === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams; const client = clientOf(q.get('client_id'));
    const page = (code, html) => { res.writeHead(code, { ...PAGE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); };
    if (!client || !client.redirect_uris.includes(q.get('redirect_uri') || '')) return page(400, '<!doctype html><title>FinPlan Cloud</title><p>This sign-in link is not valid (unknown app or redirect). Remove and add the FinPlan Cloud connector again.</p>');
    if (q.get('response_type') !== 'code' || !q.get('code_challenge') || (q.get('code_challenge_method') || 'S256') !== 'S256') {
      const u = new URL(q.get('redirect_uri')); u.searchParams.set('error', 'invalid_request'); u.searchParams.set('error_description', 'PKCE S256 and response_type=code are required'); if (q.get('state')) u.searchParams.set('state', q.get('state'));
      res.writeHead(302, { Location: u.toString(), 'Cache-Control': 'no-store' }); return res.end();
    }
    return page(200, authorizePage(q, client));
  }
  if (p === '/oauth/approve' && m === 'POST') {
    const b = await json(req);
    const client = clientOf(b.client_id);
    if (!client || !client.redirect_uris.includes(b.redirect_uri)) throw new HttpError(400, 'Unknown app. Add the connector again.');
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(String(b.code_challenge || ''))) throw new HttpError(400, 'Bad PKCE challenge');
    const who = await verifyLogin(b.email, b.key, ip);
    const code = crypto.randomBytes(32).toString('base64url');
    codes.set(sha(code), { uid: who.uid, client: b.client_id, redirect: b.redirect_uri, challenge: b.code_challenge, exp: Date.now() + 120e3, scope: 'finplan' });
    const u = new URL(b.redirect_uri); u.searchParams.set('code', code); if (b.state) u.searchParams.set('state', b.state);
    console.log(`oauth approved for ${who.uid} → ${client.name}`);
    return send(res, 200, { redirect: u.toString() });
  }
  if (p === '/oauth/token' && m === 'POST') {
    const f = await readForm(req); const g = f.get('grant_type');
    if (g === 'authorization_code') {
      const c = codes.get(sha(String(f.get('code') || ''))); codes.delete(sha(String(f.get('code') || '')));
      if (!c || c.exp < Date.now() || c.client !== f.get('client_id') || c.redirect !== f.get('redirect_uri')) return oauthError(res, 400, 'invalid_grant', 'Code expired or not valid');
      if (b64url(crypto.createHash('sha256').update(String(f.get('code_verifier') || '')).digest()) !== c.challenge) return oauthError(res, 400, 'invalid_grant', 'PKCE check failed');
      return send(res, 200, issueTokens(c.uid, c.client, c.scope));
    }
    if (g === 'refresh_token') {
      const k = sha(String(f.get('refresh_token') || '')); const t = one('SELECT uid, kind, exp, client FROM oauth_tokens WHERE token_hash=?', k);
      if (!t || t.kind !== 'refresh' || t.exp < Date.now() || (f.get('client_id') && t.client !== f.get('client_id'))) return oauthError(res, 400, 'invalid_grant', 'Sign in again');
      run('DELETE FROM oauth_tokens WHERE token_hash=?', k);
      return send(res, 200, issueTokens(t.uid, t.client));
    }
    return oauthError(res, 400, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
  }
  if (p === '/oauth/revoke' && m === 'POST') { const f = await readForm(req); run('DELETE FROM oauth_tokens WHERE token_hash=?', sha(String(f.get('token') || ''))); return send(res, 200, {}); }
  return null;
}

const RO = { readOnlyHint: true };
const MCP_TOOLS = [
  { name: 'whoami', title: 'Which FinPlan Cloud account', description: 'The FinPlan Cloud account (email) this connector is signed in to, how many legacy encrypted copies it holds, and the FinPlan data revision.', inputSchema: { type: 'object', properties: {} }, annotations: RO },
  { name: 'data_rev', title: 'FinPlan data revision', description: 'Returns {rev}: the revision number of the FinPlan data on the server (cheap change check).', inputSchema: { type: 'object', properties: {} }, annotations: RO },
  { name: 'data_get', title: 'Read the FinPlan data (in parts)', description: 'Returns part of JSON.stringify({rev, data}) where data is the whole FinPlan AppData (or null if none yet): {rev, size, offset, data}. Call with offset 0, then offset+data.length until offset reaches size. Max 150000 characters per call.', inputSchema: { type: 'object', properties: { offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: 150000 } } }, annotations: RO },
  { name: 'data_put', title: 'Save FinPlan data (in parts)', description: 'Uploads a JSON string in parts of at most 200000 characters: {baseRev?, settings? | settingsPatch? (shallow merge, null removes), upsert?: {collection: rows[]}, patch?: {collection: [{id, field: value|null}]} (merge fields into existing rows), delete?: {collection: ids[]}, replace?: boolean} (same as PUT /api/data). First call: no upload_id (one is returned). Last call: done=true; returns {rev}.', inputSchema: { type: 'object', properties: { upload_id: { type: 'string' }, data: { type: 'string', maxLength: PART }, done: { type: 'boolean' } }, required: ['data'] }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'list_sync_copies', title: 'List encrypted FinPlan copies', description: 'Lists the legacy end-to-end encrypted FinPlan sync copies (one per FinPlan user): id, name, modifiedTime, size, appProperties {rev, device, user, accountName}. The contents are ciphertext only.', inputSchema: { type: 'object', properties: {} }, annotations: RO },
  { name: 'read_sync_copy', title: 'Read an encrypted copy (in parts)', description: 'Returns part of an encrypted copy: {size, offset, data}. Call with offset 0, then offset+data.length until offset reaches size. Max 200000 characters per call.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: PART } }, required: ['id'] }, annotations: RO },
  { name: 'write_sync_copy', title: 'Save an encrypted copy (in parts)', description: 'Uploads an encrypted copy in parts of at most 200000 characters. First call: no upload_id (one is returned). Last call: done=true with appProperties, optional name, and id to overwrite an existing copy (omit id to create one). Returns the saved copy\'s metadata.', inputSchema: { type: 'object', properties: { upload_id: { type: 'string' }, data: { type: 'string', maxLength: PART }, done: { type: 'boolean' }, id: { type: 'string' }, name: { type: 'string' }, appProperties: { type: 'object', additionalProperties: { type: 'string' } } }, required: ['data'] }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'market_chart', title: 'Market chart data', description: 'Price history for one market symbol (Yahoo Finance symbols, e.g. ^JKSE, ^N225, ^GDAXI, EIDO, GC=F): returns Yahoo chart JSON {chart:{result:[{meta, timestamp, indicators}]}}. range: 1d 5d 1mo 3mo 6mo ytd 1y 5y; interval: 5m 30m 1d 1wk.', inputSchema: { type: 'object', properties: { symbol: { type: 'string' }, range: { type: 'string' }, interval: { type: 'string' } }, required: ['symbol'] }, annotations: RO },
  { name: 'delete_sync_copy', title: 'Delete an encrypted copy', description: 'Deletes one encrypted copy by id.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { readOnlyHint: false, destructiveHint: true } },
];
/** Parts protocol, download side: a slice of `text` as {size, offset, data}. */
function partsOut(text, a, max) {
  const off = Math.max(0, Number(a.offset) || 0), len = Math.min(max, Math.max(1, Number(a.length) || max));
  return { size: text.length, offset: off, data: text.slice(off, off + len) };
}
/** Parts protocol, upload side: collects `data` parts; returns {upload_id, received} until `done`, then {upload_id, text}. */
function partsIn(uid, a) {
  if (typeof a.data !== 'string' || a.data.length > PART) throw new HttpError(400, `data must be a string of at most ${PART} characters`);
  let up = a.upload_id ? uploads.get(String(a.upload_id)) : null;
  if (a.upload_id && (!up || up.uid !== uid)) throw new HttpError(400, 'Upload expired. Start again.');
  const id = a.upload_id || crypto.randomBytes(12).toString('hex');
  if (!up) { if ([...uploads.values()].filter((u) => u.uid === uid).length > 5) throw new HttpError(429, 'Too many uploads in progress'); up = { uid, parts: [], size: 0 }; uploads.set(id, up); }
  up.parts.push(a.data); up.size += a.data.length; up.exp = Date.now() + 10 * 60e3;
  if (up.size > MAX_BODY) { uploads.delete(id); throw new HttpError(413, 'Too large'); }
  if (!a.done) return { upload_id: id, received: up.size };
  uploads.delete(id);
  return { upload_id: id, text: up.parts.join('') };
}
const noCopy = () => new HttpError(404, 'No such copy');
async function mcpTool(uid, email, name, a = {}) {
  if (name === 'whoami') return { email, copies: usage(uid).files, bytes: usage(uid).bytes, rev: revOf(uid) };
  if (name === 'data_rev') return { rev: revOf(uid) };
  if (name === 'data_get') {
    let s = snaps.get(uid);
    if (!s || s.exp < Date.now() || !Number(a.offset)) { const d = readData(uid); s = { rev: d.rev, text: JSON.stringify(d), exp: Date.now() + 60e3 }; snaps.set(uid, s); }
    return { rev: s.rev, ...partsOut(s.text, a, 150000) };
  }
  if (name === 'data_put') {
    const u = partsIn(uid, a); if (u.text === undefined) return u;
    let body; try { body = JSON.parse(u.text); } catch { throw new HttpError(400, 'Bad JSON'); }
    return applyData(uid, body, body?.wipe === true);
  }
  if (name === 'list_sync_copies') return { files: listFiles(uid) };
  if (name === 'read_sync_copy') {
    const f = FILE_ID.test(String(a.id || '')) && one('SELECT id, body, modified FROM sync_files WHERE uid=? AND id=?', uid, a.id); if (!f) throw noCopy();
    const { size, ...part } = partsOut(f.body, a, PART);
    return { id: f.id, size, ...part, modifiedTime: f.modified };
  }
  if (name === 'write_sync_copy') {
    const u = partsIn(uid, a); if (u.text === undefined) return u;
    return { upload_id: u.upload_id, file: putFile(uid, a.id || undefined, { body: u.text, name: a.name, appProperties: a.appProperties }) };
  }
  if (name === 'market_chart') { const r = await yahooChart(String(a.symbol || ''), a.range || '1mo', a.interval || '1d', `mcp:${uid}`); if (r.status !== 200) throw new HttpError(r.status, 'No market data for this symbol'); return JSON.parse(r.body); }
  if (name === 'delete_sync_copy') { if (!FILE_ID.test(String(a.id || ''))) throw noCopy(); run('DELETE FROM sync_files WHERE uid=? AND id=?', uid, a.id); return { ok: true }; }
  throw new HttpError(404, `Unknown tool ${name}`);
}
async function handleMcp(req, res) {
  const base = originOf(req);
  const challenge = () => { res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="finplan"`, 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error: 'invalid_token' })); };
  const mm = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(req.headers.authorization || '');
  const t = mm && one('SELECT t.uid, t.kind, t.exp, u.email FROM oauth_tokens t JOIN users u ON u.id=t.uid WHERE t.token_hash=?', sha(mm[1]));
  if (!t || t.kind !== 'access' || t.exp < Date.now()) return challenge();
  const email = t.email;
  if (req.method === 'GET') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
  if (req.method === 'DELETE') { res.writeHead(200); return res.end(); }
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
  let msg; try { msg = JSON.parse(await readBody(req, 2 * 1024 * 1024)); } catch (e) { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const rpc = async (r) => {
    if (!r || r.jsonrpc !== '2.0' || typeof r.method !== 'string') return { jsonrpc: '2.0', id: r?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
    if (r.id === undefined || r.id === null) return null; // notification
    try {
      if (r.method === 'initialize') return { jsonrpc: '2.0', id: r.id, result: { protocolVersion: r.params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'FinPlan Cloud', title: 'FinPlan Cloud', version: '1.0.0' }, instructions: 'FinPlan Cloud stores the user\'s FinPlan data (accounts, transactions, holdings, budgets, goals, snapshots, policies, allocations, devices). Read it with data_get (in parts), change it with data_put (same body as PUT /api/data), poll data_rev. Legacy encrypted sync copies are ciphertext.' } };
      if (r.method === 'ping') return { jsonrpc: '2.0', id: r.id, result: {} };
      if (r.method === 'tools/list') return { jsonrpc: '2.0', id: r.id, result: { tools: MCP_TOOLS } };
      if (r.method === 'resources/list') return { jsonrpc: '2.0', id: r.id, result: { resources: [] } };
      if (r.method === 'prompts/list') return { jsonrpc: '2.0', id: r.id, result: { prompts: [] } };
      if (r.method === 'tools/call') {
        try { const out = await mcpTool(t.uid, email, r.params?.name, r.params?.arguments || {}); return { jsonrpc: '2.0', id: r.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out } }; }
        catch (e) { if (!(e instanceof HttpError)) console.error(e); return { jsonrpc: '2.0', id: r.id, result: { isError: true, content: [{ type: 'text', text: e instanceof HttpError ? e.message : 'Server error' }] } }; }
      }
      return { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: 'Method not found' } };
    } catch (e) { console.error(e); return { jsonrpc: '2.0', id: r.id, error: { code: -32603, message: 'Internal error' } }; }
  };
  const out = Array.isArray(msg) ? (await Promise.all(msg.map(rpc))).filter(Boolean) : await rpc(msg);
  if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (msg?.method === 'initialize') headers['Mcp-Session-Id'] = crypto.randomBytes(16).toString('hex');
  res.writeHead(200, headers); res.end(JSON.stringify(out));
}

/* ------------------------------------------------------------------ Pluang bridge (read-only, per FinPlan user) */
// The website cannot do Pluang's OAuth redirect / CORS itself, so the server is the OAuth client of https://mcp.pluang.com:
// it registers FinPlan (RFC 7591), sends the user to Pluang's own login page (PKCE S256), keeps the tokens encrypted
// (AES-256-GCM, key = FINPLAN_SECRET_KEY or DATA_DIR/secret.key) and relays ONLY an allow-list of read-only MCP tools.
// Scopes are exactly "market:read portfolio:read": no trade:write is ever requested, and no order tool is ever relayed.
const PL_ISSUER = (process.env.PLUANG_ISSUER || 'https://mcp.pluang.com').replace(/\/$/, '');
const PL_MCP = process.env.PLUANG_MCP_URL || 'https://mcp.pluang.com/mcp';
const PL_SCOPE = 'market:read portfolio:read';
const PL_TOOLS = new Set(['generate_new_session_id', 'portfolio_get_holdings', 'portfolio_get_wallet_balance', 'portfolio_get_buying_power', 'portfolio_get_transaction_history', 'search_assets',
  'us_stocks_get_price', 'us_stocks_get_ohlc', 'crypto_get_price', 'crypto_get_ohlc', 'indo_stocks_get_price', 'indo_stocks_get_ohlc']);
const PL_SEALED = ['client_secret', 'access_token', 'refresh_token', 'pending_verifier']; // encrypted columns
const PL_STATE_TTL = 10 * 60e3, PL_CHAT_TTL = 3600e3, PL_MCP_TTL = 5 * 60e3;
class PluangAuthError extends Error { constructor(msg, fatal = false) { super(msg); this.fatal = fatal; } } // Pluang says: sign in again (fatal = refreshing will not help)

let keyP;
const secretKey = () => keyP ??= (async () => {
  const e = process.env.FINPLAN_SECRET_KEY;
  if (e) return /^[a-f0-9]{64}$/i.test(e) ? Buffer.from(e, 'hex') : crypto.createHash('sha256').update(e).digest();
  const f = path.join(DATA, 'secret.key');
  await fs.writeFile(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }).catch(() => {}); // already there: keep it
  const k = Buffer.from((await fs.readFile(f, 'utf8')).trim(), 'hex');
  if (k.length !== 32) throw new Error(`${f} must hold 32 bytes as hex`);
  return k;
})();
const seal = async (v) => {
  if (v == null) return null;
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', await secretKey(), iv), ct = Buffer.concat([c.update(String(v), 'utf8'), c.final()]);
  return 'v1.' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
};
const unseal = async (v) => {
  if (v == null) return null;
  const b = Buffer.from(String(v).slice(3), 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', await secretKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
};
/** Upserts the given columns of the user's row (encrypting the sealed ones). */
async function plSave(uid, patch) {
  const cols = Object.keys(patch), vals = await Promise.all(cols.map((c) => (PL_SEALED.includes(c) ? seal(patch[c]) : patch[c] ?? null)));
  run(`INSERT INTO pluang_auth (user_id, created_at, ${cols}) VALUES (?,?,${cols.map(() => '?')}) ON CONFLICT(user_id) DO UPDATE SET ${cols.map((c) => `${c}=excluded.${c}`)}`, uid, Date.now(), ...vals);
}
async function plRow(uid) {
  const r = one('SELECT * FROM pluang_auth WHERE user_id=?', uid); if (!r) return null;
  const o = { ...r }; for (const c of PL_SEALED) o[c] = await unseal(r[c]); return o;
}
const NO_TOKENS = { access_token: null, refresh_token: null, expires_at: null, scope: null };
const plConnected = (uid) => { const r = one('SELECT access_token, refresh_token FROM pluang_auth WHERE user_id=?', uid); return !!(r?.access_token || r?.refresh_token); };
async function plFetch(url, init = {}) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), ...init }), text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, j, text, headers: r.headers };
}
const plForm = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(Object.entries(o).filter(([, v]) => v != null)) });

let plMeta = null;
/** OAuth endpoints of Pluang: protected-resource metadata → authorization-server metadata → well-known paths. Cached 1 h. */
async function plDiscover() {
  if (plMeta && plMeta.at > Date.now() - 3600e3) return plMeta;
  const u = new URL(PL_MCP); let issuer = PL_ISSUER;
  for (const w of [`${u.origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/$/, '')}`, `${u.origin}/.well-known/oauth-protected-resource`]) {
    try { const r = await plFetch(w); const a = r.status < 400 && r.j?.authorization_servers?.[0]; if (a) { issuer = String(a).replace(/\/$/, ''); break; } } catch { /* next */ }
  }
  let m = {};
  try { const r = await plFetch(`${issuer}/.well-known/oauth-authorization-server`); if (r.status < 400 && r.j?.token_endpoint) m = r.j; } catch { /* published defaults */ }
  return plMeta = { at: Date.now(), authorization_endpoint: m.authorization_endpoint || `${issuer}/authorize`, token_endpoint: m.token_endpoint || `${issuer}/token`,
    registration_endpoint: m.registration_endpoint || `${issuer}/register`, revocation_endpoint: m.revocation_endpoint || `${issuer}/revoke` };
}
const plReason = (r) => String(r?.j?.error_description || r?.j?.error || `HTTP ${r?.status}`).slice(0, 120);

// Pluang only registers loopback redirects (or its own allow-listed hosts), so by default the browser lands on
// http://127.0.0.1:53682/callback?code&state (nothing listens; the page fails to load) and the user pastes that
// address into FinPlan → POST /api/pluang/finish. PLUANG_REDIRECT=web uses our own /api/pluang/callback instead.
const PL_REDIRECT = process.env.PLUANG_REDIRECT || 'http://127.0.0.1:53682/callback';

/** Registers FinPlan at Pluang (once per redirect URI), then returns the authorization URL for this user. */
async function plConnect(uid, origin) {
  const meta = await plDiscover(), redirect = PL_REDIRECT === 'web' ? `${origin}/api/pluang/callback` : PL_REDIRECT;
  let row = await plRow(uid);
  if (!row?.client_id || row.redirect_uri !== redirect) {
    // Public client first; if Pluang refuses it, register a confidential one (client_secret_post), as the desktop app does.
    const reg = (auth) => plFetch(meta.registration_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_name: 'FinPlan (personal, read-only)', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: auth, scope: PL_SCOPE }) });
    let r = await reg('none');
    if (r.status >= 400 || !r.j?.client_id) r = await reg('client_secret_post');
    if (r.status >= 400 || !r.j?.client_id) throw new HttpError(502, `Pluang client registration failed: ${plReason(r)}`);
    await plSave(uid, { client_id: r.j.client_id, client_secret: r.j.client_secret || null, redirect_uri: redirect, ...NO_TOKENS });
    row = { client_id: r.j.client_id };
  }
  const verifier = b64url(crypto.randomBytes(48)), state = b64url(crypto.randomBytes(24));
  await plSave(uid, { pending_state: sha(state), pending_verifier: verifier, pending_at: Date.now() });
  const u = new URL(meta.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: row.client_id, redirect_uri: redirect, scope: PL_SCOPE, state, code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: PL_MCP })) u.searchParams.set(k, v);
  return { url: u.toString() };
}

/** Token endpoint call (code exchange or refresh) with this user's client; stores the result. 400/401 = sign in again. */
async function plToken(uid, row, grant) {
  const r = await plFetch((await plDiscover()).token_endpoint, plForm({ ...grant, client_id: row.client_id, client_secret: row.client_secret, resource: PL_MCP }));
  if (r.status === 400 || r.status === 401) throw new PluangAuthError(plReason(r), true);
  if (r.status >= 400 || !r.j?.access_token) throw new HttpError(502, `Pluang sign-in: ${plReason(r)}`);
  await plSave(uid, { access_token: r.j.access_token, refresh_token: r.j.refresh_token || row.refresh_token, expires_at: Date.now() + (r.j.expires_in || 3600) * 1000, scope: r.j.scope || PL_SCOPE });
}
/** Finishes a sign-in from the redirect's query (code + state). `uid` given = must be that user's sign-in. Returns an error text or ''. */
async function plFinish(q, uid) {
  const state = q.get('state'), r = state && one('SELECT user_id, pending_at FROM pluang_auth WHERE pending_state=?', sha(state));
  if (!r || (uid && r.user_id !== uid) || r.pending_at < Date.now() - PL_STATE_TTL) return 'Sign-in expired. Try again.';
  const row = await plRow(r.user_id);
  await plSave(r.user_id, { pending_state: null, pending_verifier: null, pending_at: null }); // single use
  if (q.get('error') || !q.get('code')) return q.get('error_description') || q.get('error') || 'Pluang sign-in was cancelled';
  try { await plToken(r.user_id, row, { grant_type: 'authorization_code', code: q.get('code'), redirect_uri: row.redirect_uri, code_verifier: row.pending_verifier }); }
  catch (e) { return e.message; }
  audit(r.user_id, 'pluang.connect', {});
  return '';
}
async function plCallback(res, q, ip) {
  const back = (reason) => { res.writeHead(302, { Location: reason ? `/?pluang=error&reason=${encodeURIComponent(String(reason).slice(0, 120))}` : '/?pluang=connected', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(); };
  if (limited(`plcb:${ip}`, 30, 10 * 60e3)) return back('Too many attempts');
  return back(await plFinish(q));
}

const plRefreshing = new Map(); // uid → in-flight refresh (refresh tokens rotate: never refresh twice at once)
/** A usable access token; refreshes when it expires within 60 s (or `force`). */
async function plAccess(uid, force) {
  const row = await plRow(uid);
  if (!row?.access_token && !row?.refresh_token) throw new PluangAuthError('Pluang is not connected', true);
  if (!force && row.access_token && (row.expires_at || 0) > Date.now() + 60e3) return row.access_token;
  if (!row.refresh_token) throw new PluangAuthError('Pluang session expired', true);
  let p = plRefreshing.get(uid);
  if (!p) plRefreshing.set(uid, p = plToken(uid, row, { grant_type: 'refresh_token', refresh_token: row.refresh_token }).finally(() => plRefreshing.delete(uid)));
  await p;
  return (await plRow(uid)).access_token;
}

/* ---- MCP client (Streamable HTTP, JSON-RPC) */
const plSess = new Map(); // uid → {tok, sid, proto, at}: the MCP session, reused for a few minutes
const plChat = new Map(); // uid → {id, at}: Pluang chat_session_id, reused for an hour
let plId = 0;
function plParse(text, id) { // application/json or text/event-stream
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) return JSON.parse(t);
  for (const ev of t.split(/\n\n+/).reverse()) { try { const j = JSON.parse(ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')); if (j.id === id || j.result || j.error) return j; } catch { /* skip */ } }
  throw new HttpError(502, 'Unexpected Pluang MCP response');
}
async function plPost(token, s, msg) {
  const r = await plFetch(PL_MCP, { method: 'POST', body: JSON.stringify(msg), signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...(s.sid ? { 'Mcp-Session-Id': s.sid, 'MCP-Protocol-Version': s.proto } : {}) } });
  if (r.status === 401) throw new PluangAuthError('Pluang rejected the access token');
  if (r.status >= 400) throw Object.assign(new HttpError(502, `Pluang MCP HTTP ${r.status}`), { stale: r.status === 404 });
  s.sid = r.headers.get('mcp-session-id') || s.sid;
  return msg.id === undefined ? null : plParse(r.text, msg.id);
}
async function plTool(uid, token, tool, args) {
  const tok = sha(token);
  const open = async () => {
    const s = { tok, sid: null, proto: '2025-06-18', at: Date.now() }; plSess.set(uid, s);
    const j = await plPost(token, s, { jsonrpc: '2.0', id: ++plId, method: 'initialize', params: { protocolVersion: s.proto, capabilities: {}, clientInfo: { name: 'FinPlan', version: '1.0' } } });
    if (j.result?.protocolVersion) s.proto = j.result.protocolVersion;
    await plPost(token, s, { jsonrpc: '2.0', method: 'notifications/initialized' });
    return s;
  };
  const rpc = async (name, a, again = true) => {
    let s = plSess.get(uid); if (!s || s.tok !== tok || Date.now() - s.at > PL_MCP_TTL) s = await open();
    let j; try { j = await plPost(token, s, { jsonrpc: '2.0', id: ++plId, method: 'tools/call', params: { name, arguments: a } }); }
    catch (e) { if (e.stale && again) { plSess.delete(uid); return rpc(name, a, false); } throw e; }
    if (j.error) throw new HttpError(502, `Pluang ${name}: ${String(j.error.message).slice(0, 200)}`);
    const out = j.result, txt = out?.content?.find((c) => c.type === 'text')?.text;
    if (out?.isError) throw new HttpError(502, `Pluang ${name}: ${String(txt || 'error').slice(0, 200)}`);
    if (out?.structuredContent) return out.structuredContent;
    try { return txt ? JSON.parse(txt) : out; } catch { return { text: txt }; }
  };
  const user_query = String(args.user_query || 'FinPlan portfolio sync (read-only)').slice(0, 200);
  if (tool === 'generate_new_session_id') return rpc(tool, { user_query });
  let chat = args.chat_session_id || (plChat.get(uid)?.at > Date.now() - PL_CHAT_TTL ? plChat.get(uid).id : null);
  if (!chat) {
    const g = await rpc('generate_new_session_id', { user_query });
    chat = g?.data?.chatSessionId || g?.chatSessionId || crypto.randomUUID(); plChat.set(uid, { id: chat, at: Date.now() });
  }
  return rpc(tool, { ...args, user_query, chat_session_id: chat });
}
/** One allow-listed read-only Pluang tool for this user. Refreshes the token once on a 401; when that fails the user is disconnected → {error:'reauth'}. */
async function plCall(uid, tool, args) {
  if (typeof tool !== 'string' || !PL_TOOLS.has(tool)) throw new HttpError(403, 'This Pluang tool is not allowed (FinPlan is read-only)');
  if (!isObj(args ?? {})) throw new HttpError(400, 'args must be an object');
  for (const force of [false, true]) {
    try { return await plTool(uid, await plAccess(uid, force), tool, args || {}); }
    catch (e) {
      if (!(e instanceof PluangAuthError)) throw e;
      if (!force && !e.fatal) continue;
      await plSave(uid, NO_TOKENS); plSess.delete(uid); plChat.delete(uid);
      return { error: 'reauth' };
    }
  }
}
async function plDisconnect(uid) {
  const row = await plRow(uid);
  const token = row?.refresh_token || row?.access_token;
  if (token) { try { const m = await plDiscover(); await plFetch(m.revocation_endpoint, plForm({ token, client_id: row.client_id, client_secret: row.client_secret })); } catch { /* best effort */ } }
  run('DELETE FROM pluang_auth WHERE user_id=?', uid); plSess.delete(uid); plChat.delete(uid);
  audit(uid, 'pluang.disconnect', {});
}
async function handlePluang(req, res, p, m, me) {
  if (limited(`pl:${me.uid}`, 120, 60e3)) throw new HttpError(429, 'Too many Pluang requests. Wait a minute.');
  if (m === 'GET' && p === '/api/pluang/status') {
    const r = one('SELECT scope, expires_at FROM pluang_auth WHERE user_id=?', me.uid), connected = plConnected(me.uid);
    return send(res, 200, { connected, scope: connected ? r.scope : null, expiresAt: connected ? r.expires_at : null });
  }
  if (m === 'POST' && p === '/api/pluang/finish') { // body {url}: the address Pluang redirected to (loopback), pasted by the user
    if (limited(`plf:${me.uid}`, 20, 10 * 60e3)) throw new HttpError(429, 'Too many attempts');
    const body = await json(req); let q; try { const raw = String(body?.url || '').trim(); q = new URL(raw.includes('://') ? raw : `http://x/?${raw.replace(/^.*\?/, '')}`).searchParams; } catch { throw new HttpError(400, 'Paste the full address from the Pluang tab'); }
    const err = await plFinish(q, me.uid);
    return send(res, err ? 400 : 200, err ? { error: err } : { connected: true });
  }
  if (m === 'POST' && (p === '/api/pluang/connect' || p === '/api/pluang/disconnect')) requireStepUp(me);
  if (m === 'POST' && p === '/api/pluang/connect') { if (limited(`plc:${me.uid}`, 10, 10 * 60e3)) throw new HttpError(429, 'Too many sign-in attempts'); return send(res, 200, await plConnect(me.uid, originOf(req))); }
  if (m === 'POST' && p === '/api/pluang/call') { const b = await json(req); return send(res, 200, await plCall(me.uid, b.tool, b.args)); }
  if (m === 'POST' && p === '/api/pluang/disconnect') { await plDisconnect(me.uid); return send(res, 200, { ok: true }); }
  throw new HttpError(404, 'Not found');
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname; const m = req.method;
  const ip = ipOf(req);

  if (p === '/mcp' || p === '/mcp/') return handleMcp(req, res);
  if (p.startsWith('/oauth/') || p.startsWith('/.well-known/')) { const r = await handleOAuth(req, res, p, m, ip); if (r !== null) return r; throw new HttpError(404, 'Not found'); }
  const mk = /^\/api\/market\/chart\/([^/]+)$/.exec(p);
  if (mk && m === 'GET') return marketChart(res, decodeURIComponent(mk[1]), url.searchParams, ip);
  if (p === '/api/health') return send(res, 200, { ok: true, signup: userCount() === 0 || SIGNUP === 'open' || ALLOWED.length > 0, invite: true });
  const iv = m === 'GET' && /^\/api\/invite\/([^/]+)$/.exec(p);
  if (iv) { // the sign-up screen asks whether a link is usable: nothing but valid/email leaves
    if (limited(`inv:${ip}`, 30)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
    const r = findInvite(iv[1]);
    return send(res, 200, r ? { valid: true, ...(r.email ? { email: r.email } : {}), ...(r.kind === 'reset' ? { reset: true } : {}) } : { valid: false });
  }

  if (m === 'POST' && (p === '/api/signup' || p === '/api/login')) {
    if (p === '/api/signup' && limited(`auth:${ip}`)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
    const b = await json(req);
    const email = String(b.email || '').trim().toLowerCase();
    if (!EMAIL.test(email) || !KEY.test(String(b.key || ''))) throw new HttpError(400, 'Enter a valid email and password');
    if (p === '/api/signup') {
      const inv = b.invite ? findInvite(b.invite, email) : null, reset = inv?.kind === 'reset';
      if (!reset && !(b.invite && !inv) && one('SELECT 1 FROM users WHERE email=?', email)) throw new HttpError(409, 'This email already has an account. Sign in instead.'); // (a dead link is reported as such, below)
      if (!inv && !signupAllowed(email)) throw new HttpError(403, b.invite ? INVITE_MSG : SIGNUP_CLOSED);
      const salt = crypto.randomBytes(16).toString('hex'), id = crypto.randomBytes(12).toString('hex'), hash = await scrypt(b.key, salt);
      const claim = () => { if (inv && run('UPDATE invites SET used_at=?, used_by=? WHERE code_hash=? AND used_at IS NULL AND expires_at>?', Date.now(), reset ? inv.uid : id, inv.code_hash, Date.now()).changes !== 1) throw new HttpError(403, INVITE_MSG); }; // single use, even when two requests race
      if (reset) { // a link from the owner sets a new password; every old session and connector token ends
        tx(() => { claim(); run('UPDATE users SET salt=?, hash=?, fails=0, lock_until=0 WHERE id=?', salt, hash, inv.uid); run('DELETE FROM sessions WHERE uid=?', inv.uid); run('DELETE FROM oauth_tokens WHERE uid=?', inv.uid); });
        audit(inv.uid, 'user.reset.use', { id: inv.id });
        return send(res, 200, { token: newSession(inv.uid, req), email });
      }
      try {
        tx(() => {
          if (!inv && !signupAllowed(email)) throw new HttpError(403, SIGNUP_CLOSED); // re-check after the slow hash
          claim();
          run('INSERT INTO users (id, email, salt, hash, created, role) VALUES (?,?,?,?,?,?)', id, email, salt, hash, new Date().toISOString(), userCount() === 0 ? 'owner' : 'member');
        });
      } catch (e) { throw e instanceof HttpError ? e : new HttpError(409, 'This email already has an account. Sign in instead.'); }
      if (inv) audit(id, 'invite.use', { id: inv.id, email });
      console.log(`signup ${id}`);
      return send(res, 200, { token: newSession(id, req), email });
    }
    const who = await verifyLogin(email, b.key, ip);
    return send(res, 200, { token: newSession(who.uid, req), email });
  }

  const pub = await handlePublicAuth(req, res, p, m, ip); if (pub !== null) return pub; // passkey sign-in, recovery code
  if (m === 'GET' && p === '/api/pluang/callback') return plCallback(res, url.searchParams, ip); // browser redirect from Pluang: no Bearer, validated by state

  const me = auth(req, !(m === 'GET' && p === '/api/data/rev'));
  if (p.startsWith('/api/pluang/')) return handlePluang(req, res, p, m, me);
  if (p.startsWith('/api/admin/')) return handleAdmin(req, res, p, m, me);
  if (/^\/api\/(passkey|stepup|security|recovery)(\/|$)/.test(p)) return handleSecurity(req, res, p, m, me, ip);
  if (m === 'POST' && p === '/api/logout') { run('DELETE FROM sessions WHERE token_hash=?', me.sid); return send(res, 200, { ok: true }); }
  if (m === 'GET' && p === '/api/me') return send(res, 200, { email: me.email, role: me.role, idleMinutes: idleOf(me.sec), ...usage(me.uid) });
  if (m === 'POST' && p === '/api/password') {
    if (limited(`auth:${ip}`)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
    const b = await json(req); const u = one('SELECT salt, hash FROM users WHERE id=?', me.uid);
    if (!KEY.test(String(b.key || '')) || !KEY.test(String(b.newKey || ''))) throw new HttpError(400, 'Bad request');
    if (!same(await scrypt(b.key, u.salt), u.hash)) throw new HttpError(401, 'Current password is wrong');
    const salt = crypto.randomBytes(16).toString('hex'), hash = await scrypt(b.newKey, salt);
    run('UPDATE users SET salt=?, hash=? WHERE id=?', salt, hash, me.uid);
    run('DELETE FROM sessions WHERE uid=?', me.uid); run('DELETE FROM oauth_tokens WHERE uid=?', me.uid);
    return send(res, 200, { token: newSession(me.uid, req) });
  }

  if (p === '/api/data' || p === '/api/data/rev' || p === '/api/data/export') {
    if (m === 'GET' && p === '/api/data/rev') return send(res, 200, { rev: revOf(me.uid) });
    if ((m === 'GET' && p === '/api/data/export') || (m === 'DELETE' && p === '/api/data')) requireStepUp(me); // export everything / wipe everything
    if (m === 'GET' && p === '/api/data/export') {
      const d = readData(me.uid).data; if (!d) throw new HttpError(404, 'No data yet');
      return send(res, 200, d, 'application/json', { 'Content-Disposition': `attachment; filename=finplan-${new Date().toISOString().slice(0, 10)}.json` });
    }
    if (m === 'GET' && p === '/api/data') {
      const etag = `W/"${sha(`${me.uid}:${revOf(me.uid)}`).slice(0, 32)}"`; // every write bumps rev
      if (String(req.headers['if-none-match'] || '').split(',').some((t) => t.trim() === etag)) { res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-store' }); return res.end(); }
      return send(res, 200, readData(me.uid), 'application/json', { ETag: etag });
    }
    if (m === 'PUT' && p === '/api/data') return send(res, 200, applyData(me.uid, await json(req, MAX_BODY)));
    if (m === 'DELETE' && p === '/api/data') return send(res, 200, applyData(me.uid, {}, true));
  }

  const fm = /^\/api\/files(?:\/([^/]+))?$/.exec(p);
  if (fm) {
    const id = fm[1];
    if (id && !FILE_ID.test(id)) throw new HttpError(404, 'Not found');
    if (m === 'GET' && !id) return send(res, 200, listFiles(me.uid));
    if (m === 'GET' && id) { const f = one('SELECT body FROM sync_files WHERE uid=? AND id=?', me.uid, id); if (!f) throw new HttpError(404, 'Not found'); return send(res, 200, f.body, 'text/plain'); }
    if (m === 'DELETE' && id) { run('DELETE FROM sync_files WHERE uid=? AND id=?', me.uid, id); return send(res, 200, { ok: true }); }
    if ((m === 'POST' && !id) || (m === 'PUT' && id)) return send(res, 200, putFile(me.uid, id, await json(req, MAX_BODY + 64 * 1024)));
  }
  throw new HttpError(404, 'Not found');
}

http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'Server error' : e.message });
  });
}).listen(PORT, () => { yahooChart('^GDAXI', '5d', '1d', 'selfcheck').then((r) => { let px = ''; try { px = JSON.parse(r.body).chart.result[0].meta.regularMarketPrice; } catch { /* */ } console.log(`market data self-check: Yahoo ${r.status} · DAX ${px || 'n/a'}`); }).catch((e) => console.log(`market data self-check failed: ${e.message}`)); console.log(`FinPlan Cloud on :${PORT} · ${userCount()} account(s) · sign-up: ${ALLOWED.length ? 'allow-list' : SIGNUP}`); });
