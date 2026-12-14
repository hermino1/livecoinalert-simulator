CREATE TABLE diamond_research (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  source TEXT NOT NULL,
  checked_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE diamond_research_review (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  checked_at TEXT NOT NULL
);
