-- Searches that found nothing, for 14 days: only the text, when and from where. They never leave this database.
CREATE TABLE search_misses (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('app', 'bb')),
  at TEXT NOT NULL
) STRICT;
CREATE INDEX search_misses_at ON search_misses (at);
