-- Only governs negative, data-free socket hints. No ordinary seen renewal
-- invalidates a group. The first proof requires seen>0, so a transition into
-- presence cannot affect any slot that passed it. Resetting presence can.
-- INSERT covers REPLACE even when SQLite suppresses its implicit DELETE.
-- Publish the key last. On rollback remove it BEFORE any trigger, forcing
-- new and in-flight groups back onto the complete membership query.
CREATE TRIGGER quiet_users_insert AFTER INSERT ON users BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER quiet_users_delete AFTER DELETE ON users BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER quiet_users_update AFTER UPDATE ON users WHEN
 OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR
 OLD.active IS NOT NEW.active OR OLD.mode IS NOT NEW.mode OR
 OLD.stream_rev IS NOT NEW.stream_rev OR OLD.lang IS NOT NEW.lang OR
 OLD.tags IS NOT NEW.tags OR OLD.cap IS NOT NEW.cap OR
 (OLD.seen>0 AND (NEW.seen>0) IS NOT 1) BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER quiet_sessions_insert AFTER INSERT ON sessions BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER quiet_sessions_update AFTER UPDATE ON sessions BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER quiet_sessions_delete AFTER DELETE ON sessions BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER quiet_events_insert AFTER INSERT ON user_events BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER quiet_events_update AFTER UPDATE ON user_events BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER quiet_events_delete AFTER DELETE ON user_events BEGIN
 UPDATE config SET v='q:'||hex(randomblob(16)) WHERE k='quiet_epoch';
END;
--> statement-breakpoint
INSERT INTO config(k,v) VALUES('quiet_epoch','q:'||hex(randomblob(16)));
