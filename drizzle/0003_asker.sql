CREATE TABLE asker_icons (
  owner TEXT PRIMARY KEY REFERENCES users(id),
  icon INTEGER NOT NULL CHECK(typeof(icon)='integer' AND icon BETWEEN 1 AND 8)
);
