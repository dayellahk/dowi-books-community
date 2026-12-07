# JSON API

Base path `/api`. Requests and responses are JSON; amounts are integer minor
units (`125000` means 1,250.00) and are also accepted as decimal strings on input
(`"1250.00"`). Errors use the shape:

```json
{ "error": { "code": "UNBALANCED_ENTRY", "message": "Debits 10000 do not equal credits 9900", "details": { "difference": 100 } } }
```

Authentication uses the `dowi_books_session` cookie set by register/login.
Roles: `owner` and `accountant` may write, `viewer` may only read.

## Auth

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/api/auth/register` | `email`, `pass`, `orgName`, `currency?`, `displayName?` | creates org + owner + default chart |
| POST | `/api/auth/login` | `email`, `pass` | sets session cookie |
| POST | `/api/auth/logout` | – | clears session |
| GET | `/api/me` | – | user, active org, role, all organisations |

## Accounts

| Method | Path | Body |
|---|---|---|
| GET | `/api/accounts?includeInactive=true` | – |
| POST | `/api/accounts` | `code`, `name`, `type` |
| PATCH | `/api/accounts/:id` | `name?`, `isActive?` |

`type` is one of `asset`, `liability`, `equity`, `income`, `expense`.

## Journal

| Method | Path | Body |
|---|---|---|
| GET | `/api/journal?from=&to=&limit=&offset=` | – |
| POST | `/api/journal` | `date`, `memo?`, `reference?`, `clientRef?`, `currency?`, `lines[]` |
| GET | `/api/journal/:id` | – |
| DELETE | `/api/journal/:id` | – |

Each line: `accountId`, `side` (`debit` or `credit`), `amount` or `amountMinor`,
optional `description`. At least two lines; debits must equal credits; amounts must
be positive. `clientRef` makes a retry idempotent — the same reference returns the
existing entry with `201`/`200` and `created: false`.

```json
{
  "date": "2026-01-15",
  "memo": "Invoice 001",
  "reference": "INV-001",
  "lines": [
    { "accountId": "…", "side": "debit",  "amount": "1250.00" },
    { "accountId": "…", "side": "credit", "amount": "1250.00" }
  ]
}
```

Error codes: `INVALID_DATE`, `INVALID_CURRENCY`, `INVALID_LINES`, `INVALID_SIDE`,
`INVALID_AMOUNT`, `UNKNOWN_ACCOUNT`, `INACTIVE_ACCOUNT`, `UNBALANCED_ENTRY`,
`UNSUPPORTED_CURRENCY`, `DUPLICATE_CLIENT_REF`.

## Reports

| Method | Path | Notes |
|---|---|---|
| GET | `/api/reports/trial-balance?asOf=YYYY-MM-DD` | rows per account with `debitMinor`, `creditMinor`, `balanceMinor` (debit minus credit), plus totals and `balanced` |
| GET | `/api/summary` | entry count, account count, income / expense / assets / liabilities totals |

## Health

`GET /healthz` → `{ "ok": true, "version": "0.1.0", "time": "…" }`. No auth.
