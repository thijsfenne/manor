-- A paired device can be limited to one agent: it then reaches only that agent's DM.
-- `agent_id` is null for a device with the run of the house. `person_name` names who
-- uses a limited device, so the agent knows a message from it is not from the owner.
-- The columns are added by `addDeviceScope` in `sqliteDatabase.ts`, because SQLite has
-- no ADD COLUMN IF NOT EXISTS and every migration must be safe to run again.

PRAGMA user_version = 24;
