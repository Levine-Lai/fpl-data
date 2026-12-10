CREATE TABLE IF NOT EXISTS leagues (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  code TEXT NOT NULL UNIQUE,
  capacity INTEGER CHECK (capacity IS NULL OR capacity > 0),
  created_at INTEGER NOT NULL,
  migration_round TEXT REFERENCES rounds(id)
);

CREATE TABLE IF NOT EXISTS league_members (
  league_id INTEGER NOT NULL REFERENCES leagues(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (league_id, user_id)
);
CREATE INDEX IF NOT EXISTS league_members_by_user ON league_members(user_id, league_id);

CREATE TABLE IF NOT EXISTS league_rounds (
  league_id INTEGER NOT NULL REFERENCES leagues(id),
  round_id TEXT NOT NULL REFERENCES rounds(id),
  members TEXT,
  results TEXT,
  result_at INTEGER,
  final INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (league_id, round_id)
);
CREATE INDEX IF NOT EXISTS league_rounds_by_round ON league_rounds(round_id, final);

CREATE TABLE IF NOT EXISTS league_submissions (
  league_id INTEGER NOT NULL REFERENCES leagues(id),
  round_id TEXT NOT NULL REFERENCES rounds(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  ciphertext TEXT NOT NULL,
  receipt TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  private_draft TEXT,
  player_name TEXT,
  pick_count INTEGER CHECK (pick_count IS NULL OR pick_count >= 0),
  legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0, 1)),
  PRIMARY KEY (league_id, round_id, user_id)
);
CREATE INDEX IF NOT EXISTS league_submissions_by_user ON league_submissions(user_id, round_id);
