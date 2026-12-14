import assert from "node:assert/strict";
import test from "node:test";

import {
  collectPendingEmbeddings,
  type PendingCursor,
  type PendingPage,
} from "./pending-embeddings.ts";

function page(parts: Partial<PendingPage>): PendingPage {
  return {
    chatIds: [],
    entryIds: [],
    lineIds: [],
    moreEntries: false,
    moreLines: false,
    moreSummaries: false,
    summaryIds: [],
    ...parts,
  };
}

const bridgeDown = /bridge down/u;

test("one page with nothing more is the whole answer", async () => {
  const calls: PendingCursor[] = [];
  const pending = await collectPendingEmbeddings((after) => {
    calls.push(after);
    return Promise.resolve(
      page({ chatIds: [7], entryIds: [1, 2], lineIds: [5], summaryIds: [2] })
    );
  });
  assert.deepEqual(pending, {
    chatIds: [7],
    entryIds: [1, 2],
    lineIds: [5],
    summaryIds: [2],
  });
  assert.deepEqual(calls, [{ entryAfter: 0, lineAfter: 0, summaryAfter: 0 }]);
});

test("pages continue after the last id of each list", async () => {
  const calls: PendingCursor[] = [];
  const pages = [
    page({
      chatIds: [9],
      entryIds: [1, 2],
      moreEntries: true,
      moreSummaries: true,
      summaryIds: [1, 2],
    }),
    page({
      chatIds: [9],
      entryIds: [3, 4],
      moreEntries: false,
      moreSummaries: true,
      summaryIds: [3],
    }),
    page({ entryIds: [], summaryIds: [4, 5] }),
  ];
  const pending = await collectPendingEmbeddings((after) => {
    calls.push(after);
    return Promise.resolve(pages[calls.length - 1] ?? page({}));
  });
  assert.deepEqual(calls, [
    { entryAfter: 0, lineAfter: 0, summaryAfter: 0 },
    { entryAfter: 2, lineAfter: 0, summaryAfter: 2 },
    // Entries ended on the second page, and their cursor moved past them.
    { entryAfter: 4, lineAfter: 0, summaryAfter: 3 },
  ]);
  assert.deepEqual(pending.entryIds, [1, 2, 3, 4]);
  assert.deepEqual(pending.summaryIds, [1, 2, 3, 4, 5]);
  // Sage lists the due chats on every page, and they count once.
  assert.deepEqual(pending.chatIds, [9]);
});

test("a page that says more follows but holds nothing ends the read", async () => {
  let calls = 0;
  const pending = await collectPendingEmbeddings(() => {
    calls += 1;
    return Promise.resolve(page({ moreEntries: true, moreSummaries: true }));
  });
  assert.equal(calls, 1);
  assert.deepEqual(pending, {
    chatIds: [],
    entryIds: [],
    lineIds: [],
    summaryIds: [],
  });
});

test("lines page on their own, after the other lists end", async () => {
  const calls: PendingCursor[] = [];
  const pages = [
    page({ entryIds: [1], lineIds: [10, 11], moreLines: true }),
    page({ lineIds: [12] }),
  ];
  const pending = await collectPendingEmbeddings((after) => {
    calls.push(after);
    return Promise.resolve(pages[calls.length - 1] ?? page({}));
  });
  assert.deepEqual(calls, [
    { entryAfter: 0, lineAfter: 0, summaryAfter: 0 },
    { entryAfter: 1, lineAfter: 11, summaryAfter: 0 },
  ]);
  assert.deepEqual(pending.lineIds, [10, 11, 12]);
});

test("a page that never stops saying more is read a bounded number of times", async () => {
  let calls = 0;
  await collectPendingEmbeddings(() => {
    calls += 1;
    return Promise.resolve(page({ entryIds: [calls], moreEntries: true }));
  });
  assert.equal(calls, 64);
});

test("an error from a page reaches the caller", async () => {
  await assert.rejects(
    collectPendingEmbeddings(() => Promise.reject(new Error("bridge down"))),
    bridgeDown
  );
});
