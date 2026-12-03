-- Append-only SQLite migration. Use STRICT tables so generated types stay honest.
-- This version may never be edited after it is shipped.

-- The lines on a topic's page, and on the About you page. A line is one short
-- sentence that Dream listed from one excerpt, or that a person wrote. Dream
-- never rewrites a line: code adds each source that says the same thing as
-- support, and only code removes a line, when no source supports it any more.
--
-- `topic_id` is NULL for About you. `origin` is 'dream' or 'user'. Editing a
-- Dream line pins it and keeps Dream's wording in `origin_text`, so the same
-- wording does not come back as a new line. A hidden line stays, so what it said
-- does not come back either. `embedding` is the vector of Dream's wording, made
-- with the document prefix, and a line a person wrote has none. `text` and
-- `origin_text` are encrypted when the journal is.
CREATE TABLE topic_line (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER REFERENCES topic(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  embedding BLOB,
  origin TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  origin_text TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX topic_line_topic ON topic_line (topic_id);

-- Which sources say a line, and the day each wrote it. `said_on` is the local
-- day, `YYYY-MM-DD`, and code sets it from the entry's date or the day of the
-- chat message, never the model. `quote` is the words the model copied from the
-- source, and it is encrypted when the journal is. A source supports a line at
-- most once. The source is an entry or a chat, so there is no foreign key on it:
-- Sage deletes a source's support with the source.
CREATE TABLE topic_line_source (
  line_id INTEGER NOT NULL REFERENCES topic_line(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  source_id INTEGER NOT NULL,
  said_on TEXT NOT NULL,
  quote TEXT NOT NULL,
  PRIMARY KEY (line_id, source_type, source_id)
) STRICT;
CREATE INDEX topic_line_source_source ON topic_line_source (source_type, source_id);

-- What a person wrote about a topic. Dream never changes it. `topic_id` 0 is
-- About you. There is no foreign key, because 0 is no topic: Sage deletes a note
-- with its topic. `note` is encrypted when the journal is.
CREATE TABLE topic_note (
  topic_id INTEGER PRIMARY KEY,
  note TEXT NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

-- When this mention's excerpt was last turned into lines. NULL means it has not
-- been. A mention of a topic with a page is pending when this is NULL or older
-- than its source's `updated_at`.
ALTER TABLE topic_mention ADD COLUMN lines_at TEXT;

-- The version of the About you step that last read this source. 0 means it has
-- not been read. A memory build lists a source below the current version as work
-- for Dream. The column sits on dream_state, so switching memory off and on,
-- Delete all memories, and Delete all data clear it with the rest of that row.
ALTER TABLE dream_state ADD COLUMN about_version INTEGER NOT NULL DEFAULT 0;
