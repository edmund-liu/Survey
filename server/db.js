// Lightweight JSON-file datastore with atomic writes and in-memory access.
// Zero external dependencies so the platform runs anywhere Node 18+ runs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.SURVEY_DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const COLLECTIONS = [
  'users', 'sessions', 'surveys', 'collectors', 'responses',
  'invites', 'workflows', 'alerts', 'webhookLogs', 'auditLogs', 'contactLists'
];

function emptyDb() {
  const db = {};
  for (const c of COLLECTIONS) db[c] = [];
  return db;
}

let state = emptyDb();
let dirty = false;
let flushTimer = null;

export function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      state = { ...emptyDb(), ...parsed };
    } catch (err) {
      // Corrupt file: keep a backup rather than destroying data.
      const backup = DB_FILE + '.corrupt-' + Date.now();
      fs.copyFileSync(DB_FILE, backup);
      console.error(`db.json unreadable, backed up to ${backup}:`, err.message);
      state = emptyDb();
    }
  }
  return state;
}

function flushNow() {
  if (!dirty) return;
  dirty = false;
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, DB_FILE); // atomic on POSIX
}

export function save() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    try { flushNow(); } catch (err) { console.error('db flush failed:', err.message); }
  }, 150);
}

export function flushSync() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  flushNow();
}

process.on('exit', () => { try { flushNow(); } catch { /* best effort */ } });

export function id(prefix = '') {
  return (prefix ? prefix + '_' : '') + crypto.randomBytes(9).toString('base64url');
}

export function token(bytes = 16) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function now() {
  return new Date().toISOString();
}

// --- generic collection helpers -------------------------------------------
export function all(collection) {
  return state[collection];
}

export function find(collection, pred) {
  return state[collection].filter(pred);
}

export function findOne(collection, pred) {
  return state[collection].find(pred) || null;
}

export function byId(collection, idValue) {
  return state[collection].find((d) => d.id === idValue) || null;
}

export function insert(collection, doc) {
  state[collection].push(doc);
  save();
  return doc;
}

export function update(collection, idValue, patch) {
  const doc = byId(collection, idValue);
  if (!doc) return null;
  Object.assign(doc, patch);
  save();
  return doc;
}

export function remove(collection, pred) {
  const before = state[collection].length;
  state[collection] = state[collection].filter((d) => !pred(d));
  if (state[collection].length !== before) save();
  return before - state[collection].length;
}

export function audit(userId, action, target, details = {}) {
  insert('auditLogs', { id: id('log'), userId, action, target, details, at: now() });
}
