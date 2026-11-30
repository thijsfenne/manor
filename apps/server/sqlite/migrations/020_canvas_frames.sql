-- Design frames an agent draws on the canvas of a chat. A frame's current state is the
-- revision `head_seq` names after the user stepped it back with Undo, else its newest one;
-- a frame keeps at most one revision per turn and only its newest few.
-- Removing a frame stamps `removed_at` and keeps its revisions, so it can come back.
-- Both tables are deleted with their chat.
CREATE TABLE IF NOT EXISTS canvas_frames (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  removed_at TEXT,
  head_seq INTEGER
);
CREATE INDEX IF NOT EXISTS canvas_frames_chat ON canvas_frames(chat_id);

-- `body` is JSON text `{ "style": string, "tree": CanvasLayerTree }`, checked when read.
CREATE TABLE IF NOT EXISTS canvas_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  frame_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  body TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  UNIQUE(frame_id, turn_id)
);

PRAGMA user_version = 20;
