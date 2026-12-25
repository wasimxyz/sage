-- Append-only SQLite migration. Use STRICT tables so generated types stay honest.
-- This version may never be edited after it is shipped.

-- The move to eve 1.27 ends every saved Chat session, because eve runs a
-- session only on the exact version that started it. Forget the ids, as 0024
-- did for eve 1.0, so a reopened chat starts a fresh session and sends the
-- saved transcript as context. The transcript and updated_at stay as they are.
--
-- Forgetting an id does not end its session, whose run would keep what you
-- wrote in the Workflow store. So queue each one first, and packaged Chat ends
-- it once its agent answers.
INSERT OR IGNORE INTO chat_session_end (session_id)
SELECT eve_session_id FROM chat_conversation WHERE length(eve_session_id) > 0;
UPDATE chat_conversation SET eve_session_id = NULL, stream_index = 0 WHERE eve_session_id IS NOT NULL;
