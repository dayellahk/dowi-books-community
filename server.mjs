// HTTP entry point: JSON API plus the static web UI in public/.
// Node built-ins only; PostgreSQL access goes through lib/db.mjs.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPool, withTransaction } from './lib/db.mjs';
import {
  AuthError, WRITE_ROLES, SESSION_COOKIE, createSession, destroySession, hashPassword,
  normalizeEmail, parseCookies, readSession, requireRole, sessionCookie, clearedSessionCookie, verifyPassword,
} from './lib/auth.mjs';
import { HttpError, securityHeaders, sendError, sendJSON, readJSON } from './lib/http.mjs';
import { createAccount, listAccounts, seedDefaultChart, updateAccount } from './lib/accounts.mjs';
import { ENTRY_DELETE_ROLES, deleteJournalEntry, getJournalEntry, listJournalEntries, postJournalEntry, trialBalanceReport } from './lib/journal.mjs';
import { trialBalanceCsv, trialBalanceFilename } from './lib/reports.mjs';
import { LedgerError } from './lib/ledger.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const VERSION = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const SECURE_COOKIES = /^https:/i.test(process.env.PUBLIC_URL || '');
const ALLOW_REGISTRATION = process.env.ALLOW_REGISTRATION !== 'false';
const pool = createPool();

// --- helpers -----------------------------------------------------------------

const routes = [];
function route(method, pattern, handler, options = {}) {
  routes.push({ method, pattern, handler, roles: options.roles || null, public: Boolean(options.public) });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

async function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const target = path.resolve(PUBLIC_DIR, relative);
  if (!target.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'NOT_FOUND', 'Not found');
  let file;
  try {
    file = await fs.readFile(target);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', 'Not found');
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(target)] || 'application/octet-stream',
    'Cache-Control': target.endsWith('.html') ? 'no-store' : 'public, max-age=300',
  });
  res.end(req.method === 'HEAD' ? undefined : file);
}

function clientIP(req) {
  return req.socket.remoteAddress || 'unknown';
}

const attempts = new Map();
function rateLimit(req, bucket, limit) {
  const key = `${clientIP(req)}|${bucket}`;
  const now = Date.now();
  let entry = attempts.get(key);
  if (!entry || now - entry.start > 60_000) {
    entry = { start: now, count: 0 };
    attempts.set(key, entry);
  }
  entry.count += 1;
  if (attempts.size > 10_000) {
    for (const [name, value] of attempts) if (now - value.start > 60_000) attempts.delete(name);
  }
  if (entry.count > limit) throw new HttpError(429, 'RATE_LIMITED', 'Too many requests, slow down');
}

function sessionToken(req) {
  return parseCookies(req.headers.cookie || '').get(SESSION_COOKIE) || null;
}

function cookie(res, value) {
  res.setHeader('Set-Cookie', value);
}

function orgSummary(org) {
  return { id: org.id, name: org.name, baseCurrency: String(org.base_currency).trim() };
}

// --- routes ------------------------------------------------------------------

route('GET', /^\/healthz$/, async ({ res }) => {
  const { rows } = await pool.query('SELECT 1 AS ok');
  sendJSON(res, 200, { ok: rows[0].ok === 1, version: VERSION, time: new Date().toISOString() });
}, { public: true });

route('POST', /^\/api\/auth\/register$/, async ({ req, res, body }) => {
  rateLimit(req, 'auth', 20);
  if (!ALLOW_REGISTRATION) throw new HttpError(403, 'REGISTRATION_DISABLED', 'Registration is disabled on this instance');
  const email = normalizeEmail(body.email);
  const passHash = await hashPassword(body.pass);
  const orgName = String(body.orgName || '').trim();
  if (!orgName || orgName.length > 120) throw new HttpError(400, 'INVALID_ORG_NAME', 'Organisation name is required');
  const currency = String(body.currency || 'HKD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, 'INVALID_CURRENCY', 'Currency must be an ISO 4217 code');
  const displayName = body.displayName ? String(body.displayName).trim().slice(0, 120) : null;

  const result = await withTransaction(pool, async (client) => {
    const exists = await client.query('SELECT 1 FROM users WHERE lower(email) = $1', [email]);
    if (exists.rowCount) throw new HttpError(409, 'EMAIL_IN_USE', 'That email is already registered');
    const { rows: userRows } = await client.query(
      'INSERT INTO users (email, pass_hash, display_name) VALUES ($1, $2, $3) RETURNING id, email, display_name',
      [email, passHash, displayName],
    );
    const user = userRows[0];
    const { rows: orgRows } = await client.query(
      'INSERT INTO orgs (name, base_currency) VALUES ($1, $2) RETURNING id, name, base_currency',
      [orgName, currency],
    );
    const org = orgRows[0];
    await client.query('INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [org.id, user.id, 'owner']);
    await seedDefaultChart(client, org.id);
    const session = await createSession(client, { userId: user.id, orgId: org.id });
    return { user, org, session };
  });

  cookie(res, sessionCookie(result.session.token, { secure: SECURE_COOKIES }));
  sendJSON(res, 201, {
    user: { id: result.user.id, email: result.user.email, displayName: result.user.display_name, role: 'owner' },
    org: orgSummary(result.org),
  });
}, { public: true });

route('POST', /^\/api\/auth\/login$/, async ({ req, res, body }) => {
  rateLimit(req, 'auth', 20);
  const email = String(body.email || '').trim().toLowerCase();
  const { rows } = await pool.query('SELECT id, email, display_name, pass_hash FROM users WHERE lower(email) = $1', [email]);
  const user = rows[0];
  const ok = user ? await verifyPassword(body.pass, user.pass_hash) : false;
  if (!ok) throw new AuthError('INVALID_CREDENTIALS', 'Email or password is incorrect', 401);
  const { rows: memberships } = await pool.query(
    'SELECT org_id, role FROM memberships WHERE user_id = $1 ORDER BY created_at LIMIT 1',
    [user.id],
  );
  const membership = memberships[0];
  if (!membership) throw new AuthError('NO_ORGANISATION', 'This user does not belong to an organisation', 403);
  const session = await createSession(pool, { userId: user.id, orgId: membership.org_id });
  cookie(res, sessionCookie(session.token, { secure: SECURE_COOKIES }));
  sendJSON(res, 200, { user: { id: user.id, email: user.email, displayName: user.display_name, role: membership.role } });
}, { public: true });

route('POST', /^\/api\/auth\/logout$/, async ({ req, res }) => {
  await destroySession(pool, sessionToken(req));
  cookie(res, clearedSessionCookie());
  sendJSON(res, 200, { ok: true });
}, { public: true });

route('GET', /^\/api\/me$/, async ({ res, session, user }) => {
  const { rows } = await pool.query('SELECT id, name, base_currency FROM orgs WHERE id = $1', [session.orgId]);
  const { rows: orgs } = await pool.query(
    `SELECT o.id, o.name, o.base_currency, m.role
       FROM memberships m JOIN orgs o ON o.id = m.org_id
      WHERE m.user_id = $1 ORDER BY o.created_at`,
    [session.userId],
  );
  sendJSON(res, 200, {
    user: { id: user.id, email: session.email, displayName: session.displayName, role: session.role },
    org: rows[0] ? orgSummary(rows[0]) : null,
    organisations: orgs.map((row) => ({ ...orgSummary(row), role: row.role })),
  });
});

route('GET', /^\/api\/accounts$/, async ({ res, session, url }) => {
  const includeInactive = url.searchParams.get('includeInactive') === 'true';
  sendJSON(res, 200, { accounts: await listAccounts(pool, session.orgId, { includeInactive }) });
});

route('POST', /^\/api\/accounts$/, async ({ res, session, body }) => {
  requireRole(session, WRITE_ROLES);
  const account = await createAccount(pool, session.orgId, body);
  sendJSON(res, 201, { account });
}, { roles: WRITE_ROLES });

route('PATCH', /^\/api\/accounts\/(?<id>[0-9a-f-]{36})$/, async ({ res, session, body, params }) => {
  requireRole(session, WRITE_ROLES);
  sendJSON(res, 200, { account: await updateAccount(pool, session.orgId, params.id, body) });
}, { roles: WRITE_ROLES });

route('GET', /^\/api\/journal$/, async ({ res, session, url }) => {
  const entries = await listJournalEntries(pool, session.orgId, {
    limit: url.searchParams.get('limit'),
    offset: url.searchParams.get('offset'),
    from: url.searchParams.get('from'),
    to: url.searchParams.get('to'),
  });
  sendJSON(res, 200, { entries });
});

route('POST', /^\/api\/journal$/, async ({ res, session, body }) => {
  requireRole(session, WRITE_ROLES);
  const result = await postJournalEntry(pool, {
    orgId: session.orgId,
    userId: session.userId,
    entry: body,
    clientRef: body.clientRef || null,
  });
  sendJSON(res, result.created ? 201 : 200, { entry: result.entry, created: result.created });
}, { roles: WRITE_ROLES });

route('GET', /^\/api\/journal\/(?<id>[0-9a-f-]{36})$/, async ({ res, session, params }) => {
  sendJSON(res, 200, { entry: await getJournalEntry(pool, session.orgId, params.id) });
});

// Deleting a posted entry is destructive, so it is owner-only. The audit row is
// written in the same transaction as the delete; it keeps the numbers that were
// removed even though the entry itself is gone.
route('DELETE', /^\/api\/journal\/(?<id>[0-9a-f-]{36})$/, async ({ res, session, params }) => {
  const result = await deleteJournalEntry(pool, { orgId: session.orgId, entryId: params.id, actorId: session.userId });
  sendJSON(res, 200, { deleted: true, entryId: result.id, entryNo: result.entryNo, auditId: result.auditId });
}, { roles: ENTRY_DELETE_ROLES });

route('GET', /^\/api\/reports\/trial-balance$/, async ({ res, session, url }) => {
  sendJSON(res, 200, await trialBalanceReport(pool, session.orgId, { asOf: url.searchParams.get('asOf') }));
});

// Any signed-in role may read reports, so viewers can download them too.
route('GET', /^\/api\/reports\/trial-balance\.csv$/, async ({ res, session, url }) => {
  const report = await trialBalanceReport(pool, session.orgId, { asOf: url.searchParams.get('asOf') });
  const body = trialBalanceCsv(report, { currency: report.currency });
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${trialBalanceFilename(report.asOf)}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
});

route('GET', /^\/api\/summary$/, async ({ res, session }) => {
  const trial = await trialBalanceReport(pool, session.orgId, {});
  const { rows } = await pool.query('SELECT count(*)::int AS entries FROM journal_entries WHERE org_id = $1', [session.orgId]);
  const totals = { income: 0, expense: 0, assets: 0, liabilities: 0, equity: 0 };
  const bucket = { asset: 'assets', liability: 'liabilities', equity: 'equity', income: 'income', expense: 'expense' };
  for (const row of trial.rows) {
    const natural = row.type === 'income' || row.type === 'liability' || row.type === 'equity'
      ? row.creditMinor - row.debitMinor
      : row.debitMinor - row.creditMinor;
    const key = bucket[row.type];
    if (key) totals[key] += natural;
  }
  sendJSON(res, 200, {
    entries: rows[0].entries,
    accounts: trial.rows.length,
    balanced: trial.balanced,
    totalsMinor: totals,
  });
});

// --- server ------------------------------------------------------------------

async function handle(req, res) {
  securityHeaders(res);
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/') && pathname !== '/healthz') {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    return serveStatic(req, res, pathname);
  }

  const match = routes.find((candidate) => candidate.method === req.method && candidate.pattern.exec(pathname));
  if (!match) throw new HttpError(404, 'NOT_FOUND', `No route for ${req.method} ${pathname}`);
  const params = match.pattern.exec(pathname)?.groups || {};

  let session = null;
  let user = null;
  if (!match.public) {
    session = await readSession(pool, sessionToken(req));
    if (!session) throw new AuthError('UNAUTHENTICATED', 'Sign in required', 401);
    user = { id: session.userId, email: session.email };
  }
  if (match.roles) requireRole(session, match.roles);

  const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJSON(req) : {};
  await match.handler({ req, res, url, params, body, session, user });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (error instanceof LedgerError) {
      let status = 400;
      if (error.code === 'DUPLICATE_ACCOUNT_CODE' || error.code === 'DUPLICATE_CLIENT_REF') status = 409;
      else if (error.code.endsWith('_NOT_FOUND')) status = 404;
      sendError(res, { status, code: error.code, message: error.message, details: error.details });
      return;
    }
    sendError(res, error);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[dowi-books] ${VERSION} listening on http://${HOST}:${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    server.close();
    await pool.end().catch(() => {});
    process.exit(0);
  });
}
