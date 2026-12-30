# Chat at a glance

This page explains Sage’s Chat feature: what it does, the three processes involved, and how a question gets an answer from your journal. The code lives in these places:

- `frontend/src/components/chat-screen.tsx`: the Chat screen
- `agent/`: the eve agent
- `src/agent_server.zig`: the server that lets the agent read the journal
- `src/eve_sidecar.zig`: starts and stops the agent in a packaged app
- `src/chat_relay.zig`: sends the Chat screen’s requests to the agent in a packaged app

Chat lets you talk through how you feel with a local agent that can read your journal. Nothing leaves your Mac: Ollama runs the model, a local Node.js process runs the agent, and Sage stores transcripts in SQLite. Memories are off by default, as [Memories](memories.md) explains.

## The three processes

Chat involves three processes on your Mac:

- **Sage**: the app itself, which owns the journal file and the lock
- **The eve agent**: a Node.js process in `agent/` that runs the conversation and calls tools
- **Ollama**: the local model server that runs the chat model, the summary model, and the embedding model. Sage starts and stops it, from a copy bundled in the app.

## How a question gets an answer

1. You type a question in the Chat screen.
2. The frontend sends it to the eve agent on the Chat port in [Builds](../architecture.md#builds). In a packaged app it goes [through Sage](../security/agent-server.md#the-chat-screens-requests), and during `make dev` through the Vite `/eve` proxy.
3. The agent calls the chat model you picked, served by Ollama.
4. When the model wants to look something up, it calls `search_journal` or `get_journal_entry`, `search_chats` or `get_chat` for earlier chats, and in a memory build `facts__search_memories`.
5. The tool asks Sage’s local agent server, which searches entries or chat messages, or reads one entry or part of a chat, and returns decrypted text.
6. The answer streams back to the Chat screen.
7. When the turn finishes, the frontend saves the transcript through the `chat.save` bridge command, then indexes the new messages for `search_chats`.

In a memory build, memory also enters the context before the model runs. That is the pages of the topics your message names, the entries and chats closest to it, and the About you page. [Memories](memories.md#how-chat-reads-memory) says how.

## What Chat searches

Chat searches your entries by meaning, through their summaries and passages of their text. It also searches by the words in their titles and bodies. So an entry [Dream](../dream.md) has not reached yet can still show up in Chat, as [How a search ranks](eve-app.md#how-a-search-ranks) explains.

Dream writes the summaries of entries and chats, and the chat titles. In a memory build it also writes the topic pages and About you that Chat can recall.

## What is stored

Each conversation is one row in `chat_conversation`, plus one `chat_event` row per event. The conversation row holds the title, the eve session to resume, the last model and Thinking setting, and the context length.

When encryption is on, titles and events are encrypted with the same data key as journal entries. [Chat storage](storage.md) covers the details.

## The rest of the Chat docs

- [The eve app](eve-app.md): the agent’s files, model selection, tools, and configuration
- [The Chat frontend](frontend.md): the Chat tab, streaming, tool rows, and the model picker
- [Chat storage](storage.md): the tables, saving and resuming, export, and deleting data
- [Memories](memories.md): the optional memory build, topics and About you, and how your edits stay after Dream
- [Local agent server](../security/agent-server.md): how the agent reads the journal and how its token is checked
