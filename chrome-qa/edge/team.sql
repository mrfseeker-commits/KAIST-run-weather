CREATE TABLE ym_team (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision TEXT NOT NULL,
  metadata TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE ym_used (
  identifier TEXT PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE ym_cipher (
  kind TEXT NOT NULL CHECK (kind IN ('device','proposal')),
  id TEXT NOT NULL,
  part INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (kind, id, part)
);
--> statement-breakpoint
CREATE TABLE ym_decision (
  kind TEXT NOT NULL CHECK (kind IN ('request','lease')),
  id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
);
--> statement-breakpoint
CREATE INDEX ym_decision_clock ON ym_decision (at);
