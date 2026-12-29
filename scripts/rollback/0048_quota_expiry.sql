-- This rebuild scans existing limits. It never resets a rate limit.
CREATE INDEX limit_expiry ON limits(expires);
