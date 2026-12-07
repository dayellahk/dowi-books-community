// Accounts, roles and cookie sessions. Passwords use scrypt with a per-user salt;
// session tokens are random and only their SHA-256 hash is stored.

import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
export const ROLES = Object.freeze(['owner', 'accountant', 'viewer']);
export const SESSION_COOKIE = 'dowi_books_session';

export class AuthError extends Error {
  constructor(code, message, status = 401) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.status = status;
  }
}

export function normalizeEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) {
    throw new AuthError('INVALID_EMAIL', 'A valid email address is required', 400);
  }
  return email;
}

export async function hashPassword(plain) {
  if (typeof plain !== 'string' || plain.length < 8 || plain.length > 200) {
    throw new AuthError('WEAK_PASSWORD', 'Password must be 8-200 characters', 400);
  }
  const salt = crypto.randomBytes(16);
  const key = await scrypt(plain, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(plain, stored) {
  const [scheme, saltText, keyText] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !saltText || !keyText) return false;
  const salt = Buffer.from(saltText, 'base64');
  const expected = Buffer.from(keyText, 'base64');
  const actual = await scrypt(String(plain ?? ''), salt, expected.length, SCRYPT);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export async function createSession(db, { userId, orgId, ttlDays = 14 }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + ttlDays * 86_400_000);
  await db.query(
    'INSERT INTO sessions (token_hash, user_id, org_id, expires_at) VALUES ($1, $2, $3, $4)',
    [hashToken(token), userId, orgId, expires],
  );
  return { token, expires };
}

export async function readSession(db, token) {
  if (!token) return null;
  const { rows } = await db.query(
    `SELECT s.token_hash, s.expires_at, s.org_id,
            u.id AS user_id, u.email, u.display_name,
            (SELECT m.role FROM memberships m WHERE m.user_id = u.id AND m.org_id = s.org_id) AS role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return { userId: row.user_id, email: row.email, displayName: row.display_name, orgId: row.org_id, role: row.role };
}

export async function destroySession(db, token) {
  if (!token) return;
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

export function parseCookies(header = '') {
  // Null prototype so a cookie named __proto__ cannot pollute Object.prototype.
  const out = Object.create(null);
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name || name === '__proto__' || name === 'constructor' || name === 'prototype') continue;
    try {
      out[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      continue; // malformed percent-encoding in a cookie value
    }
  }
  return out;
}

export function sessionCookie(token, { secure = false, maxAgeSeconds = 14 * 86_400 } = {}) {
  const attributes = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSeconds}`];
  if (secure) attributes.push('Secure');
  return attributes.join('; ');
}

export function clearedSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

export function requireRole(session, roles = ROLES) {
  if (!session) throw new AuthError('UNAUTHENTICATED', 'Sign in required', 401);
  if (!roles.includes(session.role)) throw new AuthError('FORBIDDEN', `This action needs one of: ${roles.join(', ')}`, 403);
  return session;
}

export const WRITE_ROLES = Object.freeze(['owner', 'accountant']);
export const OWNER_ONLY = Object.freeze(['owner']);
