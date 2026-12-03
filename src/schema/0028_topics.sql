-- Append-only SQLite migration. Use STRICT tables so generated types stay honest.
-- This version may never be edited after it is shipped.

-- A topic is a person, place, pet, or project that entries and chats name.
-- Dream lists the names in each source and records which sources mention which
-- topic. The kind is person, place, pet, or project. The origin is 'dream' for a
-- topic Dream found and 'user' for one a person made. A pinned or hidden topic
-- stays when its last mention goes. A hidden topic is also never made again, so
-- Dream records no mention of it. `version` is for edits that arrive with the
-- Memories screen. `name` is encrypted when the journal is.

-- A topic id is never given out twice, the same way migration 23 does it for
-- entries. Chat will recall a topic by its id, so an old id has to stay unused.
-- last_id is the highest id any topic has had. A new topic takes last_id + 1.
CREATE TABLE topic_id_counter (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  last_id INTEGER NOT NULL
) STRICT;
INSERT INTO topic_id_counter (slot, last_id) VALUES (1, 0);

CREATE TABLE topic (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  origin TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  changed_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

-- Any insert moves last_id up to its id, including one that names its own.
CREATE TRIGGER topic_last_id AFTER INSERT ON topic
BEGIN
  UPDATE topic_id_counter SET last_id = NEW.id WHERE slot = 1 AND last_id < NEW.id;
END;

-- Other names for a topic, such as a nickname. `alias` is encrypted when the
-- journal is.
CREATE TABLE topic_alias (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER NOT NULL REFERENCES topic(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  origin TEXT NOT NULL
) STRICT;
CREATE INDEX topic_alias_topic ON topic_alias (topic_id);

-- Which source names which topic, and the local day it was written on. The
-- source is an entry or a chat, so there is no foreign key: Sage deletes a
-- source's mentions with the source. `mentioned_on` is `YYYY-MM-DD`.
CREATE TABLE topic_mention (
  topic_id INTEGER NOT NULL REFERENCES topic(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  source_id INTEGER NOT NULL,
  mentioned_on TEXT NOT NULL,
  PRIMARY KEY (topic_id, source_type, source_id)
) STRICT;
CREATE INDEX topic_mention_source ON topic_mention (source_type, source_id);

-- The version of the names step that last read this source. 0 means it has not
-- been read. A memory build lists a source below the current version as work for
-- Dream, which reads its names and nothing else. The column sits on dream_state,
-- so switching memory off and on, Delete all memories, and Delete all data
-- clear it with the rest of that row.
ALTER TABLE dream_state ADD COLUMN scan_version INTEGER NOT NULL DEFAULT 0;
