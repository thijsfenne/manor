-- A chat's listing now says when its last turn failed or was stopped (`ended` in its
-- transcript metadata), so a project thread can mark that Session. Rows written before
-- that are filled in by `recordTurnEndings` in sqliteDatabase.ts, which needs the same
-- rule the store uses.

PRAGMA user_version = 29;
