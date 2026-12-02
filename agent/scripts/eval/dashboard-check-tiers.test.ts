// Every check has the same tier in the dashboard as in the agent's CHECK_TIERS.
import assert from "node:assert/strict";
import test from "node:test";
import { checkTier } from "../../../eval-dashboard/lib/reports/check-info.ts";
import { CHECK_TIERS } from "../../evals/lib/schema.ts";

test("every agent check id has the same tier in the dashboard", () => {
  const mismatches = Object.entries(CHECK_TIERS)
    .filter(([id, tier]) => checkTier(id) !== tier)
    .map(([id, tier]) => `${id}: agent ${tier}, dashboard ${checkTier(id)}`);
  assert.deepEqual(mismatches, []);
});
