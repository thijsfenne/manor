-- A message in a DM that a limited phone shares carries who sent it (`sender`), so both
-- people see whose words are whose. Messages a limited phone wrote before this get their
-- sender from the model-only line in front of them, in `nameGuestMessages` in
-- `sqliteDatabase.ts`. The owner's own earlier messages stay without a name.

PRAGMA user_version = 25;
