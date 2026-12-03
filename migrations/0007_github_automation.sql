-- Auto-create a GitHub issue for each new report. The token is write-only through the API and is never returned.
ALTER TABLE projects ADD COLUMN github_repo TEXT;
ALTER TABLE projects ADD COLUMN github_token TEXT;
