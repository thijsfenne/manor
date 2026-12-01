-- A design is a file on an endless canvas that holds one or more frames (screens). It is
-- versioned as a whole: a revision's `body` is JSON text `{ "frames": [...] }`, each frame
-- `{ id, title, x, y, width, height, style, tree }`, and `frames` repeats the frames without
-- `style` and `tree`, so the lists never read a body. A design keeps at most one revision per
-- turn and only its newest few; `head_seq` names the shown one after an Undo.
-- A design sits in at most one folder. A project with a thread has its own folder, which
-- follows the project's name (`project_id`); `from_project` marks a folder whose project was
-- removed, which goes once it is empty. The user's own folders carry neither.
CREATE TABLE IF NOT EXISTS canvas_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  project_id TEXT UNIQUE,
  from_project INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS canvas_designs (
  id TEXT PRIMARY KEY,
  chat_id TEXT,
  folder_id TEXT,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  removed_at TEXT,
  head_seq INTEGER
);
CREATE INDEX IF NOT EXISTS canvas_designs_chat ON canvas_designs(chat_id);
CREATE INDEX IF NOT EXISTS canvas_designs_folder ON canvas_designs(folder_id);

CREATE TABLE IF NOT EXISTS canvas_design_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  design_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  frames TEXT NOT NULL,
  body TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  UNIQUE(design_id, turn_id)
);

-- Every frame becomes a design of one frame under the same id, named as the frame's current
-- revision is, in the order the frames were made.
INSERT OR IGNORE INTO canvas_designs(id, chat_id, folder_id, title, created_at, removed_at, head_seq)
  SELECT f.id, f.chat_id, NULL,
    COALESCE((SELECT r.title FROM canvas_revisions r
      WHERE r.seq = COALESCE(f.head_seq, (SELECT MAX(seq) FROM canvas_revisions WHERE frame_id = f.id))), 'Untitled'),
    f.created_at, f.removed_at, f.head_seq
  FROM canvas_frames f ORDER BY f.rowid;

-- Each revision keeps its `seq`, so `head_seq` still names the version the user stepped back
-- to. The one frame keeps the frame's id, so a layer quote from before still finds it. A body
-- that never read keeps a frame without layers, which reads as unreadable, as it did.
INSERT OR IGNORE INTO canvas_design_revisions(seq, design_id, turn_id, agent_id, frames, body, saved_at)
  SELECT seq, frame_id, turn_id, agent_id,
    json_array(json_object('id', frame_id, 'title', title, 'x', 0, 'y', 0, 'width', width, 'height', height)),
    json_object('frames', json_array(json_object(
      'id', frame_id, 'title', title, 'x', 0, 'y', 0, 'width', width, 'height', height,
      'style', CASE WHEN json_valid(body) THEN COALESCE(json_extract(body, '$.style'), '') ELSE '' END,
      'tree', CASE WHEN json_valid(body) THEN json_extract(body, '$.tree') ELSE NULL END))),
    saved_at
  FROM canvas_revisions ORDER BY seq;

-- A frame made in a project's chat lands in that project's folder, as a new design does. The
-- folders are made here, as the store makes them for a project with a thread at every start.
INSERT OR IGNORE INTO canvas_folders(id, name, project_id, created_at)
  SELECT lower(hex(randomblob(16))), json_extract(value, '$.name'), key, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM records WHERE collection = 'projects' AND json_extract(value, '$.threadChatId') IS NOT NULL;

UPDATE canvas_designs SET folder_id = (
  SELECT f.id FROM records c JOIN canvas_folders f ON f.project_id = json_extract(c.value, '$.projectId')
  WHERE c.collection = 'chats' AND c.key = canvas_designs.chat_id)
WHERE folder_id IS NULL AND id IN (SELECT id FROM canvas_frames);

DROP TABLE canvas_revisions;
DROP TABLE canvas_frames;

PRAGMA user_version = 22;
