# Security policy

Report vulnerabilities privately through GitHub security advisories on
`dayellahk/dowi-books-community`, or by email to the maintainer listed in the
repository profile. Please do not open a public issue first.

## Design notes

- Passwords use scrypt with a per-user salt; only the hash is stored.
- Sessions are random 256-bit tokens; only a SHA-256 hash is stored server-side.
  Cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` when `PUBLIC_URL` is HTTPS.
- Every SQL query is parameterised.
- Journal entries are validated in application code and again by a deferred
  PostgreSQL constraint trigger, so an unbalanced entry cannot be committed.
- Every table that holds client data carries `org_id`; queries always filter on it.
- Set `ALLOW_REGISTRATION=false` after creating your account on a private instance.

## Supported versions

The latest release on the default branch receives security fixes.
