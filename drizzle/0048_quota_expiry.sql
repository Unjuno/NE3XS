-- Read buckets already expire by key in the admission paths. Keep all
-- counters and expiry values. The 900s fallback sweep trades a table scan
-- for one fewer reported D1 write per newly inserted minute bucket.
DROP INDEX limit_expiry;
