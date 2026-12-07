# Contributing

1. Fork the repository and create a branch: `feat/journal-export`.
2. `npm install`, then start PostgreSQL and set `DATABASE_URL`.
3. `npm run migrate && npm test` must pass before you open a pull request.
4. Keep the dependency list small. Node built-ins first, `pg` for PostgreSQL,
   and justify anything else in the pull request.
5. One milestone per pull request. No unrelated refactors.
6. Never commit `.env`, credentials, or generated build output.

## Licence

Contributions are accepted under AGPL-3.0-only, the licence of this project.
By opening a pull request you confirm you have the right to contribute the code.
