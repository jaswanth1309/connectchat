CREATE INDEX active_users ON users(last_seen) WHERE last_seen IS NOT NULL;
