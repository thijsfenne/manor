-- Single-chat lookups (`getChat`, `workHandoffForTarget`, `acceptWorkHandoff`) query
-- `workHandoffs` by `workChatId`. Indexing that expression avoids scanning and parsing
-- every handoff record on each call.
CREATE INDEX IF NOT EXISTS idx_records_work_handoff_target
  ON records(json_extract(value, '$.workChatId'), ordinal)
  WHERE collection = 'workHandoffs';

PRAGMA user_version = 28;
