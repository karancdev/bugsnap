CREATE TABLE projects (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE reports (
  id TEXT PRIMARY KEY, project_key TEXT NOT NULL REFERENCES projects(key),
  status TEXT NOT NULL CHECK(status IN ('open', 'resolved')), created_at TEXT NOT NULL,
  description TEXT NOT NULL, category TEXT NOT NULL, data TEXT NOT NULL, screenshot TEXT
);
CREATE INDEX report_project_date ON reports(project_key, created_at DESC, id DESC);
CREATE INDEX report_project_status_date ON reports(project_key, status, created_at DESC, id DESC);
CREATE TABLE usage (project_key TEXT NOT NULL, month TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(project_key, month));
CREATE TRIGGER count_report AFTER INSERT ON reports BEGIN
  INSERT INTO usage VALUES (NEW.project_key, substr(NEW.created_at, 1, 7), 1)
  ON CONFLICT(project_key, month) DO UPDATE SET count = count + 1;
END;
