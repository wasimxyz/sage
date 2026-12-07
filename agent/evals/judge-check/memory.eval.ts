import { defineEval } from "eve/evals";

import { sharedGrader } from "../lib/grader.ts";
import {
  gradeMemoryCheckItem,
  isMemoryPlanted,
  loadMemoryCheckItems,
  memoryCheckItemId,
  recordMemoryJudgeCheck,
} from "../lib/judge-check-memory.ts";
import { guardedEvals } from "../lib/pass.ts";
import { itemMetadata, makeItem } from "../lib/record.ts";
import { JUDGE_CHECK_PERSON, readPassEnv } from "../lib/schema.ts";
import { readPassSweep } from "../lib/setup.ts";

// The judge check, memory half. It runs only when the sweep tests memory. Each
// labeled item is one memory call: About you, a topic page, or the topics
// outside the cast. The check records `hard:judge-check`: a pass only when the
// judge flags exactly what the labels list. It runs before any setup, so it
// takes no person and no setup id.
export default await guardedEvals(
  "memory judge-check",
  async () => {
    if (!readPassSweep().tests.includes("memory")) {
      return [];
    }
    const items = await loadMemoryCheckItems();
    const setupId = readPassEnv().setupId ?? "judge-check";
    return items.map((item) => {
      const ref = makeItem(
        {
          itemId: memoryCheckItemId(item),
          kind: item.kind,
          person: JUDGE_CHECK_PERSON,
        },
        setupId
      );
      return defineEval({
        description: `judge-check: memory ${isMemoryPlanted(item) ? "planted failure" : "clean item"} ${item.id}`,
        metadata: itemMetadata(ref),
        tags: ["judge-check", "memory"],
        async test(t) {
          const result = await gradeMemoryCheckItem(sharedGrader(), item);
          recordMemoryJudgeCheck(t, ref, item, result);
        },
      });
    });
  },
  "The sweep does not test memory, or there are no memory judge-check items."
);
