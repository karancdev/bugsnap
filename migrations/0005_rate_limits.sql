-- Fixed-window counters for sign-in and sign-up limits, shared by every Worker isolate.
-- Keys are hashed, so no raw IP address or email is stored. Expired rows are pruned on write.
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
