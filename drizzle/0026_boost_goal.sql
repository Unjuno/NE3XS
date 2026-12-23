-- No row means an existing boost retains both benefits.
CREATE TABLE boost_goal(
 p TEXT PRIMARY KEY REFERENCES prompts(id) ON DELETE CASCADE,
 goal TEXT NOT NULL CHECK(goal IN ('speed','more'))
) WITHOUT ROWID;
