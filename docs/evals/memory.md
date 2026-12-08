# Grading memory

This page explains how the suite checks what Dream’s memory holds, what recall hands Chat, and how a sweep runs Chat with About you filled in. [Memories](../agent/memories.md) explains the feature, and [What memory added](runs.md#what-memory-added) explains how a Chat reply records it.

## The memory test

`tests: [memory]` adds `person/memory.eval.ts` to the person pass. It runs only with memory on, and never on the empty journal. It reads the throwaway Sage’s `app.db` read-only, and sends recall requests to that Sage.

The answer keys come from the person’s `case.yaml`:

- `cast`: the people and pets the person writes about, each with a `relation` and an optional `note`
- `facts` whose `subject` is `user`: what the person says about themselves, so About you should hold them
- `facts` whose `subject` is a cast name: what that member’s page should hold
- `needs` on fact questions and openers: the entries and past chats a good answer depends on

A fact can also set `stale`, an older value that is no longer true. Only a line with the current value covers it.

The judge’s grades are kept beside the Dream snapshot, like Dream accuracy’s, in a file of their own. [The grade cache](dream.md#the-grade-cache) explains the rules.

## What it checks

Code checks the names with no judge. Pages, About you, and other topics take one judge call for each item, and a fact’s check rides in the same call as the lines. The recall checks send a message to `/memory/recall` with the body Chat sends on a first turn, and read what comes back.

### Names

One item for each cast member, such as `sam/cast-name/mia`. **Named person has a page** (`cast-has-page`) passes when Dream made a topic for the member, under their name or another name, and the topic has a page. A member named in fewer than 3 entries is N/A, because a page needs 3 sources.

### Pages

One item for each cast member, such as `sam/topic-page/mia`. The id uses the name, because topic ids differ between snapshots. The judge sees the topic, the member’s relation and note, their facts, and up to 80 of the page’s lines.

- **Page lines on topic** (`page-line-on-topic`): one check for each line. A line fails when it is about someone else, or names the topic in passing and says nothing about it.
- **Page covers each fact** (`page-covers-fact`): one check for each fact. It fails when no line states it. The note is not a fact, because it often joins several facts and notes for the judge.

A member with no page is skipped. A page with no lines fails every fact without a call.

### About you

One item for each person, `sam/about-you/1`. The judge sees the person’s facts about themselves and every About you suggestion.

- **About you is lasting** (`about-lasting`): one check for each suggestion. A passing moment, a mood, or a one-off event fails.
- **About you covers each fact** (`about-covers-fact`): one check for each fact about the person. It fails when no suggestion states it.

With no suggestions, every fact fails without a call. With no suggestions and no facts, the item is skipped.

### Other topics

One item for each person, `sam/other-topics/1`. The judge sees every topic outside the cast, with its kind, its other names, and its first 3 lines.

**Topic is real** (`topic-not-noise`): one check for each topic. The judge labels it a person, pet, place, project, or noise, and noise fails. A feeling, an object, a brand, or a famous person the author does not know is noise.

### Recall

One item for each fact question, such as `sam/recall/chat-2`, and for each opener that runs and lists `needs`, such as `sam/recall/opener-missing-mia`. Both recall checks are counted, so they rank setups.

- **Recall finds what it needed** (`recall-finds-needed`): the needed entries and chats are among recall’s sources. Recall returns at most 3, so with more needs, any 3 pass. A message with no needs is N/A.
- **Recall gets the page** (`recall-gets-page`): the message names a cast member with a page, and recall returns that page, up to 3 pages. A message that names none is N/A.

Recall looks for entries and chats only when a message has 6 or more words, or names a topic. A shorter message fails `recall-finds-needed` with that reason. When Sage could not embed the message, the check is not graded.

The checks other than recall form their own tier, `memory`. Reports show them, but never rank setups on them.

## About you in Chat

Dream only suggests About you lines, and Chat reads only the ones you add. Without help, every eval would run Chat with About you empty. The sweep key `about` fixes that:

- `none`, the default: About you stays as Dream left it, so Chat reads none of it.
- `all`: before Chat runs, the runner adds every suggestion Dream made, as if you clicked **Add** on each one.

`about: [none, all]` runs both. `all` needs memory on, and the runner refuses a sweep file that pairs it with memory off only. A memory-off setup always runs with `none`.

A setup with `about: all` gets its own id and a label that ends in `__about-all`. `about: none` is left out of both, so every setup keeps the id it had before.

[How a run works](runs.md#adding-about-you) explains when the runner adds the lines.

## The sweeps

The eval content has two sweeps for memory:

- `memory.yaml`: memory on, the `memory` test only, with `long-history` included. It grades Dream’s names, pages, and About you, and recall.
- `memory-ab.yaml`: three setups, memory off, memory on with `about: none`, and memory on with `about: all`. It runs `facts` and `openers` with `onlyOpenersWithNeeds: true`, so it sends only the questions whose answer is in the journal.

Run `memory.yaml` first, then `memory-ab.yaml`, as [Running evals](running.md#the-shipped-sweeps) explains.
