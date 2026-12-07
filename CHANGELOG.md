# Changelog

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
