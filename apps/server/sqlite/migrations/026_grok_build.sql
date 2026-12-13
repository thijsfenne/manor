-- Cursor became Grok Build: Manor runs both as `grok`, and `moveCursorToGrok` in
-- `sqliteDatabase.ts` moves what chats, agents and settings saved. A Cursor session id
-- means nothing to the Grok CLI, so those sessions go and the next turn gets the
-- transcript instead. A side chat's session goes the same way, while its model still
-- says where it ran. The limits history is dropped because it was another account's.

DELETE FROM records WHERE collection = 'sideSessions' AND key IN (
  SELECT key FROM records WHERE collection = 'chats' AND json_extract(value, '$.sideModel') LIKE 'cursor-%');
DELETE FROM records WHERE collection = 'sessions' AND (key LIKE '%::cursor' OR json_extract(value, '$.driver') = 'cursor');
DELETE FROM records WHERE collection = 'providerUsageHistory' AND key = 'cursor';

PRAGMA user_version = 26;
