-- A frame the user makes from the Design door belongs to no chat, so `chat_id` may be NULL.
-- SQLite cannot drop NOT NULL from a column: the table is built again in the same row
-- order, which keeps the order frames were made in.
CREATE TABLE canvas_frames_next (
  id TEXT PRIMARY KEY,
  chat_id TEXT,
  created_at TEXT NOT NULL,
  removed_at TEXT,
  head_seq INTEGER
);
INSERT INTO canvas_frames_next(id, chat_id, created_at, removed_at, head_seq)
  SELECT id, chat_id, created_at, removed_at, head_seq FROM canvas_frames ORDER BY rowid;
DROP TABLE canvas_frames;
ALTER TABLE canvas_frames_next RENAME TO canvas_frames;
CREATE INDEX IF NOT EXISTS canvas_frames_chat ON canvas_frames(chat_id);

PRAGMA user_version = 21;
