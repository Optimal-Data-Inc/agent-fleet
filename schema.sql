-- ~/.fleet/fleet.db: shared by the fleet CLI (Python sqlite3) and the dashboard server (node:sqlite).
-- Both apply this file on every open, so every statement must be idempotent.
CREATE TABLE IF NOT EXISTS profiles (
  name TEXT PRIMARY KEY,
  tool TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  args TEXT,
  cwd TEXT,
  is_default INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS paused (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  tool TEXT NOT NULL,
  session_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  paused_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY,
  list TEXT NOT NULL DEFAULT 'Brain Dump',
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  sub TEXT NOT NULL
);

-- iPhones running the native app (Apple push); sandbox = a development build
CREATE TABLE IF NOT EXISTS apns_devices (
  token TEXT PRIMARY KEY,
  sandbox INTEGER NOT NULL,
  added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#8e8e93',
  position INTEGER NOT NULL DEFAULT 0
);
-- which folder an agent or past conversation sits in; key is "sid:<session id>" when known, else "name:<session>"
CREATE TABLE IF NOT EXISTS placements (
  key TEXT PRIMARY KEY,
  folder_id INTEGER NOT NULL
);
-- the project ("2") or part of one ("sub:3") you moved an agent to; same keys as placements
CREATE TABLE IF NOT EXISTS agent_places (
  key TEXT PRIMARY KEY,
  place TEXT NOT NULL
);
-- Ideas lists; ideas.list holds the list's name so `fleet idea -l NAME` needs no lookup.
-- A name is unique within its project (the index is made in projects.ts, with the project_id columns).
CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#8e8e93',
  position INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);
INSERT INTO lists (name, color, position) SELECT 'Brain Dump', '#8e8e93', -1 WHERE NOT EXISTS (SELECT 1 FROM lists WHERE name = 'Brain Dump');
-- every smart-feature call (Jarvis, Improve, Suggest, Sort): API-equivalent cost as Claude Code reports it
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  feature TEXT NOT NULL,
  cost_usd REAL NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read INTEGER, cache_write INTEGER,
  persisted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ai_usage_at ON ai_usage (at);
-- Jarvis conversations: each has its own Claude session; a new one starts after 2 hours of quiet
CREATE TABLE IF NOT EXISTS jarvis_threads (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  session_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jarvis_messages (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL,
  who TEXT NOT NULL,            -- 'you' | 'bot'
  text TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}', -- done actions, instant, warning
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jarvis_messages_thread ON jarvis_messages (thread_id, id);
-- things Jarvis wants to do to agents, waiting for your OK
CREATE TABLE IF NOT EXISTS jarvis_proposals (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL,
  action TEXT NOT NULL,         -- JSON JarvisAction
  summary TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending', -- pending | approved | declined
  result TEXT,
  created_at INTEGER NOT NULL
);

-- Opti's API conversation history (what the model saw), one row per API message; the last 40 are sent each turn
CREATE TABLE IF NOT EXISTS opti_turns (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,           -- 'user' | 'assistant'
  content TEXT NOT NULL,        -- JSON: a string, or content blocks
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS opti_turns_thread ON opti_turns (thread_id, seq);

-- Messages to agents said out loud, waiting for the send word (dashboard/server/opti-flow.ts)
CREATE TABLE IF NOT EXISTS opti_drafts (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL,
  agent TEXT NOT NULL,
  raw TEXT NOT NULL,                     -- JSON array: the words as heard, one entry per turn
  text TEXT NOT NULL DEFAULT '',         -- the same, tidied; '' until that is done
  state TEXT NOT NULL DEFAULT 'pending', -- pending | sent (or queued) | dropped
  hold INTEGER NOT NULL DEFAULT 0,       -- 0 being written, 1 set down, 2 offered again since
  at INTEGER NOT NULL                    -- ms, when it was last in front of you
);

-- Agents Opti started to do a job for her (dashboard/server/helpers.ts). `key` is the tmux session's own id and start
-- time, so a session that later takes the same name is never mistaken for one.
CREATE TABLE IF NOT EXISTS opti_helpers (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  thread_id INTEGER NOT NULL,            -- the conversation that started it, and where it reports
  task TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',   -- its own conversation, once known: still readable after it exits
  state TEXT NOT NULL DEFAULT 'running', -- running | stuck (Will was told) | reported (being closed) | closed
  report_id INTEGER,                     -- its last message in that conversation
  started_at INTEGER NOT NULL
);

-- Every change Jarvis makes to an idea, with the idea as it was before (NULL: Jarvis added it), so a turn can be undone.
CREATE TABLE IF NOT EXISTS idea_history (
  id INTEGER PRIMARY KEY,
  turn INTEGER NOT NULL,
  idea_id INTEGER NOT NULL,
  before TEXT,
  at INTEGER NOT NULL,
  undone INTEGER NOT NULL DEFAULT 0
);

-- Messages typed while an agent was busy: sent one at a time, each after the agent finishes its turn.
CREATE TABLE IF NOT EXISTS queued (
  id INTEGER PRIMARY KEY,
  agent TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
);

-- Team: roles are scheduled headless Claude runs (a chief of staff, a clerk…) that report back here.
-- schedule uses the ideas repeat rules plus "hours:<n>"; '' means only when you press Run now.
CREATE TABLE IF NOT EXISTS roles (
  name TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'custom',     -- which desk its page shows: chief, clerk or custom
  title TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  schedule TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT '07:00',
  model TEXT NOT NULL DEFAULT 'sonnet',
  budget REAL NOT NULL DEFAULT 1,
  see TEXT NOT NULL DEFAULT 'ideas,agents', -- ideas, agents
  areas TEXT NOT NULL DEFAULT '',          -- comma list; with any set, only ideas in those areas plus checklists
  tools TEXT NOT NULL DEFAULT '',          -- read, web, write
  cwd TEXT NOT NULL DEFAULT '',
  write_dir TEXT NOT NULL DEFAULT '',      -- with the write tool: the only folder (inside cwd) it may change
  git_commit INTEGER NOT NULL DEFAULT 0,   -- commit write_dir after each run
  memory TEXT NOT NULL DEFAULT '',         -- the role's own notes, carried from run to run
  board TEXT NOT NULL DEFAULT '',          -- a desk's latest board as JSON (the clerk's deadlines, paperwork…)
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS role_runs (
  id INTEGER PRIMARY KEY,
  role TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL DEFAULT 'running', -- running, ok, error
  brief TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  cost REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS role_runs_role ON role_runs (role, started_at);
-- kind: task (for you to do), question (for you to answer), message (you → the role), proposal (a desk's card;
-- data says what accepting it does)
-- status: open, done, dismissed, answered; seen = the role has read your answer, message or check-off
CREATE TABLE IF NOT EXISTS role_items (
  id INTEGER PRIMARY KEY,
  role TEXT NOT NULL,
  run_id INTEGER,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  answer TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  seen INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS role_items_role ON role_items (role, status);

-- Opti's routines: a phrase that stands for a whole request; at = HH:MM to run it every day, '' for never
CREATE TABLE IF NOT EXISTS opti_routines (
  name TEXT PRIMARY KEY,
  prompt TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT '',
  next_run INTEGER,
  created_at INTEGER NOT NULL
);

-- Area tags: which part of the work a note belongs to. Each project has its own, and you edit them.
CREATE TABLE IF NOT EXISTS areas (
  id INTEGER PRIMARY KEY,
  project_id INTEGER,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#8e8e93',
  position INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS areas_project_name ON areas (coalesce(project_id, 0), name);

-- Projects: a folder on this Mac that owns its lists, agent folders and team (their project_id, added in projects.ts).
-- settings: JSON of what the project keeps for itself: docs_folders, docs_skip, tests_folder, tests_command.
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  folder TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#8e8e93',
  position INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
-- a small screen an agent opened in its chat (fleet tool open): one per agent, kept until answered and put away
CREATE TABLE IF NOT EXISTS tool_asks (
  agent TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  why TEXT NOT NULL,
  html TEXT NOT NULL,
  data TEXT NOT NULL,
  count INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'null',
  answered INTEGER NOT NULL DEFAULT 0
);
-- parts of a project you can open on their own: the notes with these areas (ids, JSON), and the agents working on them
CREATE TABLE IF NOT EXISTS subprojects (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  areas TEXT NOT NULL,
  folder TEXT NOT NULL,
  UNIQUE (project_id, name)
);
