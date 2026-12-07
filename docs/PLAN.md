# dowi-books-community — plan

Status: M0 complete, M1 complete (pull request open). Last updated 2026-12-07.

## 1. What this is

A self-hosted double-entry accounting and bookkeeping application. Small teams,
freelancers and accountants run it on their own hardware; the data never leaves
their server. AGPL-3.0-only, minimal dependencies, Node 22 and PostgreSQL.

Product non-goals for 1.0: payroll, inventory costing, multi-currency
consolidation, bank API feeds, tax filing. Those may arrive later behind clear
interfaces; none of them shape the core schema.

## 2. Architecture

```
public/            vanilla web UI (no build step)
server.mjs         node:http router: JSON API + static files
lib/ledger.mjs     pure double-entry rules (no I/O)
lib/money.mjs      integer minor units, no floating point
lib/accounts.mjs   chart of accounts
lib/journal.mjs    posting, listing, trial balance (SQL)
lib/auth.mjs       scrypt passwords, sessions, roles
lib/db.mjs         pg pool, migration runner, transactions
db/migrations/     numbered SQL, applied once, in order
tests/             node:test; database tests run in a throwaway schema
```

Decisions that matter:

1. **Money is integer minor units** (`bigint` in PostgreSQL, safe integers in JS).
   Decimal strings are parsed and rejected if they would need rounding. No floats
   anywhere on the write path.
2. **The balance rule is enforced twice**: `validateEntry()` before SQL, and a
   deferred constraint trigger in PostgreSQL that fires at COMMIT. A script that
   writes around the API still cannot store an unbalanced entry.
3. **Double-entry, immutable postings**: entries are created or deleted, not
   edited. Corrections are reversing entries, which is what auditors expect.
4. **Tenant column everywhere**: every business table carries `org_id`, and every
   query filters on it. No row is reachable without an organisation.
5. **One runtime dependency** (`pg`). Node built-ins cover HTTP, crypto, tests and
   static files, so self-hosting needs `npm ci` and nothing else.

## 3. Data model (M1)

| Table | Purpose |
|---|---|
| `orgs` | tenant, base currency |
| `users` | email, scrypt hash, display name |
| `memberships` | `(org, user, role)` with role in owner / accountant / viewer |
| `sessions` | hashed session tokens with expiry |
| `accounts` | chart of accounts, unique `(org, code)`, type drives normal balance |
| `journal_entries` | header: date, memo, currency, reference, sequential `entry_no` per org |
| `journal_lines` | one row per posting: account, side, amount_minor |
| `audit_log` | append-only record of state changes |

M2 adds `contacts`, `invoices`, `invoice_lines`, `bills`, `bill_lines`,
`payments`, `payment_allocations`, `credit_notes`. M3 adds `bank_accounts`,
`bank_transactions`, `reconciliation_matches`, `tax_rates`.

## 4. Milestones

### M0 — scaffold (done 2026-12-07)

Acceptance: repository builds, `npm test` passes, CI green on a public repo,
`docs/PLAN.md` committed, Docker Compose stack starts.

Delivered: project layout, migrations, ledger core, auth, JSON API, web UI,
CI with PostgreSQL 17, Dockerfile, compose stack, seed script, README.

### M1 — ledger core (done 2026-12-07)

Scope: chart of accounts CRUD, journal posting with balance enforcement, trial
balance, opening balances, entry deletion restricted to owners with an audit trail.

Acceptance criteria:

- [x] Balanced entry is accepted and persisted with sequential `entry_no`.
- [x] Unbalanced entry is rejected before insert, and by the database trigger.
- [x] Trial balance totals debit = credit and nets each account correctly.
- [x] Accounts with no activity still appear in the trial balance.
- [x] Entries are isolated per organisation.
- [x] Idempotent posting via `clientRef` for imports.
- [x] Account deactivation refuses new postings but keeps history.
- [x] Entry deletion allowed to owner only, written to `audit_log`.
- [x] CSV export of the trial balance.

Delivered: owner-only audited deletion (the audit row keeps the removed header and
totals), account deactivation that hides an account from the posting picker while
its history stays in every report, and a CSV trial balance download. The deferred
trigger was corrected so a whole-entry delete commits, while a partial line delete
is still refused.

### M2 — invoicing and bills

Scope: contacts (customer/supplier), invoices with lines and tax rates, bills,
payments, payment allocation, credit notes. Each document posts its own journal
entry through the same ledger core: no separate posting logic.

Acceptance criteria:

- Invoice totals recomputed server-side from lines; client-sent totals ignored.
- Issuing an invoice posts debit AR / credit revenue (+ tax liability).
- Payment posts debit bank / credit AR and allocates to one or more invoices.
- Credit note reverses an invoice, partially or fully, and cannot exceed it.
- Aged receivables and aged payables reports reconcile to the ledger.
- Every document is numbered sequentially per organisation and per type.

### M3 — bank reconciliation and reports

Scope: bank statement CSV import (configurable column mapping), candidate
matching (exact amount + date window, then fuzzy), manual match/unmatch,
reconciliation state, and the reporting set: P&L, balance sheet, cash flow,
tax summary.

Acceptance criteria:

- Import is idempotent: re-uploading the same statement creates no duplicates.
- Matched transactions cannot be edited without unmatching first.
- P&L and balance sheet derive from the ledger, never from document tables.
- Balance sheet balances to the cent; cash flow ties to bank movements.
- Tax summary uses configurable rates with effective dates.

### M4 — multi-tenancy, roles, UI

Scope: organisation switcher, invitations, roles enforced on every route,
session management, audit log viewer, and a complete functional UI for all of
M1–M3. No design system; clarity over polish.

Acceptance criteria:

- A viewer cannot mutate anything, by API or UI.
- An accountant can post and reconcile but cannot manage members or delete entries.
- Cross-organisation access returns 404, not 403 (no existence leak).
- Every write appends to `audit_log` with actor and organisation.
- Sign-up can be closed with `ALLOW_REGISTRATION=false` after the first owner.

## 5. API surface (current)

| Method | Path | Notes |
|---|---|---|
| GET | `/healthz` | liveness + version |
| POST | `/api/auth/register` | first organisation + owner |
| POST | `/api/auth/login` / `/api/auth/logout` | cookie session |
| GET | `/api/me` | user, active org, role |
| GET/POST | `/api/accounts` | chart of accounts |
| PATCH | `/api/accounts/:id` | rename, deactivate |
| GET/POST | `/api/journal` | list, post |
| GET/DELETE | `/api/journal/:id` | read, delete |
| GET | `/api/reports/trial-balance?asOf=` | trial balance |
| GET | `/api/summary` | dashboard totals |

Conventions: JSON in and out, amounts in minor units, errors as
`{error:{code,message,details?}}`, camelCase fields.

## 6. Testing strategy

`node:test`, no third-party test runner. Pure ledger rules are tested without a
database; repository tests create a throwaway PostgreSQL schema per run, migrate
it, and drop it afterwards, so a developer's database is never touched. CI runs
the full suite against PostgreSQL 17 and also builds the Docker image.

Target coverage for M2: every document type has a test that asserts its journal
entry, not just its own totals.

## 7. Risks and open questions

1. **Multi-currency**: M1 restricts entries to the organisation base currency.
   Real customers will need FX; the plan is a rate table and per-entry currency
   with a base-currency posting, added in M3 without changing existing rows.
2. **Immutability vs corrections**: deletion is allowed until M2. From M2 onward
   the preferred correction is a reversing entry; deletion becomes owner-only.
3. **Concurrency**: entry numbering serialises on the organisation row. Fine for
   small teams; if throughput matters, replace with a per-org sequence.
4. **VAT/GST schemes**: tax summary is a report, not a filing. Jurisdiction packs
   (HK, UK, SG) are a later conversation.

## 8. Milestone workflow

One branch and one pull request per milestone. `npm test` must be green and CI
must pass before merge. Each milestone ends with a short report: what shipped,
how it was verified, what is blocked, what needs a decision.
