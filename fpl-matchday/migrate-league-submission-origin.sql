ALTER TABLE league_submissions ADD COLUMN origin_league_id INTEGER REFERENCES leagues(id);
