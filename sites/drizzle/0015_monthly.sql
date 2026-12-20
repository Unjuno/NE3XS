-- Daily counts summed over a month represent user-days, not unique accounts.
CREATE TABLE owner_monthly(
 month_jst TEXT PRIMARY KEY, active_days INTEGER, responder_days INTEGER,
 two_plus_days INTEGER, three_plus_days INTEGER, questions INTEGER, answered INTEGER,
 within_30s INTEGER, within_60s INTEGER, first_seconds INTEGER, seconds INTEGER, replies INTEGER,
 participation_pct REAL GENERATED ALWAYS AS (round(100.0*responder_days/nullif(active_days,0),1)) VIRTUAL,
 avg_minutes REAL GENERATED ALWAYS AS (round(seconds/60.0/nullif(responder_days,0),2)) VIRTUAL,
 avg_first_s REAL GENERATED ALWAYS AS (round(first_seconds*1.0/nullif(answered,0),1)) VIRTUAL
) WITHOUT ROWID;
