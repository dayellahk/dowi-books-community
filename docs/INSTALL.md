# Install and operate

## 1. Docker Compose (recommended)

```bash
git clone https://github.com/dayellahk/dowi-books-community.git
cd dowi-books-community
npm run setup -- --host=books.example.com
docker compose up -d --build
```

`npm run setup` writes `.env` (mode 0600) with `POSTGRES_*` credentials and the
public URL. It never overwrites an existing file unless you pass `--force`.

The stack has three services:

| Service | Role |
|---|---|
| `db` | PostgreSQL 17, data in the `db-data` volume |
| `app` | Node 22, runs migrations on start, serves :3000 |
| `caddy` | TLS termination on :80/:443, proxies to `app` |

Check it came up: `docker compose ps`, then `curl -fsS http://localhost:3000/healthz`.

## 2. Manually, with your own PostgreSQL

```bash
npm install
cp .env.example .env
# edit .env: DATABASE_URL=postgres://user:pass@host:5432/dowi_books, PUBLIC_URL
npm run migrate
npm start
```

Create the database and role first:

```sql
CREATE ROLE dowi LOGIN PASSWORD '...';
CREATE DATABASE dowi_books OWNER dowi;
```

PostgreSQL 14 or newer is required; 17 is what CI tests. The schema needs no
extensions.

## 3. First account

Open the site and use **Create organisation**. That creates the organisation, your
owner membership and a 26-account default chart. Then set
`ALLOW_REGISTRATION=false` in `.env` and restart to close public sign-up.

## 4. Demo data

```bash
# Docker
docker compose exec app node scripts/seed.mjs
# bare metal
npm run seed
```

Seeds `demo@example.com` / `demo-password-123` (override with `SEED_EMAIL` and
`SEED_PASSWORD`) and five balanced entries. Idempotent: exits if the user exists.

## 5. Backups

Everything lives in PostgreSQL. A logical backup is enough and restores across
versions:

```bash
docker compose exec -T db pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > backup-$(date +%F).sql.gz
# restore
gunzip -c backup-2026-12-07.sql.gz | docker compose exec -T db psql -U "$POSTGRES_USER" "$POSTGRES_DB"
```

Keep backups off the host. Run one before every upgrade; migrations are applied on
start and are not reversed automatically.

## 6. Upgrades

```bash
git pull
docker compose up -d --build     # migrations run inside the app container
```

## 7. Reverse proxy without Caddy

Terminate TLS anywhere and proxy to `app:3000` (or `127.0.0.1:3000`). Set
`PUBLIC_URL` to the HTTPS origin so session cookies are marked `Secure`. Forward
`X-Forwarded-For` if you later enable per-IP rate limits behind a proxy.

## 8. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `/healthz` returns 500 | database unreachable; check `DATABASE_URL` and `docker compose logs db` |
| Migrations fail with permission denied | the database role must own the schema, or be its owner |
| Cookie not stored in production | `PUBLIC_URL` must be `https://...` and the site must be reached over HTTPS |
| `npm test` skips database tests | `DATABASE_URL` is unset; that is expected outside CI |
