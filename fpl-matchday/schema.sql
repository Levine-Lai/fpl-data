CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  invitation_hash TEXT NOT NULL UNIQUE,
  deleted_at INTEGER,
  wrapped_draft_key TEXT,
  credential_context TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS login_limits (
  ip_hash TEXT NOT NULL,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, window)
);

CREATE TABLE IF NOT EXISTS game_rules (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  text TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1)
);

CREATE TABLE IF NOT EXISTS collection_roster (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  source_at INTEGER NOT NULL,
  roster TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY,
  event INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  release_round INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  snapshot_at INTEGER NOT NULL,
  members TEXT,
  results TEXT,
  result_at INTEGER,
  final INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS submissions (
  round_id TEXT NOT NULL REFERENCES rounds(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  ciphertext TEXT NOT NULL,
  receipt TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  private_draft TEXT,
  player_name TEXT,
  pick_count INTEGER CHECK (pick_count IS NULL OR pick_count >= 0),
  PRIMARY KEY (round_id, user_id)
);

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
  excluded INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0, 1)),
  origin_league_id INTEGER REFERENCES leagues(id),
  PRIMARY KEY (league_id, round_id, user_id)
);
CREATE INDEX IF NOT EXISTS league_submissions_by_user ON league_submissions(user_id, round_id);
