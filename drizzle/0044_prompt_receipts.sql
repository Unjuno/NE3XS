-- Scope duplicate, recipient and budget checks to one question. Do not
-- change any uniqueness constraint, balance rule or historical entry.
CREATE INDEX IF NOT EXISTS prompt_receipts ON movements(p,kind,dst,r) WHERE p IS NOT NULL;
