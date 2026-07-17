// Authentication: scrypt password hashing + opaque bearer tokens + API keys.
import crypto from 'node:crypto';
import * as db from './db.js';

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(candidate, 'hex'));
}

export function createSession(userId) {
  const session = {
    token: db.token(24),
    userId,
    createdAt: db.now(),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString()
  };
  db.insert('sessions', session);
  return session;
}

export function destroySession(token) {
  db.remove('sessions', (s) => s.token === token);
}

export function userForRequest(req) {
  const auth = req.headers['authorization'] || '';
  const apiKey = req.headers['x-api-key'];
  if (apiKey) {
    return db.findOne('users', (u) => u.apiKey === apiKey) || null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  if (!match) return null;
  const session = db.findOne('sessions', (s) => s.token === match[1]);
  if (!session) return null;
  if (new Date(session.expiresAt).getTime() < Date.now()) {
    destroySession(session.token);
    return null;
  }
  return db.byId('users', session.userId);
}

export function publicUser(user) {
  if (!user) return null;
  const { passwordHash, ...rest } = user;
  return rest;
}
