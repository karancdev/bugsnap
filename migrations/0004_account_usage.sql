-- Monthly report usage per account, so deleting a project never resets an account's monthly count.
CREATE TABLE account_usage (
  user_id TEXT NOT NULL,
  month TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(user_id, month)
);
-- Backfill from the per-project counters of projects that still exist.
INSERT INTO account_usage (user_id, month, count)
  SELECT p.user_id, u.month, SUM(u.count) FROM usage u JOIN projects p ON p.key = u.project_key
  WHERE p.user_id IS NOT NULL GROUP BY p.user_id, u.month;
CREATE TRIGGER count_account_report AFTER INSERT ON reports BEGIN
  INSERT INTO account_usage (user_id, month, count)
  SELECT user_id, substr(NEW.created_at, 1, 7), 1 FROM projects WHERE key = NEW.project_key AND user_id IS NOT NULL
  ON CONFLICT(user_id, month) DO UPDATE SET count = account_usage.count + 1;
END;
