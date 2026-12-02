-- Things that happened outside Manor and may start work, recorded once each. The mail
-- watch writes one row per new Inbox message; `source_key` is the provider's own id for
-- it (Gmail's X-GM-MSGID, else the RFC Message-ID), so a second check, a restart or a
-- second server on this file never records the same message twice. `summary_json` holds
-- headers only, never a body. `status` walks pending → (held →) processing → filtered,
-- dispatched or failed; `run_at` is when processing took the row, so a row a dead server
-- left in processing is taken again later.
CREATE TABLE IF NOT EXISTS trigger_events (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_key TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  summary_json TEXT NOT NULL,
  status TEXT NOT NULL,
  filter_reason TEXT,
  label TEXT,
  run_at INTEGER,
  UNIQUE (source, source_key)
);
CREATE INDEX IF NOT EXISTS trigger_events_status ON trigger_events (source, status);

-- Where each source's check left off, as the source's own JSON (the mail watch keeps
-- the Inbox's UIDVALIDITY, the highest uid it has seen and when it last looked).
CREATE TABLE IF NOT EXISTS trigger_cursors (
  source TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

PRAGMA user_version = 23;
