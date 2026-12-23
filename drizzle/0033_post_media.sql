CREATE TABLE post_media(
 token TEXT PRIMARY KEY, u TEXT NOT NULL, post TEXT UNIQUE, p TEXT,
 kinds TEXT NOT NULL, secret TEXT, expires INTEGER NOT NULL,
 CHECK(length(kinds) BETWEEN 1 AND 5 AND kinds NOT GLOB '*[^ia]*')
);
--> statement-breakpoint
CREATE INDEX media_owner ON post_media(u);
--> statement-breakpoint
CREATE INDEX media_thread ON post_media(p);
--> statement-breakpoint
CREATE INDEX media_expiry ON post_media(expires);
