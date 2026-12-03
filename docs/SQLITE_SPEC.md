# FinPlan on SQLite (server-side, like the BIMA ERP)

Decisions (from the owner):
- One SQLite database `finplan.db` on the VPS (Docker volume `/data`), **readable by the server** (real tables, no client-side encryption of rows).
- No per-device data storage. Every device reads/writes the server after sign-in. Code ships via GitHub (unchanged pipeline: push to `main` → Actions builds `site` branch → VPS self-updates within 5 min).
- Sign-in = the FinPlan Cloud account (email + password) that already exists on the server.

Runtime: Node 22 built-in `node:sqlite` (`DatabaseSync`), **no npm dependencies** (server stays a single file `server/server.mjs`, downloaded and run by `deploy/api-run.mjs`). Suppress nothing; the ExperimentalWarning is fine.

## 1. Server (`server/server.mjs`)

### Database
`DB = path.join(DATA_DIR, 'finplan.db')`, `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000`.

Schema (create if missing; keep a `schema_version` in `meta_kv`):

```sql
CREATE TABLE IF NOT EXISTS meta_kv (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
  created TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0, name TEXT);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, exp INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_clients (id TEXT PRIMARY KEY, name TEXT, redirect_uris TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_tokens (token_hash TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, exp INTEGER NOT NULL, client TEXT);
-- legacy end-to-end encrypted sync copies (kept so old data can be migrated; same API as before)
CREATE TABLE IF NOT EXISTS sync_files (id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT, app_properties TEXT, modified TEXT, size INTEGER, body TEXT);

-- FinPlan data (one row per record; `data` = the full JSON row exactly as the app uses it)
CREATE TABLE IF NOT EXISTS user_data (uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, rev INTEGER NOT NULL DEFAULT 0, settings TEXT, version INTEGER, updated TEXT);
CREATE TABLE IF NOT EXISTS accounts (uid TEXT NOT NULL, id TEXT NOT NULL, name TEXT, kind TEXT, asset_class TEXT, grp TEXT, currency TEXT, balance REAL, fx_balance REAL, synced TEXT, updated TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS txns (uid TEXT NOT NULL, id TEXT NOT NULL, date TEXT, amount REAL, type TEXT, category TEXT, account TEXT, note TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE INDEX IF NOT EXISTS txns_date ON txns(uid, date);
CREATE TABLE IF NOT EXISTS holdings (uid TEXT NOT NULL, id TEXT NOT NULL, source TEXT, symbol TEXT, asset_class TEXT, qty REAL, avg_price REAL, price REAL, currency TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS budgets (uid TEXT NOT NULL, id TEXT NOT NULL, category TEXT, lim REAL, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));     -- id = category
CREATE TABLE IF NOT EXISTS goals (uid TEXT NOT NULL, id TEXT NOT NULL, name TEXT, target REAL, current REAL, target_date TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS snapshots (uid TEXT NOT NULL, id TEXT NOT NULL, date TEXT, net_worth REAL, assets REAL, liabilities REAL, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id)); -- id = date
CREATE TABLE IF NOT EXISTS policies (uid TEXT NOT NULL, id TEXT NOT NULL, name TEXT, insurer TEXT, type TEXT, coverage REAL, premium REAL, currency TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS devices (uid TEXT NOT NULL, id TEXT NOT NULL, name TEXT, status TEXT, last_seen TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY (uid, id));
CREATE TABLE IF NOT EXISTS audit (at TEXT NOT NULL, uid TEXT, event TEXT NOT NULL, detail TEXT);
```

Collections map (one place, used by every handler — DRY): `COLLECTIONS = { accounts: {table, key: r => r.id, cols: r => ({...})}, txns, holdings, budgets (key r.category), goals, snapshots (key r.date), policies, devices }`.

**One-time migration at start** (when `meta_kv.schema_version` is missing): import `users.json`, `sessions.json`, `oauth.json` and every `files/<uid>/*.json` into the tables, then rename those files/dirs to `*.migrated` (do not delete). Must be idempotent and safe to restart.

Backups: on start and every 24 h, `VACUUM INTO '/data/backups/finplan-YYYY-MM-DD.db'`; keep the newest 14.

All existing behaviour must keep working with the same HTTP contract: signup/login/logout/me/password, `/api/files*` (legacy copies), OAuth + MCP (`/mcp`, `/oauth/*`, `/.well-known/*`), `/api/market/chart/*`, `/api/health`, rate limits, scrypt, session sliding expiry, signup policy, self-check log. Replace the in-memory `users`/`sessions`/`oauth` objects and the JSON files with SQL.

### New data API (Bearer session token)
- `GET /api/data` → `{ rev, data: AppData | null }` — `null` when the user has no data yet (`user_data.settings IS NULL`). AppData = `{ version: 1, settings, accounts[], txns[], budgets[], goals[], snapshots[], holdings[], policies[], devices[] }` built from the `data` JSON columns.
- `GET /api/data/rev` → `{ rev }` (cheap poll).
- `PUT /api/data` body `{ baseRev?: number, settings?: object, upsert?: { [collection]: row[] }, delete?: { [collection]: id[] }, replace?: boolean }`:
  - one SQL transaction; upsert = `INSERT … ON CONFLICT(uid,id) DO UPDATE`; delete by id; `replace: true` first deletes every row of the user (used for "import everything"/reset).
  - `settings` replaces the settings JSON. Validate: known collections only, every row an object with a string key (id/category/date) ≤ 100 chars, total body ≤ 25 MB.
  - bump `user_data.rev` by 1, set `rev` on touched rows, append an `audit` row (`data.put`, counts only — never values).
  - respond `{ rev }`. No conflict rejection: last write wins per row (the client merges).
- `DELETE /api/data` → wipe the user's FinPlan data (rows + settings), rev+1.
- `GET /api/data/export` → the AppData JSON as a download (`Content-Disposition: attachment; filename=finplan-<date>.json`).

### MCP (Claude connector) — add tools, same parts protocol as `read_sync_copy`/`write_sync_copy`
- `data_get {offset?, length?}` → `{ rev, size, offset, data }` where the full payload is `JSON.stringify({rev, data: AppData|null})`, served in ≤150 000-char parts.
- `data_put {upload_id?, data, done?}` → parts of a JSON string of the same body as `PUT /api/data`; on `done` apply it and return `{ rev }`.
- `data_rev {}` → `{ rev }`.
Keep all existing tools.

## 2. Client (website build; `src/`)

New module `src/lib/serverData.ts` (single place for the data API; reuse `serverCloud.ts` session/token helpers, do not duplicate fetch code):
- `loadServerData(): Promise<{rev, data: AppData|null}>`
- `saveServerData(prev: AppData|null, next: AppData, rev): Promise<number>` — computes the diff per collection by key (JSON compare) → `PUT /api/data` with only changed rows / deleted ids / settings if changed. Debounced by the caller.
- `pollRev()`.
- Works both on the website (fetch `/api/data`) and inside Claude (connector tools `data_get`/`data_put`/`data_rev` via `connectorCloud.ts` `call()` helper — export it rather than copying it).

Root flow (where `loadVault`/`saveVault` are called today — `src/main.tsx`/Root and `views/Login.tsx`):
- **Website & inside Claude:** sign-in screen = FinPlan Cloud email + password (`CloudSignIn`, existing). Inside Claude with the FinPlan Cloud connector, no password: the connector identity is the user.
- After sign-in: `loadServerData()`. If `data` is null → **Bring your data** screen: (a) "From this device" — list local FinPlan users (`listUsers()`), enter that user's password → `loadVault` → upload with `replace: true`; (b) "From a backup file" (existing import of `finplan-backup-*.json` / encrypted backup); (c) "From FinPlan Cloud copy" (existing encrypted sync copy + sync password → decrypt via `sync.ts` → upload); (d) Start fresh / Explore with demo data.
- App `persist(d)` → debounce 800 ms → `saveServerData`. Header/footer status: "Saved to server · hh:mm" / "Saving…" / "Offline — will save when back online" (retry with backoff; keep pending diff in memory only).
- Poll `rev` every 30 s and on focus/visibility; if the server rev is newer and there are no unsaved local changes → reload data from server; if there are unsaved changes → save first, then reload.
- **No FinPlan data in localStorage/IndexedDB.** Keep only: session token (`finplan.cloud.session`), device id, UI preferences. After a successful upload from a local vault, offer **"Remove the old copy from this device"** (calls `clearVault` + remove the local user record).
- Remove/neutralise the old "Sync between devices" card on the website/Claude: replace it with a "Your data" card: stored on FinPlan server (SQLite) · last saved · Download backup (`/api/data/export`) · Delete all my data (confirm). Devices list stays (devices collection).
- Lock/auto-lock: keep (locks the UI; unlock = FinPlan Cloud password check via `/api/login`).
- Desktop/phone app builds: out of scope now; leave the current local mode working there (`serverAvailable()` false).

## 3. Tests (must pass before handing back)
- `test/unit/sqlite_api.mjs` (plain node): start server on a temp DATA_DIR, signup, PUT/GET data round-trip with all collections, partial upsert/delete, rev increments, `replace`, export, legacy JSON migration (pre-create users.json + files/ then start → user can log in, copy listed), MCP `data_get`/`data_put` in parts (payload > 150 000 chars), backup file created.
- Existing tests in `/home/claude/test` keep passing where still relevant (`oauth_test.mjs`, `api_test.mjs`).
- `npx tsc --noEmit -p .`, `npm run build:web`, `npx vite build --mode single` succeed.
