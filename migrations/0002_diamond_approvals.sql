CREATE TABLE diamond_approvals (
  id TEXT PRIMARY KEY NOT NULL,
  record TEXT NOT NULL CHECK (json_valid(record)),
  approved_at TEXT NOT NULL
);
