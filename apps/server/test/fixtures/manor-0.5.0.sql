-- Written by the released Manor 0.5.0 (schema 28) from made-up chats. Do not edit: it stands for data that is already out there.
CREATE TABLE records (
  ordinal INTEGER PRIMARY KEY,
  collection TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL CHECK(json_valid(value)),
  UNIQUE(collection, key)
);
CREATE TABLE events (
  seq INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(json_valid(payload))
);
CREATE INDEX events_chat_seq ON events(chat_id, seq);
CREATE INDEX events_chat_number ON events(chat_id, CAST(substr(event_id, 5) AS INTEGER));
CREATE TABLE skill_files (
  skill_id TEXT NOT NULL,
  path TEXT NOT NULL,
  bytes BLOB NOT NULL,
  sha256 TEXT NOT NULL,
  mode INTEGER NOT NULL,
  PRIMARY KEY(skill_id, path)
);
CREATE INDEX auth_access ON records(json_extract(value, '$.accessHash')) WHERE collection = 'authSessions';
CREATE INDEX events_chat_event_id ON events(chat_id, event_id);
CREATE TABLE documents (
  chat_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY (chat_id, document_id)
);
CREATE VIRTUAL TABLE message_search USING fts5(
  chat_id UNINDEXED,
  text,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '1 2 3'
);
CREATE TRIGGER message_search_insert AFTER INSERT ON events
WHEN json_extract(new.payload, '$.type') IN ('user_message', 'agent_message')
  AND coalesce(json_extract(new.payload, '$.source'), '') <> 'background_wake'
  AND coalesce(json_extract(new.payload, '$.text'), '') <> ''
BEGIN
  INSERT INTO message_search(rowid, text, chat_id)
    VALUES (new.seq, json_extract(new.payload, '$.text'), new.chat_id);
END;
CREATE TRIGGER message_search_update AFTER UPDATE OF payload ON events
BEGIN
  DELETE FROM message_search WHERE rowid = old.seq;
  INSERT INTO message_search(rowid, text, chat_id)
    SELECT new.seq, json_extract(new.payload, '$.text'), new.chat_id
    WHERE json_extract(new.payload, '$.type') IN ('user_message', 'agent_message')
      AND coalesce(json_extract(new.payload, '$.source'), '') <> 'background_wake'
      AND coalesce(json_extract(new.payload, '$.text'), '') <> '';
END;
CREATE TRIGGER message_search_delete AFTER DELETE ON events
BEGIN
  DELETE FROM message_search WHERE rowid = old.seq;
END;
CREATE TABLE paired_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  paired_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  push_token TEXT
, agent_id TEXT, person_name TEXT) STRICT;
CREATE TABLE canvas_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  project_id TEXT UNIQUE,
  from_project INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE canvas_designs (
  id TEXT PRIMARY KEY,
  chat_id TEXT,
  folder_id TEXT,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  removed_at TEXT,
  head_seq INTEGER
);
CREATE INDEX canvas_designs_chat ON canvas_designs(chat_id);
CREATE INDEX canvas_designs_folder ON canvas_designs(folder_id);
CREATE TABLE canvas_design_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  design_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  frames TEXT NOT NULL,
  body TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  UNIQUE(design_id, turn_id)
);
CREATE TABLE trigger_events (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_key TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  summary_json TEXT NOT NULL,
  status TEXT NOT NULL,
  filter_reason TEXT,
  label TEXT,
  run_at INTEGER,
  UNIQUE (source, source_key)
);
CREATE INDEX trigger_events_status ON trigger_events (source, status);
CREATE TABLE trigger_cursors (
  source TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX idx_records_work_handoff_target
  ON records(json_extract(value, '$.workChatId'), ordinal)
  WHERE collection = 'workHandoffs';
INSERT INTO records(ordinal, collection, key, value) VALUES (1, 'agents', 'sage', '{"color":"#4f8a5b","character":"Plan the week. A good agent asks first.","driver":"claude","model":"claude-opus-5-5","effort":"high","allowedTools":["Agent"],"mcpServers":[],"memoryScope":true,"role":"Planner","description":"","isCos":true,"id":"sage","name":"Sage","skillIds":["writing-for-agents"],"mentionAllowlist":["smith","wren"]}');
INSERT INTO records(ordinal, collection, key, value) VALUES (2, 'agents', 'smith', '{"color":"#4f8a5b","character":"Plan the week. A good agent asks first.","driver":"codex","model":"gpt-5.6-sol","effort":"high","allowedTools":["Agent"],"mcpServers":[],"memoryScope":true,"role":"Engineer","description":"","isCos":false,"id":"smith","name":"Smith"}');
INSERT INTO records(ordinal, collection, key, value) VALUES (3, 'agents', 'wren', '{"color":"#4f8a5b","character":"Plan the week. A good agent asks first.","driver":"claude","model":"claude-opus-5-5","effort":"high","allowedTools":["Agent"],"mcpServers":[],"memoryScope":true,"role":"Session lead","description":"","isCos":false,"id":"wren","name":"Wren","placement":"work"}');
INSERT INTO records(ordinal, collection, key, value) VALUES (4, 'projects', 'a90ca8a8-de7c-4bef-8702-29b8fa3dd1e0', '{"id":"a90ca8a8-de7c-4bef-8702-29b8fa3dd1e0","name":"Garden","icon":"folder","color":"#8A8F98","memoryScope":"project","repoPaths":[]}');
INSERT INTO records(ordinal, collection, key, value) VALUES (5, 'chats', 'f5658c63-289a-42ea-bc82-f5af5965dccb', '{"id":"f5658c63-289a-42ea-bc82-f5af5965dccb","projectId":"a90ca8a8-de7c-4bef-8702-29b8fa3dd1e0","kind":"project","mode":"house","routineId":null,"parentChatId":null,"sideModel":null,"sideEffort":null,"memberIds":[],"lastMessagePreview":null,"title":"New chat","createdAt":1798310108428,"lastMessageAt":1798310108428,"settledAt":null,"archivedAt":null,"agentIds":[],"checkout":{"mode":"current","branch":null}}');
INSERT INTO records(ordinal, collection, key, value) VALUES (6, 'transcriptMetadata', 'f5658c63-289a-42ea-bc82-f5af5965dccb', '{"preview":null,"participants":{},"usage":{},"userImageRefs":[]}');
INSERT INTO records(ordinal, collection, key, value) VALUES (7, 'chats', 'b9845d8c-f4e4-4b59-8452-321e398bad78', '{"id":"b9845d8c-f4e4-4b59-8452-321e398bad78","projectId":null,"kind":"dm","mode":"house","routineId":null,"parentChatId":null,"sideModel":null,"sideEffort":null,"memberIds":["sage"],"lastMessagePreview":null,"title":"New chat","createdAt":1798310108429,"lastMessageAt":1798310108441,"settledAt":null,"archivedAt":null,"agentIds":[],"checkout":{"mode":"current","branch":null}}');
INSERT INTO records(ordinal, collection, key, value) VALUES (8, 'transcriptMetadata', 'b9845d8c-f4e4-4b59-8452-321e398bad78', '{"preview":"And the tulips?","participants":{"sage":1798310108441},"usage":{"sage":{"inputTokens":1200,"outputTokens":300,"cacheReadTokens":0,"cacheCreationTokens":0}},"userImageRefs":[],"fromUser":true}');
INSERT INTO records(ordinal, collection, key, value) VALUES (9, 'chats', '3ac0d9f7-bc86-490b-98b0-c04a510ee480', '{"id":"3ac0d9f7-bc86-490b-98b0-c04a510ee480","projectId":null,"kind":"dm","mode":"house","routineId":null,"parentChatId":null,"sideModel":null,"sideEffort":null,"memberIds":["smith"],"lastMessagePreview":null,"title":"New chat","createdAt":1798310108430,"lastMessageAt":1798310108430,"settledAt":null,"archivedAt":null,"agentIds":[],"checkout":{"mode":"current","branch":null}}');
INSERT INTO records(ordinal, collection, key, value) VALUES (10, 'transcriptMetadata', '3ac0d9f7-bc86-490b-98b0-c04a510ee480', '{"preview":null,"participants":{},"usage":{},"userImageRefs":[]}');
INSERT INTO records(ordinal, collection, key, value) VALUES (11, 'usageRuns', '["b9845d8c-f4e4-4b59-8452-321e398bad78","t1","sage"]', '{"chatId":"b9845d8c-f4e4-4b59-8452-321e398bad78","agentId":"sage","at":1798310108432,"inputTokens":1200,"outputTokens":300,"costUsd":null,"reported":true,"driver":"claude","split":null}');
INSERT INTO records(ordinal, collection, key, value) VALUES (12, 'chats', '153680b2-3c5d-4871-b756-230206266e1e', '{"id":"153680b2-3c5d-4871-b756-230206266e1e","projectId":null,"kind":"pair","mode":"house","routineId":null,"parentChatId":null,"sideModel":null,"sideEffort":null,"memberIds":["sage","smith"],"lastMessagePreview":null,"title":"New chat","createdAt":1798310108433,"lastMessageAt":1798310108433,"settledAt":null,"archivedAt":null,"agentIds":[],"checkout":{"mode":"current","branch":null}}');
INSERT INTO records(ordinal, collection, key, value) VALUES (13, 'transcriptMetadata', '153680b2-3c5d-4871-b756-230206266e1e', '{"preview":"Bulbs in October.","participants":{"smith":1798310108433},"usage":{},"userImageRefs":[],"fromUser":false}');
INSERT INTO records(ordinal, collection, key, value) VALUES (14, 'workHandoffs', '31c79ad3-e506-4b4d-a2fb-4a1ebd0113b5', '{"id":"31c79ad3-e506-4b4d-a2fb-4a1ebd0113b5","sourceChatId":"b9845d8c-f4e4-4b59-8452-321e398bad78","sourceTurnId":"t3","assignmentKey":"shed","task":"Paint it green.","authorAgentId":"sage","workChatId":"7aca99b6-2aa4-4ac6-be01-7a8b82e549f9","projectId":"a90ca8a8-de7c-4bef-8702-29b8fa3dd1e0","projectName":"Garden","title":"Paint the shed","leadAgentId":"sage","leadAgentName":"Sage","firstExecutor":{"agentId":"wren","agentName":"Wren"},"supportingAgentIds":["wren"],"supportingAgentNames":["Wren"],"state":"active","result":null,"resultAt":null,"version":1,"createdAt":1798310108435,"acceptedAt":1798310108437}');
INSERT INTO records(ordinal, collection, key, value) VALUES (15, 'chats', '7aca99b6-2aa4-4ac6-be01-7a8b82e549f9', '{"id":"7aca99b6-2aa4-4ac6-be01-7a8b82e549f9","projectId":"a90ca8a8-de7c-4bef-8702-29b8fa3dd1e0","kind":"project","mode":"house","routineId":null,"parentChatId":null,"sideModel":null,"sideEffort":null,"memberIds":[],"lastMessagePreview":null,"title":"Paint the shed","createdAt":1798310108436,"lastMessageAt":1798310108436,"settledAt":null,"archivedAt":null,"agentIds":[],"checkout":{"mode":"current","branch":null}}');
INSERT INTO records(ordinal, collection, key, value) VALUES (16, 'transcriptMetadata', '7aca99b6-2aa4-4ac6-be01-7a8b82e549f9', '{"preview":"Paint it green.","participants":{},"usage":{},"userImageRefs":[]}');
INSERT INTO records(ordinal, collection, key, value) VALUES (17, 'routines', 'dcdcb7d5-9a41-450f-8ee2-655ec7c7bf5a', '{"id":"dcdcb7d5-9a41-450f-8ee2-655ec7c7bf5a","projectId":null,"chatId":"b9845d8c-f4e4-4b59-8452-321e398bad78","agentId":"sage","name":"Morning plan","description":"","prompt":"Plan my day with the agent","cron":"0 8 * * *","timezone":"Europe/Amsterdam","enabled":true,"notify":"always","model":null,"effort":null,"nextRunAt":1798354800000,"runAt":null,"lateUntil":null,"action":"run","endState":null,"endedAt":null,"lastRunAt":null,"lastSkippedAt":null,"consecutiveFailures":0,"disabledReason":null,"runningSince":null,"lastContextTokens":null,"unreadRunIds":[],"createdAt":1798310108446}');
INSERT INTO records(ordinal, collection, key, value) VALUES (18, 'pins', 'b9845d8c-f4e4-4b59-8452-321e398bad78::sage', '{"driver":"claude","model":"claude-opus-5-5","effort":"high"}');
INSERT INTO records(ordinal, collection, key, value) VALUES (19, 'sessions', 'b9845d8c-f4e4-4b59-8452-321e398bad78::sage::', '{"sessionId":"cli-session-1"}');
INSERT INTO records(ordinal, collection, key, value) VALUES (20, 'settings', 'house', '{"autoSettleDays":2,"archiveRetentionDays":10,"attachmentRetentionDays":7,"backupRetentionDays":14,"memoryDir":null,"memoryDirChosen":false,"knowledgeDir":null,"knowledgeDirChosen":false,"noteAiModel":"claude-sonnet-5-5","noteAiEffort":"medium","mailDraftModel":null,"mailDraftEffort":null,"chatTitleModel":null,"chatTitleEffort":null,"mailWatch":{"on":false,"days":[1,2,3,4,5],"from":"08:00","until":"19:00","timezone":"Europe/Amsterdam","important":[],"blocked":[],"description":"Job applications and recruiters, invoices and payments, deliveries, appointments, real people waiting for a reply, government and healthcare, and alerts that something is going wrong.","reportAgentId":"sage"},"disabledModels":[],"keepAwake":"off","browserSearchEngine":"google","dictationModel":"whisper-turbo","dictationLanguage":"auto","dictationMicrophone":"","simulator":false,"simulatorDevices":null,"notchStatus":false,"lightTheme":"manor","darkTheme":"manor"}');
INSERT INTO records(ordinal, collection, key, value) VALUES (21, 'usageContinuations', '["b9845d8c-f4e4-4b59-8452-321e398bad78","sage"]', '{"id":"uc","chatId":"b9845d8c-f4e4-4b59-8452-321e398bad78","agentId":"sage","turnId":"t1","dueAt":4102444800000}');
INSERT INTO records(ordinal, collection, key, value) VALUES (22, 'migration', 'fresh', '{"at":1}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (1, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000001', '{"type":"user_message","text":"Ask the agent about message_agent and \"agentId\" in agent_message.","mentions":["sage"],"id":"evt_000001","ts":1798310108430}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (2, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000002', '{"type":"reasoning","turnId":"t1","agentId":"sage","text":"Which agent knows bulbs?","id":"evt_000002","ts":1798310108431}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (3, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000003', '{"type":"tool_use","turnId":"t1","agentId":"sage","toolCallId":"c1","tool":"mcp__manor__message_agent","subject":"Smith","detail":"{\"agentId\":\"smith\"}","id":"evt_000003","ts":1798310108431}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (4, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000004', '{"type":"tool_result","turnId":"t1","agentId":"sage","toolCallId":"c1","tool":"mcp__manor__message_agent","outcome":"success","output":"agent_relay sent","id":"evt_000004","ts":1798310108431}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (5, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000005', '{"type":"tool_use","turnId":"t1","agentId":"sage","toolCallId":"c2","tool":"Agent","subject":"Read the plan","agentType":"Explore","id":"evt_000005","ts":1798310108432}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (6, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000006', '{"type":"agent_message","turnId":"t1","agentId":"sage","text":"The agent said: {\"type\":\"agent_message\",\"agentId\":\"x\"}. Zinnias in May.","id":"evt_000006","ts":1798310108432}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (7, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000007', '{"type":"turn_result","turnId":"t1","agentId":"sage","driver":"claude","model":"claude-opus-5-5","outcome":"success","durationMs":1200,"usage":{"inputTokens":1200,"outputTokens":300,"cacheReadTokens":0,"cacheCreationTokens":0},"id":"evt_000007","ts":1798310108432}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (8, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000008', '{"type":"user_message","text":"And the tulips?","mentions":["sage"],"replyTo":{"turnId":"t1","agentId":"sage","text":"Zinnias in May."},"quotes":[{"kind":"message","eventId":"evt_000006","text":"Zinnias","agentId":"sage"},{"kind":"message","eventId":"evt_000001","text":"Ask the agent"}],"id":"evt_000008","ts":1798310108432}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (9, '153680b2-3c5d-4871-b756-230206266e1e', 'evt_000001', '{"type":"user_message","text":"From Sage: which agent?","mentions":["smith"],"source":"agent_relay","authorAgentId":"sage","id":"evt_000001","ts":1798310108433}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (10, '153680b2-3c5d-4871-b756-230206266e1e', 'evt_000002', '{"type":"agent_message","turnId":"t2","agentId":"smith","text":"Bulbs in October.","id":"evt_000002","ts":1798310108433}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (11, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000009', '{"type":"agent_relay","turnId":"t1","agentId":"sage","peerAgentId":"smith","relayId":"r1","phase":"sent","preview":"Which agent?","pairChatId":"153680b2-3c5d-4871-b756-230206266e1e","id":"evt_000009","ts":1798310108433}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (12, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000010', '{"type":"system_note","kind":"info","text":"Session “Paint the shed” awaits acceptance in Garden.","workHandoffId":"31c79ad3-e506-4b4d-a2fb-4a1ebd0113b5","workHandoffPhase":"created","workHandoffVersion":1,"id":"evt_000010","ts":1798310108435}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (13, '7aca99b6-2aa4-4ac6-be01-7a8b82e549f9', 'evt_000001', '{"type":"user_message","text":"Paint it green.","mentions":[],"source":"work_handoff","workHandoffId":"31c79ad3-e506-4b4d-a2fb-4a1ebd0113b5","workSourceChatId":"b9845d8c-f4e4-4b59-8452-321e398bad78","workAuthorAgentId":"sage","workAuthorAgentName":"Sage","workFirstExecutorAgentId":"wren","workSupportingAgentIds":["wren"],"workTargetLeadId":"sage","id":"evt_000001","ts":1798310108436}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (14, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000011', '{"type":"system_note","kind":"info","text":"Updated its notes","agentId":"sage","projectFileWrite":{"file":"notes.md","action":"add","line":"The agent keeps \"agentId\" lines.","by":"Sage","agentId":"sage"},"id":"evt_000011","ts":1798310108441}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (15, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000012', '{"type":"system_note","kind":"info","text":"Sent on","sessionForward":{"sessionChatId":"s1","title":"Shed","turnId":"t1","agentId":"sage"},"id":"evt_000012","ts":1798310108441}');
INSERT INTO events(seq, chat_id, event_id, payload) VALUES (16, 'b9845d8c-f4e4-4b59-8452-321e398bad78', 'evt_000013', '{"type":"system_note","kind":"info","text":"A question","sessionQuestion":{"sessionChatId":"s1","requestId":"q1","agentId":"wren","title":"Shed","questions":[{"id":"agent","header":"Agent","question":"Which agent?","options":[{"label":"Sage","description":"The agent"},{"label":"Smith","description":"The other"}]}]},"id":"evt_000013","ts":1798310108441}');
INSERT INTO paired_devices(id, name, secret_hash, paired_at, last_seen_at, push_token, agent_id, person_name) VALUES ('phone', 'Phone', 'hash', 1, NULL, NULL, 'sage', 'Kim');
INSERT INTO paired_devices(id, name, secret_hash, paired_at, last_seen_at, push_token, agent_id, person_name) VALUES ('tablet', 'Tablet', 'hash2', 2, NULL, NULL, NULL, NULL);
INSERT INTO canvas_designs(id, chat_id, folder_id, title, created_at, removed_at, head_seq) VALUES ('d1', 'b9845d8c-f4e4-4b59-8452-321e398bad78', NULL, 'Agent card', '2026-12-26T18:35:08.447Z', NULL, NULL);
INSERT INTO canvas_design_revisions(seq, design_id, turn_id, agent_id, frames, body, saved_at) VALUES (1, 'd1', 't1', 'sage', '[{"id":"f","title":"Card","x":0,"y":0,"width":300,"height":200}]', '{"frames":[{"id":"f","title":"Card","x":0,"y":0,"width":300,"height":200,"style":"","tree":{"roots":[],"layers":{}}}]}', '2026-12-26T18:35:08.447Z');
PRAGMA user_version = 28;
