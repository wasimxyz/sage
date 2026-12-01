# Chat at a glance

This page explains Sage’s Chat feature: what it does, the three processes involved, and how a question gets an answer from your journal. The code lives in `frontend/src/components/chat-screen.tsx`, `agent/`, and `src/agent_server.zig`.

Chat lets you ask questions about what you have written, and a local agent answers from your journal. Nothing leaves your Mac: Ollama runs the model, a local Node.js process runs the agent, and Sage stores transcripts in SQLite. Memories are off by default, as [Memories](memories.md) explains.

## The three processes

Chat involves three processes on your Mac:

- **Sage**: the app itself, which owns the journal file and the lock
- **The eve agent**: a Node.js process in `agent/` that runs the conversation and calls tools
- **Ollama**: the local model server that runs the chat model, the summary model, and the embedding model. Sage starts and stops it, from a copy bundled in the app.

## How a question gets an answer

1. You type a question in the Chat screen.
2. The frontend sends it to the eve agent on the Chat port in [Builds](../architecture.md#builds), through the Vite `/eve` proxy during `make dev`.
3. The agent calls the chat model you picked, served by Ollama.
4. When the model wants to look something up, it calls `search_journal` or `get_journal_entry`, `search_chats` or `get_chat` for earlier chats, and in a memory build `facts__search_memories`.
5. The tool asks Sage’s local agent server, which searches entry summaries or chat messages, or reads one entry or part of a chat, and returns decrypted text.
6. The answer streams back to the Chat screen.
7. When the turn finishes, the frontend saves the transcript through the `chat.save` bridge command, then indexes the new messages for `search_chats`.

In a memory build, the pages of the topics your message names, the entries and chats closest to it, and the About you page also enter the context before the model runs. [Memories](memories.md#how-chat-reads-memory) says how.

## What Chat searches

Chat searches short summaries of your entries, not the full entries. [Dream](../dream.md) writes those summaries, so an entry Dream has not reached yet does not show up in Chat. Dream also writes chat summaries and titles, and in a memory build it writes the topic pages and About you that Chat can recall.

## What is stored

Each conversation is one row in `chat_conversation`, plus one `chat_event` row per event. The conversation row holds the title, the eve session to resume, and the last model and Thinking setting. Titles and events are encrypted with the same data key as journal entries when encryption is on; [Chat storage](storage.md) covers the details.

## The rest of the Chat docs

- [The eve app](eve-app.md): the agent’s files, model selection, tools, and configuration
- [The Chat frontend](frontend.md): the Chat tab, streaming, tool rows, and the model picker
- [Chat storage](storage.md): the tables, saving and resuming, export, and deleting data
- [Memories](memories.md): the optional memory build, topics and About you, and how your edits stay after Dream
- [Local agent server](../security/agent-server.md): how the agent reads the journal and how its token is checked
