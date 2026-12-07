# Changelog

## 0.2.0 — 2026-12-07

- M1 ledger core: account deactivation refuses new postings while history stays in
  the trial balance; entries can be deleted by an owner only, with an `audit_log`
  row that records the removed header and totals; trial balance downloads as CSV.
- Fixed the deferred balance trigger so deleting a whole entry is possible. It
  still rejects removing or editing one line of a live entry.
- Trial balance validates `asOf` and reports the organisation currency.
- `ENTRY_NOT_FOUND` and `ACCOUNT_NOT_FOUND` now answer `404` instead of `400`.
- 46 tests: ledger rules, journal database behaviour, the CSV writer, the auth
  helpers and an end-to-end HTTP suite that runs a real server against a
  throwaway schema.

## 0.1.0 — 2026-12-07

- Initial public scaffold: Node 22 + PostgreSQL, `pg` as the only runtime dependency.
- Double-entry ledger core: chart of accounts, journal entries with mandatory
  balance validation, trial balance report.
- Database-level balance enforcement through a deferred constraint trigger.
- Organisation, user, membership role and session tables (multi-tenant foundations).
- JSON API for auth, accounts, journal entries, summary and trial balance.
- Functional web UI: sign in, chart of accounts, post entries, journal, trial balance.
- Docker Compose stack (app + PostgreSQL + Caddy), migrations, seed script.
- Test suite with `node:test`; CI runs it against PostgreSQL 17.
