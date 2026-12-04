ALTER TABLE submissions ADD COLUMN player_name TEXT;

UPDATE submissions
SET player_name = (SELECT username FROM users WHERE users.id = submissions.user_id AND deleted_at IS NULL)
WHERE player_name IS NULL;
