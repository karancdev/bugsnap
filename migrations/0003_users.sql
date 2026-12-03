CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
-- NULL keeps existing rows owned by the owner (admin key) account.
ALTER TABLE projects ADD COLUMN user_id TEXT;
CREATE INDEX projects_user ON projects(user_id);
