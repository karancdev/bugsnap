CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free' CHECK(plan IN ('free', 'pro')),
  stripe_customer_id TEXT UNIQUE,
  stripe_subscription_id TEXT,
  created_at TEXT NOT NULL
);
-- NULL keeps existing rows owned by the owner (admin key) account with their per-project plan.
ALTER TABLE projects ADD COLUMN user_id TEXT;
CREATE INDEX projects_user ON projects(user_id);
