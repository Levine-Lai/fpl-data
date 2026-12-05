ALTER TABLE submissions ADD COLUMN pick_count INTEGER CHECK (pick_count IS NULL OR pick_count >= 0);
