-- Disable the shortcut first, including in-flight groups.
DELETE FROM config WHERE k='quiet_epoch';
--> statement-breakpoint
DROP TRIGGER quiet_users_insert;
--> statement-breakpoint
DROP TRIGGER quiet_users_delete;
--> statement-breakpoint
DROP TRIGGER quiet_users_update;
--> statement-breakpoint
DROP TRIGGER quiet_sessions_insert;
--> statement-breakpoint
DROP TRIGGER quiet_sessions_update;
--> statement-breakpoint
DROP TRIGGER quiet_sessions_delete;
--> statement-breakpoint
DROP TRIGGER quiet_events_insert;
--> statement-breakpoint
DROP TRIGGER quiet_events_update;
--> statement-breakpoint
DROP TRIGGER quiet_events_delete;
