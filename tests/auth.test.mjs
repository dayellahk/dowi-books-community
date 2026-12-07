import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCookies, sessionCookie, clearedSessionCookie, hashPassword, verifyPassword, requireRole, AuthError, ROLES } from '../lib/auth.mjs';

test('parses cookies without letting a crafted name pollute prototypes', () => {
  const cookies = parseCookies('a=1; __proto__=polluted; constructor=bad; b=two%20words');
  assert.equal(cookies.get('a'), '1');
  assert.equal(cookies.get('b'), 'two words');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('ignores malformed cookie values and empty names', () => {
  const cookies = parseCookies('broken=%E0%A4%A; =nope; ok=1');
  assert.equal(cookies.has('broken'), false);
  assert.equal(cookies.get('ok'), '1');
  assert.equal(cookies.size, 1);
});

test('session cookie is HttpOnly, SameSite=Strict and Secure on https', () => {
  const plain = sessionCookie('token123');
  assert.match(plain, /^dowi_books_session=token123/);
  assert.match(plain, /HttpOnly/);
  assert.match(plain, /SameSite=Strict/);
  assert.doesNotMatch(plain, /Secure/);
  assert.match(sessionCookie('token123', { secure: true }), /Secure/);
  assert.match(clearedSessionCookie(), /Max-Age=0/);
});

test('passwords round-trip through scrypt and reject bad input', async () => {
  const hash = await hashPassword('correct-horse-battery');
  assert.match(hash, /^scrypt\$/);
  assert.equal(await verifyPassword('correct-horse-battery', hash), true);
  assert.equal(await verifyPassword('wrong-password', hash), false);
  assert.equal(await verifyPassword('correct-horse-battery', 'not-a-hash'), false);
  await assert.rejects(hashPassword('short'), (error) => error instanceof AuthError && error.code === 'WEAK_PASSWORD');
});

test('role guard rejects missing sessions and insufficient roles', () => {
  assert.throws(() => requireRole(null), (error) => error.status === 401);
  assert.throws(() => requireRole({ role: 'viewer' }, ['owner', 'accountant']), (error) => error.status === 403);
  assert.equal(requireRole({ role: 'owner' }, ROLES).role, 'owner');
  assert.equal(requireRole({ role: 'accountant' }, ['owner', 'accountant']).role, 'accountant');
});
