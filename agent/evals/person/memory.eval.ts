import { memoryEvals } from "../lib/memory-eval.ts";
import { personEvals } from "../lib/pass.ts";

// What Dream's memory holds and what recall hands Chat: a topic with a page for
// each cast member named often, each page, About you, the topics outside the
// cast, and recall for each fact question and each opener that lists needs.
// Memory-off setups get none. Grades are cached beside the Dream snapshot
// (SAGE_EVAL_DREAM_KEY), like Dream accuracy's.
export default await personEvals("memory", (context) => memoryEvals(context));
