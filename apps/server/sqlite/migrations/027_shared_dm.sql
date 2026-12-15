-- A DM that a limited phone opened is written in by two people (`shared` on the chat). New
-- ones are marked when the phone connects; this marks the ones a limited phone already
-- wrote in, found by the sender 025 put on its messages.
UPDATE records SET value = json_set(value, '$.shared', json('true'))
WHERE collection = 'chats'
  AND json_extract(value, '$.kind') = 'dm'
  AND EXISTS (SELECT 1 FROM events WHERE events.chat_id = records.key
    AND json_extract(events.payload, '$.type') = 'user_message'
    AND json_extract(events.payload, '$.sender.guest') = 1);

PRAGMA user_version = 27;
