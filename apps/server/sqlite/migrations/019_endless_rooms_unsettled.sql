-- A dm and a group are endless threads and never settle. A chat stamped settled before
-- that rule existed (2026-08-12) kept its stamp, which still silenced its phone pushes,
-- its question notices and its background wakes. This clears those stamps. The server
-- refuses a new one, and the idle sweep never stamps a dm or a group.
UPDATE records SET value = json_set(value, '$.settledAt', NULL)
WHERE collection = 'chats'
  AND json_extract(value, '$.kind') IN ('dm', 'group')
  AND json_extract(value, '$.settledAt') IS NOT NULL;

PRAGMA user_version = 19;
