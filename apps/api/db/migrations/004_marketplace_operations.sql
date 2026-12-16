ALTER TABLE sellers
  ADD COLUMN commission_rate NUMERIC(5,2) NOT NULL DEFAULT 10.00
    CHECK (commission_rate >= 0 AND commission_rate < 100);

CREATE TABLE order_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  user_id UUID NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 1000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'resolved', 'rejected')),
  resolution_note TEXT,
  resolved_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_order_disputes_user ON order_disputes(user_id, created_at DESC);
CREATE INDEX idx_order_disputes_status ON order_disputes(status, created_at DESC);
