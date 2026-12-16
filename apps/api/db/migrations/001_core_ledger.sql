-- FinCore core schema: users, accounts, double-entry ledger, idempotency, audit.
-- All money columns are NUMERIC(20,4). No floating point anywhere.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL UNIQUE,
  full_name     TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer'
                CHECK (role IN ('customer','support_agent','operations_analyst','finance_admin','platform_admin')),
  mfa_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_secret    TEXT,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- An account is a node in the ledger. Balance = credits - debits.
-- 'wallet' accounts belong to customers and may never go negative.
-- 'external' and 'fee' are system accounts; 'external' may go negative
-- because it represents money the simulated outside world holds.
CREATE TABLE accounts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES users(id),
  kind          TEXT NOT NULL CHECK (kind IN ('wallet','external','fee')),
  name          TEXT NOT NULL,
  currency      CHAR(3) NOT NULL DEFAULT 'INR',
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','closed')),
  balance       NUMERIC(20,4) NOT NULL DEFAULT 0,
  version       INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT wallet_non_negative CHECK (kind <> 'wallet' OR balance >= 0),
  CONSTRAINT wallet_has_owner   CHECK (kind <> 'wallet' OR owner_user_id IS NOT NULL)
);
CREATE INDEX idx_accounts_owner ON accounts(owner_user_id);

CREATE TABLE ledger_transactions (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                   TEXT NOT NULL CHECK (kind IN ('transfer','deposit','refund','reversal','fee')),
  state                  TEXT NOT NULL DEFAULT 'completed'
                         CHECK (state IN ('pending','completed','failed','reversed')),
  amount                 NUMERIC(20,4) NOT NULL CHECK (amount > 0),
  currency               CHAR(3) NOT NULL DEFAULT 'INR',
  from_account_id        UUID NOT NULL REFERENCES accounts(id),
  to_account_id          UUID NOT NULL REFERENCES accounts(id),
  reference              TEXT,
  reverses_transaction_id UUID REFERENCES ledger_transactions(id),
  payment_intent_id      UUID,
  created_by             UUID REFERENCES users(id),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT different_accounts CHECK (from_account_id <> to_account_id)
);
CREATE INDEX idx_tx_from ON ledger_transactions(from_account_id, created_at DESC);
CREATE INDEX idx_tx_to   ON ledger_transactions(to_account_id, created_at DESC);
-- A transaction can be reversed at most once.
CREATE UNIQUE INDEX uq_one_reversal ON ledger_transactions(reverses_transaction_id)
  WHERE reverses_transaction_id IS NOT NULL;

CREATE TABLE ledger_entries (
  id             BIGSERIAL PRIMARY KEY,
  transaction_id UUID NOT NULL REFERENCES ledger_transactions(id),
  account_id     UUID NOT NULL REFERENCES accounts(id),
  direction      TEXT NOT NULL CHECK (direction IN ('debit','credit')),
  amount         NUMERIC(20,4) NOT NULL CHECK (amount > 0),
  currency       CHAR(3) NOT NULL DEFAULT 'INR',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_entries_tx      ON ledger_entries(transaction_id);
CREATE INDEX idx_entries_account ON ledger_entries(account_id, id DESC);

-- Ledger entries are immutable: no UPDATE, no DELETE, no TRUNCATE.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: this table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_entries_no_truncate
  BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- A transaction's amount, accounts and kind can never change. Only 'state' may move,
-- and only along allowed edges (pending -> completed|failed, completed -> reversed).
CREATE FUNCTION guard_transaction_update() RETURNS trigger AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.amount <> OLD.amount OR NEW.kind <> OLD.kind
     OR NEW.from_account_id <> OLD.from_account_id OR NEW.to_account_id <> OLD.to_account_id
     OR NEW.currency <> OLD.currency THEN
    RAISE EXCEPTION 'ledger transaction % is immutable except for state', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
       (OLD.state = 'pending'   AND NEW.state IN ('completed','failed')) OR
       (OLD.state = 'completed' AND NEW.state = 'reversed')) THEN
    RAISE EXCEPTION 'illegal state transition % -> %', OLD.state, NEW.state
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_transactions_guard
  BEFORE UPDATE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION guard_transaction_update();
CREATE TRIGGER ledger_transactions_no_delete
  BEFORE DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Double-entry invariant: at COMMIT, the debits of every transaction equal its credits.
-- A deferred constraint trigger lets the engine insert both entries first.
CREATE FUNCTION check_transaction_balanced() RETURNS trigger AS $$
DECLARE
  d NUMERIC(20,4);
  c NUMERIC(20,4);
BEGIN
  SELECT COALESCE(SUM(amount) FILTER (WHERE direction = 'debit'), 0),
         COALESCE(SUM(amount) FILTER (WHERE direction = 'credit'), 0)
    INTO d, c
    FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF d <> c THEN
    RAISE EXCEPTION 'unbalanced ledger transaction %: debits % <> credits %', NEW.transaction_id, d, c
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_transaction_balanced();

-- Idempotency keys are scoped per user. The request hash detects key reuse with a different body.
CREATE TABLE idempotency_keys (
  user_id        UUID NOT NULL REFERENCES users(id),
  key            TEXT NOT NULL,
  request_hash   TEXT NOT NULL,
  transaction_id UUID REFERENCES ledger_transactions(id),
  response       JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- Append-only audit trail.
CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    UUID REFERENCES users(id),
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT,
  metadata    JSONB NOT NULL DEFAULT '{}',
  request_id  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_entity ON audit_log(entity_type, entity_id);
CREATE TRIGGER audit_log_immutable
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
