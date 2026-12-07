# Dowi Books Community

Self-hosted double-entry accounting and bookkeeping. Node 22, PostgreSQL, one
runtime dependency (`pg`), no build step for the web UI.

Licence: **AGPL-3.0-only**. Your books live on your server, not ours.

## What works today (0.2.0)

- Double-entry ledger with a chart of accounts, journal entries and trial balance.
- Every entry must balance. Unbalanced entries are rejected in the API *and* by a
  deferred PostgreSQL trigger, so no code path can commit one.
- Accounts can be deactivated: they disappear from the posting picker, new lines
  that reference them are refused, and their history stays in every report.
- Journal entries can be deleted by the owner only, and the deletion is written to
  `audit_log` with the removed entry number, memo and totals.
- Trial balance downloads as CSV (RFC 4180, totals row) for the accountant's
  spreadsheet.
- Multi-tenant foundations: organisations, users, owner / accountant / viewer roles,
  cookie sessions with scrypt-hashed passwords.
- JSON API plus a functional web UI: sign in, add accounts, post entries, read the
  journal and trial balance, download the CSV.
- Docker Compose stack with PostgreSQL and Caddy, migrations, demo seed data.

Invoicing, bills, bank reconciliation and the remaining reports are the next
milestones; see [docs/PLAN.md](docs/PLAN.md).

## Quick start (Docker)

```bash
git clone https://github.com/dayellahk/dowi-books-community.git
cd dowi-books-community
npm run setup                 # writes .env with a generated database password
docker compose up -d --build
```

Open <http://localhost:3000>, choose **Create organisation**, and you are the owner
of a fresh chart of accounts. For a real domain, set `SITE_HOST=books.example.com`
and `PUBLIC_URL=https://books.example.com` in `.env`, point DNS at the host, and
Compose's Caddy obtains the certificate.

Optional demo data (one organisation, five entries, demo login `demo@example.com`):

```bash
docker compose exec app node scripts/seed.mjs
```

## Run without Docker

Requirements: Node >= 22.13 and PostgreSQL >= 14 (17 recommended).

```bash
npm install
createdb dowi_books
cp .env.example .env                  # set DATABASE_URL and PUBLIC_URL
npm run migrate
npm start                             # http://localhost:3000
```

`npm test` runs the full suite. Database tests need `DATABASE_URL` and create a
throwaway schema, so they never touch your data.

## API example

```bash
# register: creates the organisation, its owner and the default chart
curl -s -c cookies.txt -X POST http://localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.com","pass":"correct-horse-battery","orgName":"Acme Ltd","currency":"HKD"}'

# post a balanced journal entry: debit AR 1,250, credit sales 1,250
curl -s -b cookies.txt -X POST http://localhost:3000/api/journal \
  -H 'Content-Type: application/json' \
  -d '{"date":"2026-01-15","memo":"Invoice 001","lines":[
        {"accountId":"<1100 account id>","side":"debit","amount":"1250.00"},
        {"accountId":"<4000 account id>","side":"credit","amount":"1250.00"}]}'

# an unbalanced entry is refused: 400 UNBALANCED_ENTRY
curl -s -b cookies.txt -X POST http://localhost:3000/api/journal \
  -H 'Content-Type: application/json' \
  -d '{"date":"2026-01-16","lines":[
        {"accountId":"<1100>","side":"debit","amount":"100.00"},
        {"accountId":"<4000>","side":"credit","amount":"99.00"}]}'

# the trial balance as a CSV download (any role, including viewer)
curl -s -b cookies.txt 'http://localhost:3000/api/reports/trial-balance.csv' -o trial-balance.csv
```

Full endpoint list: [docs/API.md](docs/API.md). Install notes and backups:
[docs/INSTALL.md](docs/INSTALL.md).

## How the balance rule is enforced

1. `lib/ledger.mjs` validates dates, currencies, accounts and amounts, then requires
   `sum(debits) === sum(credits)`. A mismatch throws `UNBALANCED_ENTRY` before any SQL.
2. `journal_lines_balanced` is a `DEFERRABLE INITIALLY DEFERRED` constraint trigger.
   It re-sums both sides at COMMIT. Direct SQL that bypasses the API still fails.
   Deleting a whole entry is the one case it skips, because the entry no longer
   exists at COMMIT; deleting or editing a single line of a live entry is refused.

Money is stored as integer minor units in `bigint`; the code never uses floating
point, and amounts that would need rounding are rejected instead of adjusted.

## Project layout

```
server.mjs        HTTP router (node:http) + static UI
lib/ledger.mjs    pure double-entry rules
lib/money.mjs     integer minor units
lib/journal.mjs   posting, listing, trial balance (SQL)
lib/accounts.mjs  chart of accounts
lib/auth.mjs      scrypt, sessions, roles
lib/db.mjs        pool, migrations, transactions
db/migrations/    numbered SQL
public/           web UI, no build step
tests/            node:test suite
docs/             plan, install, API
```

## Roadmap

| Milestone | Scope | State |
|---|---|---|
| M0 | scaffold, CI, Docker | done |
| M1 | ledger core, trial balance, CSV export | done |
| M2 | contacts, invoices, bills, payments, credit notes | planned |
| M3 | bank CSV import, reconciliation, P&L, balance sheet, cash flow, tax | planned |
| M4 | multi-tenant UI, invitations, roles, audit viewer | planned |

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Report
vulnerabilities privately, not in a public issue.

## Licence

AGPL-3.0-only. If you run a modified version as a network service, you must offer
its source to your users. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
