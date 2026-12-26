-- Manor's standing agents are called bots, in the code and in what it stores. `sqliteDatabase.ts`
-- renames the keys inside the stored JSON and the two columns first, in this transaction,
-- because SQL alone cannot tell Manor's own keys from text a user or a model wrote.
-- The message index is left as it is: no message text changes and every `seq` stays.
UPDATE records SET collection = 'bots' WHERE collection = 'agents';

DROP TRIGGER IF EXISTS message_search_insert;
CREATE TRIGGER message_search_insert AFTER INSERT ON events
WHEN json_extract(new.payload, '$.type') IN ('user_message', 'bot_message')
  AND coalesce(json_extract(new.payload, '$.source'), '') <> 'background_wake'
  AND coalesce(json_extract(new.payload, '$.text'), '') <> ''
BEGIN
  INSERT INTO message_search(rowid, text, chat_id)
    VALUES (new.seq, json_extract(new.payload, '$.text'), new.chat_id);
END;

DROP TRIGGER IF EXISTS message_search_update;
CREATE TRIGGER message_search_update AFTER UPDATE OF payload ON events
BEGIN
  DELETE FROM message_search WHERE rowid = old.seq;
  INSERT INTO message_search(rowid, text, chat_id)
    SELECT new.seq, json_extract(new.payload, '$.text'), new.chat_id
    WHERE json_extract(new.payload, '$.type') IN ('user_message', 'bot_message')
      AND coalesce(json_extract(new.payload, '$.source'), '') <> 'background_wake'
      AND coalesce(json_extract(new.payload, '$.text'), '') <> '';
END;

PRAGMA user_version = 31;
