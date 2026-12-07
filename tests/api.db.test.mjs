// End-to-end HTTP tests: a real server process against a throwaway schema.
// These cover the rules that only exist at the HTTP boundary — role enforcement
// on entry deletion, the CSV download and error status mapping.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hasDatabase, createTestDatabase } from './helpers/db.mjs';
import { hashPassword } from '../lib/auth.mjs';

const skip = hasDatabase ? false : 'DATABASE_URL is not set';
const ROOT = fileURLToPath(new URL('..', import.meta.url));

let db;
let child;
let base;
let owner = { cookie: null };
let accountant = { cookie: null };
let viewer = { cookie: null };

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
    try {
      const response = await fetch(`${url}/healthz`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not become healthy: ${lastError?.message}`);
}

async function request(path, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json };
}

function sessionCookie(response) {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  const raw = values.find((value) => value.includes('dowi_books_session='));
  return raw ? raw.split(';')[0] : null;
}

async function login(email, pass) {
  const response = await request('/api/auth/login', { method: 'POST', body: { email, pass } });
  assert.equal(response.status, 200, `login for ${email}`);
  const cookie = sessionCookie(response);
  assert.ok(cookie, 'login sets a session cookie');
  return { cookie };
}

before(async () => {
  if (!hasDatabase) return;
  db = await createTestDatabase();
  const port = await freePort();
  const separator = process.env.DATABASE_URL.includes('?') ? '&' : '?';
  const dsn = `${process.env.DATABASE_URL}${separator}options=${encodeURIComponent(`-c search_path=${db.schema}`)}`;
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: dsn,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      ALLOW_REGISTRATION: 'true',
      PUBLIC_URL: 'http://127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
  base = `http://127.0.0.1:${port}`;
  await waitForHealth(base);

  owner.cookie = sessionCookie(await request('/api/auth/register', {
    method: 'POST',
    body: { email: 'owner@api.test', pass: 'owner-password-1', orgName: 'API Co', currency: 'HKD' },
  }));
  assert.ok(owner.cookie, 'registration signs the owner in');

  for (const [name, role] of [['accountant', 'accountant'], ['viewer', 'viewer']]) {
    const email = `${name}@api.test`;
    const passHash = await hashPassword(`${name}-password-1`);
    const user = (await db.pool.query(
      'INSERT INTO users (email, pass_hash) VALUES ($1, $2) RETURNING id',
      [email, passHash],
    )).rows[0];
    const { rows: orgs } = await db.pool.query('SELECT id FROM orgs ORDER BY created_at LIMIT 1');
    await db.pool.query('INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [orgs[0].id, user.id, role]);
    if (role === 'accountant') accountant.cookie = (await login(email, `${name}-password-1`)).cookie;
    else viewer.cookie = (await login(email, `${name}-password-1`)).cookie;
  }
});

after(async () => {
  if (child) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.on('exit', resolve);
      setTimeout(resolve, 3_000);
    });
  }
  if (db) await db.close();
});

async function postEntry(cookie, memo) {
  const { json: accounts } = await request('/api/accounts', { cookie });
  const byCode = new Map(accounts.accounts.map((account) => [account.code, account.id]));
  const response = await request('/api/journal', {
    method: 'POST',
    cookie,
    body: {
      date: '2026-05-01',
      memo,
      lines: [
        { accountId: byCode.get('1010'), side: 'debit', amount: '100.00' },
        { accountId: byCode.get('4000'), side: 'credit', amount: '100.00' },
      ],
    },
  });
  return { response, entry: response.json?.entry };
}

test('an accountant cannot delete a journal entry', { skip }, async () => {
  const { response, entry } = await postEntry(accountant.cookie, 'Accountant entry');
  assert.equal(response.status, 201);
  const refused = await request(`/api/journal/${entry.id}`, { method: 'DELETE', cookie: accountant.cookie });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error.code, 'FORBIDDEN');
  const still = await request(`/api/journal/${entry.id}`, { cookie: owner.cookie });
  assert.equal(still.status, 200, 'the entry survives a refused delete');

  const { rows } = await db.pool.query(
    "SELECT count(*)::int AS n FROM audit_log WHERE action = 'journal_entry.deleted' AND entity_id = $1",
    [entry.id],
  );
  assert.equal(rows[0].n, 0);
});

test('a viewer cannot delete a journal entry either', { skip }, async () => {
  const { entry } = await postEntry(owner.cookie, 'Viewer target');
  const refused = await request(`/api/journal/${entry.id}`, { method: 'DELETE', cookie: viewer.cookie });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error.code, 'FORBIDDEN');
  assert.equal((await request(`/api/journal/${entry.id}`, { cookie: viewer.cookie })).status, 200);
  await request(`/api/journal/${entry.id}`, { method: 'DELETE', cookie: owner.cookie });
});

test('the owner deletes an entry and the response names the audit row', { skip }, async () => {
  const { entry } = await postEntry(owner.cookie, 'Owner deletes this');
  const deleted = await request(`/api/journal/${entry.id}`, { method: 'DELETE', cookie: owner.cookie });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.json.deleted, true);
  assert.equal(deleted.json.entryId, entry.id);
  assert.ok(deleted.json.auditId);

  const gone = await request(`/api/journal/${entry.id}`, { cookie: owner.cookie });
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error.code, 'ENTRY_NOT_FOUND');

  const { rows } = await db.pool.query(
    `SELECT actor_id, detail FROM audit_log WHERE id = $1`,
    [deleted.json.auditId],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].detail.entryNo, entry.entryNo);
  assert.equal(rows[0].detail.debitMinor, 10000);
  const { rows: ownerRows } = await db.pool.query('SELECT id FROM users WHERE email = $1', ['owner@api.test']);
  assert.equal(rows[0].actor_id, ownerRows[0].id);
});

test('deleting an unknown entry answers 404', { skip }, async () => {
  const response = await request('/api/journal/00000000-0000-4000-8000-000000000000', {
    method: 'DELETE',
    cookie: owner.cookie,
  });
  assert.equal(response.status, 404);
  assert.equal(response.json.error.code, 'ENTRY_NOT_FOUND');
});

test('a viewer can download the trial balance as CSV', { skip }, async () => {
  await postEntry(owner.cookie, 'CSV entry');
  const response = await request('/api/reports/trial-balance.csv', { cookie: viewer.cookie });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/csv/);
  assert.match(response.headers.get('content-disposition'), /attachment; filename="trial-balance-all\.csv"/);
  assert.equal(response.text.split('\r\n')[0], 'Code,Account,Type,Debit,Credit,Balance');
  assert.match(response.text, /\r\n1010,Bank account,asset,200\.00,0\.00,200\.00\r\n/);
  assert.match(response.text, /\r\nTotal,,,200\.00,200\.00,0\.00\r\n$/);
});

test('the CSV download validates its as-of date', { skip }, async () => {
  const response = await request('/api/reports/trial-balance.csv?asOf=2026-02-30', { cookie: owner.cookie });
  assert.equal(response.status, 400);
  assert.equal(response.json.error.code, 'INVALID_DATE');
});

test('the JSON trial balance carries the organisation currency', { skip }, async () => {
  const response = await request('/api/reports/trial-balance?asOf=2026-05-31', { cookie: accountant.cookie });
  assert.equal(response.status, 200);
  assert.equal(response.json.currency, 'HKD');
  assert.equal(response.json.asOf, '2026-05-31');
  assert.equal(response.json.balanced, true);
});
