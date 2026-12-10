CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  invitation_hash TEXT NOT NULL UNIQUE,
  deleted_at INTEGER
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
