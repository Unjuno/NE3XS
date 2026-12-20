CREATE TABLE peer_links (
 id TEXT PRIMARY KEY, r TEXT NOT NULL UNIQUE REFERENCES responses(id) ON DELETE CASCADE,
 src TEXT NOT NULL, dst TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL,
 phase TEXT NOT NULL, sdp TEXT, expires INTEGER NOT NULL,
 CHECK(src<>dst AND bytes BETWEEN 1 AND 10485760 AND length(sdp)<=16384)
);
--> statement-breakpoint
CREATE INDEX peer_expiry ON peer_links(expires);
--> statement-breakpoint
CREATE INDEX peer_src ON peer_links(src,expires);
--> statement-breakpoint
CREATE INDEX peer_dst ON peer_links(dst,expires);
