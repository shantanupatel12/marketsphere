-- Beneficiaries, payment intents (simulated provider), webhook dedupe, disputes, risk alerts, AI usage log.

CREATE TABLE beneficiaries (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id   UUID NOT NULL REFERENCES users(id),
  account_id      UUID NOT NULL REFERENCES accounts(id),
  nickname        TEXT NOT NULL CHECK (length(nickname) BETWEEN 1 AND 80),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_user_id, account_id)
);

CREATE TABLE payment_intents (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        UUID NOT NULL REFERENCES accounts(id),
  created_by        UUID NOT NULL REFERENCES users(id),
  amount            NUMERIC(20,4) NOT NULL CHECK (amount > 0),
  currency          CHAR(3) NOT NULL DEFAULT 'INR',
  status            TEXT NOT NULL DEFAULT 'requires_payment'
                    CHECK (status IN ('requires_payment','succeeded','failed','refunded','partially_refunded')),
  provider_ref      TEXT NOT NULL UNIQUE,
  refunded_amount   NUMERIC(20,4) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  settlement_state  TEXT NOT NULL DEFAULT 'unsettled' CHECK (settlement_state IN ('unsettled','settled','failed')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT refund_not_above_amount CHECK (refunded_amount <= amount)
);

ALTER TABLE ledger_transactions
  ADD CONSTRAINT fk_tx_payment_intent FOREIGN KEY (payment_intent_id) REFERENCES payment_intents(id);

-- Provider event ids are unique: a replayed webhook is detected by this key.
CREATE TABLE webhook_events (
  provider_event_id TEXT PRIMARY KEY,
  event_type        TEXT NOT NULL,
  payload           JSONB NOT NULL,
  outcome           TEXT NOT NULL CHECK (outcome IN ('applied','ignored','failed')),
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE disputes (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES ledger_transactions(id),
  raised_by      UUID NOT NULL REFERENCES users(id),
  reason         TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 1000),
  status         TEXT NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open','investigating','resolved_refund','rejected')),
  resolution_note TEXT,
  resolved_by    UUID REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_open_dispute ON disputes(transaction_id)
  WHERE status IN ('open','investigating');

CREATE TABLE risk_alerts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts(id),
  rule        TEXT NOT NULL,
  detail      TEXT NOT NULL,
  score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewed','dismissed')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- AI assistant request log: metadata only, never prompt secrets or full content.
CREATE TABLE ai_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  provider        TEXT NOT NULL,
  prompt_version  TEXT NOT NULL,
  intent          TEXT NOT NULL,
  outcome         TEXT NOT NULL,
  latency_ms      INTEGER NOT NULL,
  correlation_id  TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Actions proposed by the assistant wait here until a human approves them.
CREATE TABLE ai_proposals (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  action          TEXT NOT NULL,
  arguments       JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','executed')),
  approved_by     UUID REFERENCES users(id),
  idempotency_key TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
