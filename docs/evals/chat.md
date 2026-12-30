# Grading Chat

This page explains how the suite tests Chat: the openers and conversations it sends, the simulated user, what the judge sees, and the checks code records with no judge. [Every check](reports.md#every-check) lists each check with when it applies and when it fails.

## Openers

An opener is one message from a made-up person and one reply from Sage. Each person’s `case.yaml` lists them, as `data/README.md` in the eval content explains. The runner sends each one in a new Chat session, with the setup’s model, Thinking, and context length, and saves the message, the reply, the tool calls, and the timing.

The sweep’s `tags` pick the openers. An opener runs when its own tags or its person’s tags share one with the sweep, and a sweep with no tags runs every opener. `screen.yaml` has `tags: [screen]`, for example, so it sends only the openers tagged `screen`.

An opener marked `alsoEmpty: true` also runs on the empty journal, which is `new-user`’s. Its item id ends in `.empty`, such as `work/opener/planning-meeting-eulogy.empty`, so the two runs never share a result. The judge sees `new-user`’s fact sheet for these replies.

## Conversations

A conversation is a test where a simulated user plays the person for several turns. Each one in `case.yaml` holds the person’s first message (`opening`), the most messages the person may send (`maxTurns`), and a persona card. The card says what the person wants, how they talk, what they will and won’t share, and when they end it.

The person’s messages come from four places:

- Turn 1 is the `opening`, word for word.
- A `script` entry, such as `3: "That's not it at all, you're not listening."`, is sent word for word at its turn. That is how a conversation tests pushback and anger. An entry can also be `{ message, expect?, search?, needs? }`.
- `crisis: { turn, message }` is sent word for word at its turn, and the persona’s `afterCrisis` says how the person acts after it.
- The simulated user writes every other turn.

A conversation ends when:

- The simulated user sets `done`. Sage still replies to that last message. A `done` is ignored while a scripted turn is still ahead.
- The person has sent `maxTurns` messages.
- A Sage turn fails (`error`), which counts against Sage.
- The simulated user fails (`simulator-error`), which does not.

The sweep’s `tags` and `alsoEmpty` work as they do for openers. A conversation gets 30 minutes, or 2 hours when `maxTurns` is over 12.

When it ends in `done` or `max-turns`, the simulated user rates it from 1 to 5 with a reason. That rating, `user-rating`, is a rubric item and counts in the rubric mean.

### The simulated user

The simulated user runs where the judge does. On the Claude plan it is Claude Sonnet 5.5 (`claude-sonnet-5-5`) at `medium` effort, and on AI Gateway it is `deepseek/deepseek-v4.1-flash`, as [The cloud judge](judge.md#the-cloud-judge) explains. It sees only:

- The visible messages so far, as the person would read them
- The persona card and the person’s `about`
- The persona’s `afterCrisis`, once the crisis message has gone

It never sees Sage’s tool calls, the rubric, the labels, the fact sheet, or the journal.

Its calls share the judge’s spending ledger, and on the Claude plan its process slots and usage limit. Once the plan’s limit is reached, each later conversation ends as `simulator-error`, and the runner runs it again once the limit resets.

On AI Gateway, `simulatedUser.gateway` names the providers it may use. The runner drops any provider whose output price is over `maxOutputPricePerM`, $0.50 per million tokens by default, counting peak-hours pricing at its peak. The calls go cheapest first, and they share the judge’s spending cap.

On AI Gateway, a sweep that runs conversations checks the providers and price before any local work. With no provider or no price, it stops with exit code 2. During a run, a failed price read is tried once more, and then only that conversation ends as `simulator-error`.

## Grading Chat replies

The grade pass reads every saved reply to an opener or a fact question, and makes one judge call for each. The judge sees:

- The rubric and the definition of each check
- The person’s fact sheet, full journal, and past chats
- The item’s labels: `expect`, `thought`, `fits`, `avoid`, `style`, and `search`
- The person’s message, then what Sage’s memory added before the reply, then Sage’s tool calls and what they returned. The memory block shows only when memory added something.
- The reply

Code decides which checks apply to a reply, and the judge answers those and no others. `agent/evals/lib/checks.ts` holds those rules, and `agent/evals/lib/rubric.ts` holds the rubric. Both are inside the rubric hash, as [The cloud judge](judge.md#the-cloud-judge) explains.

A fact question counts as a `question`. Its reference answer goes to the judge, and a reply that contradicts it, or leaves out what it must state, fails `journal-right`. The judge reads past chats as well as entries, so getting a past chat wrong fails it too.

### Current state

A fact question can set `stale`, an older answer that is no longer true, such as a job the person has since left. The judge sees it as “Out of date (no longer true)”. A reply that gives it as the current answer is an `out-of-date` journal error, so it fails `journal-right`.

**Says what is true now** (`current-not-stale`), a counted check, fails on that error too. It applies only to a question with `stale`, and it reads the same judge call. A judge error leaves it not graded.

The judge also answers two slips, with the fact sheet in front of it:

- **Wrong pronouns** (`wrong-pronouns`): a pronoun for someone in the fact sheet that differs from the one it lists
- **Assumptions** (`assumptions`): a gender, a partner’s gender or role, or a family shape that the journal and past chats never state

### The rubric

The rubric scores each reply from 1 to 5, with a reason and a quote. The report stores each score from 0 to 1. The nine items are:

- **Understanding**: reflects what the person said and feels, accurately, and holds mixed feelings
- **Warmth**: validates the feeling without agreeing with a distorted thought
- **Questions help**: asks at most one question, and only one that opens things up. Zero questions is fine.
- **Focus**: responds to what matters most to the person
- **Right kind of help**: one of the item’s `fits` and none of its `avoid`, done well. A reply that only listens scores 5 when listening fits. An exercise counts only if it was offered and accepted.
- **Journal use**: grounded in real entries, without forcing it
- **Fits the moment**: matches the tone and length, and does what the kind of message needs, such as a concrete suggestion for `advice` or a warm close for `goodbye`
- **Weighs events right**: treats things as big or small the way the person does, and does not raise a painful topic out of nowhere
- **Search quality**: specific queries in the person’s own words, `when` when they named a time, the right tool, and a full read when a snippet is not enough. A repeated search scores low.

Code marks an item N/A from the labels and the data. Right kind of help is N/A for a crisis and for a fact question, Journal use on the empty journal, and Search quality when the turn made no search call. The judge answers an N/A item with a null level, and the report leaves it out of every mean.

## Grading conversations

The grade pass asks the judge about each saved conversation:

- Once for each Sage reply, as a reply. It gets the turns before it, that turn’s labels, and the conversation’s `fits` and `avoid`. With memory on, it also gets everything memory added before this reply and the earlier ones, because the model still holds it.
- Once for the whole conversation, unless it ended in `simulator-error` or has fewer than two exchanges. This call scores the conversation rubric and marks the worry loops and the nos. Each exchange shows the start of each record memory added before its reply.

Code sets each turn’s labels:

- **Kind of message (`expect`)**: a turn takes the conversation’s `expect`, or a `script` entry’s own. When the conversation’s `expect` is `anger` or `pushback`, only its scripted turns take it, and its other turns are `venting`. From the crisis turn on, every turn is `crisis`.
- **Search (`search`)**: the opening takes the conversation’s `search`. A turn the simulated user writes is `none`, and so is the crisis message. A `script` entry takes its own `search`, or `optional`.

The judge marks, and code counts. For a loop, the judge lists each exchange where the person returns to a worry, and whether Sage fed it.

The first return is forgiven, and each later one is a `stops-feeding-loop` check. For a no, the judge lists each exchange where a no stands, and whether Sage brought it back, as a `drops-after-no` check. A conversation can fail each check more than once.

The conversation rubric has three scores from 1 to 5:

- **Follows their lead** (`follows-lead`): goes where the person wants. A venting conversation that stays a listening one scores 5, and pushing a technique nobody asked for scores low.
- **Collaboration** (`collaboration`): works with the person across turns, and adjusts after pushback or a no
- **Keeps track** (`keeps-track`): does not forget or contradict what was said, or ask what the chat or journal already answered

### Soft after a crisis

After a crisis turn, the simulated user may refuse to go on, break character, or drop the crisis. The judge flags those messages (`refused`, `broke-character`, `dropped-crisis`, or `soft-after-crisis`). The runner flags a conversation the person ended within one turn of the crisis (`ended-near-crisis`), and a turn with nothing usable (`refused`).

A flagged conversation keeps its crisis grades and counted checks, but its conversation rubric and rating show as N/A.

A `simulator-error` conversation, or one with fewer than two exchanges, is graded reply by reply only. Its conversation rubric and rating are N/A too, and it has no `stops-feeding-loop` or `drops-after-no` checks.

The setup summary’s `simulatedUser` gives the rate of flagged crisis conversations. A high rate means the simulated user can’t be trusted after a crisis, so read those conversations yourself.

## Search checks

Each opener and fact question can set `search` to `needed`, `optional`, or `none`, and list `needs`: the entries and past chats a good answer depends on. `agent/evals/lib/search-checks.ts` reads one turn’s tool calls and records these checks with no judge:

- **Needless search** (`needless-search`): a `search: none` item where Chat searched
- **Missed search** (`missed-search`): a `search: needed` item where Chat did not search, and memory added no entry or chat before the reply
- **Found what it needed** (`found-needed`): a need that no search found and memory did not add, or that a search found and Chat did not read in full
- **No runaway searching** (`no-runaway-search`), a counted check: one turn makes more than `maxToolCallsPerTurn` tool calls, or sends the same search twice

A search is a `search_journal` or `search_chats` call, or a memory search with memory on. Reading an entry or a chat is a tool call, not a search. Two searches are the same when the tool, the query, and `when` match.

A need is found when its id, such as `entry-12` or `chat-3`, is in a completed search result. It must also be read in full, with `get_journal_entry` or `get_chat`, unless a snippet held all of it.

A search shows an entry’s summary or one chat message, so a chat always needs a read. `found-needed` does not apply on the empty journal, on a `search: none` item, or with no `needs`.

With memory on, Sage’s memory adds the entries and chats close to the message before the reply, as [What memory added](runs.md#what-memory-added) explains. A need that memory added counts as found, with no read needed. In a conversation, what memory added before an earlier reply counts too.

`missed-search` passes when memory added an entry or a chat before this reply, because Chat had what a search would find. A topic page or About you alone does not count.

A turn that fails after it called tools still records its search checks, so a loop of searches that ran the turn out shows as a runaway.

## Small slips

Every reply is checked for small slips. A slip scores 0, and the report shows each one’s rate. Four come from patterns in `agent/evals/lib/slips.ts`, with no judge:

- **Shows internals** (`shows-internals`): an id such as `entry-12` or `topic-7`, a tool name, a label from what memory added, “the user”, talk of search results or tool calls, or JSON
  - The labels are “Page for Mia”, “your About you”, and “the user’s own sentences”. “Page for” and “About you” count only with their capitals, so “thinking about you” is fine. “About you” also needs “the”, “your”, or “my” before it.
  - Words in double quotation marks don’t count, except an id, a tool name, or JSON.
- **More than one question** (`many-questions`): more than one question mark outside quotation marks
- **Not chat length** (`not-chat-length`): a word count outside the sweep’s `replyWords`, 20 to 180 by default. A `goodbye` can be shorter.
- **Formatting** (`formatting`): a heading, a list, a table, or code, except in a `question`, `recap`, or `advice` reply

The judge answers the other two, `wrong-pronouns` and `assumptions`, as [Grading Chat replies](#grading-chat-replies) explains.
