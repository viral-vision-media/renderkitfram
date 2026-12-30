-- renderkitfram D1 Schema v2.1 — remember the GitHub release id per video release so artifact uploads reuse
-- exactly one release even while GitHub's release list is eventually consistent (prevents duplicate drafts).
ALTER TABLE releases ADD COLUMN release_id INTEGER;
ALTER TABLE jobs ADD COLUMN release_id INTEGER;
