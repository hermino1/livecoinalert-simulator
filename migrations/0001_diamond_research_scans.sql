CREATE TABLE diamond_research_scans (
  checked_at TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  changes TEXT NOT NULL CHECK (json_valid(changes))
);
--> statement-breakpoint
ALTER TABLE diamond_research ADD COLUMN token_mint TEXT;
--> statement-breakpoint
ALTER TABLE diamond_research ADD COLUMN creator_address TEXT;
