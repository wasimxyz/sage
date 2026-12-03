-- Append-only SQLite migration. Use STRICT tables so generated types stay honest.
-- This version may never be edited after it is shipped.

-- Embeddings now carry the model's task prefix (`search_document: ` on what is
-- stored, `search_query: ` on what is searched), and entries are cut into
-- smaller chunks. Vectors made the old way sit in a different place from the
-- new queries, so the chunk and message vectors are cleared. The next stale
-- pass, or Dream, embeds them again with no model call beyond the embedder.
DELETE FROM entry_embedding;
DELETE FROM chat_embedding;
DELETE FROM chat_index_state;

-- Which embedding recipe made a summary's vector. 0 is the old one. A summary
-- at 0 keeps its text and is embedded again from that text, not summarized
-- again. chat_summary vectors are never searched, so that table needs none.
ALTER TABLE entry_summary ADD COLUMN embed_version INTEGER NOT NULL DEFAULT 0;
