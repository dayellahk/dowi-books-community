-- 001_init: organisations, people, membership roles, sessions, chart of accounts,
-- journal entries and lines. Amounts are integer minor units (bigint). The deferred
-- trigger at the bottom enforces the balance rule inside PostgreSQL as well as in
-- lib/ledger.mjs, so no code path can commit an unbalanced journal entry.

-- gen_random_uuid() is core since PostgreSQL 13; no extension is required.
CREATE TABLE orgs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  base_currency char(3) NOT NULL DEFAULT 'HKD' CHECK (base_currency ~ '^[A-Z]{3}$'),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  pass_hash     text NOT NULL,
  display_name  text CHECK (display_name IS NULL OR length(display_name) <= 120),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE memberships (
  org_id     uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('owner', 'accountant', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id     uuid REFERENCES orgs(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE accounts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  code       text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  type       text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, code)
);

CREATE TABLE journal_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  entry_no    integer NOT NULL CHECK (entry_no > 0),
  entry_date  date NOT NULL,
  memo        text NOT NULL DEFAULT '' CHECK (length(memo) <= 500),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reference   text CHECK (reference IS NULL OR length(reference) <= 120),
  client_ref  text,
  source      text NOT NULL DEFAULT 'manual',
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, entry_no),
  UNIQUE (org_id, client_ref)
);
CREATE INDEX journal_entries_org_date_idx ON journal_entries (org_id, entry_date);

CREATE TABLE journal_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id     uuid NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  org_id       uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  line_no      integer NOT NULL CHECK (line_no > 0),
  account_id   uuid NOT NULL REFERENCES accounts(id),
  side         text NOT NULL CHECK (side IN ('debit', 'credit')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  description  text CHECK (description IS NULL OR length(description) <= 500),
  UNIQUE (entry_id, line_no)
);
CREATE INDEX journal_lines_entry_idx ON journal_lines (entry_id);
CREATE INDEX journal_lines_account_idx ON journal_lines (org_id, account_id);

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  org_id     uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  actor_id   uuid REFERENCES users(id),
  action     text NOT NULL,
  entity     text NOT NULL,
  entity_id  text,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_org_time_idx ON audit_log (org_id, created_at DESC);

-- Fires at COMMIT, so a multi-line entry can be inserted row by row and is still
-- rejected when the two sides differ.
CREATE OR REPLACE FUNCTION journal_entry_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  deb bigint;
  cred bigint;
BEGIN
  target := COALESCE(NEW.entry_id, OLD.entry_id);
  SELECT COALESCE(SUM(amount_minor) FILTER (WHERE side = 'debit'), 0),
         COALESCE(SUM(amount_minor) FILTER (WHERE side = 'credit'), 0)
    INTO deb, cred
    FROM journal_lines
   WHERE entry_id = target;
  IF deb = 0 OR cred = 0 THEN
    RAISE EXCEPTION 'journal entry % has no postings on one side (debit %, credit %)', target, deb, cred
      USING ERRCODE = 'check_violation';
  END IF;
  IF deb <> cred THEN
    RAISE EXCEPTION 'journal entry % is unbalanced (debit %, credit %)', target, deb, cred
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT OR UPDATE OR DELETE ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_balanced();
