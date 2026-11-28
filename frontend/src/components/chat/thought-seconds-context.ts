import { createContext } from "react";

/**
 * How long the model thought, in seconds, by thinking part id, from
 * `thoughtSeconds`. Chat's transcript provides it.
 */
export const ThoughtSecondsContext = createContext<ReadonlyMap<string, number>>(
  new Map()
);
