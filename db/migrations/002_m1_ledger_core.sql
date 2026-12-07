-- 002_m1_ledger_core: allow a whole journal entry to be deleted.
--
-- The balance trigger is DEFERRABLE INITIALLY DEFERRED: it runs at COMMIT. When an
-- entry is deleted, its lines are gone by then, so the sums are zero and the old
-- function rejected the delete as "no postings". Deleting an entry is a supported
-- operation (owner-only, recorded in audit_log); deleting or editing a single line
-- of an entry that still exists must stay impossible. Hence the early return.
--
-- Everything else in the function is unchanged: debits must equal credits.

CREATE OR REPLACE FUNCTION journal_entry_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  deb bigint;
  cred bigint;
BEGIN
  target := COALESCE(NEW.entry_id, OLD.entry_id);
  IF NOT EXISTS (SELECT 1 FROM journal_entries WHERE id = target) THEN
    RETURN NULL;
  END IF;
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

-- The audit viewer (M4) lists one entity's history; keep that lookup cheap.
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON audit_log (org_id, entity, entity_id);
