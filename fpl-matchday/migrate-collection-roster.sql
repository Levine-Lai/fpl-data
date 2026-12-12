CREATE TABLE IF NOT EXISTS collection_roster (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  source_at INTEGER NOT NULL,
  roster TEXT NOT NULL
);
