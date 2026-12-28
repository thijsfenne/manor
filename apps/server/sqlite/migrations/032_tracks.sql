-- A project's work threads are called Tracks, in the code and in what it stores.
-- `sqliteDatabase.ts` renames the keys inside the stored JSON first, in this transaction.
-- As in `031_bots.sql`, no message text changes, so the message index is left as it is.
UPDATE records SET collection = 'tracks' WHERE collection = 'workThreads';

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

PRAGMA user_version = 32;
