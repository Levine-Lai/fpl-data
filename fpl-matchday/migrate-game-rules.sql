CREATE TABLE IF NOT EXISTS game_rules (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  text TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1)
);
