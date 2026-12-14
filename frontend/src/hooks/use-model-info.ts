import { useEffect, useState } from "react";

import { getModelInfo } from "@/bridge";
import { useModelDownloads } from "@/components/model-downloads-provider";
import { useOllama } from "@/components/ollama-provider";
import type { ModelInfo } from "@/lib/model-settings";

export type ModelInfoLoad =
  | { kind: "loading" }
  | { kind: "down" }
  | { kind: "ready"; models: ModelInfo[] };

/**
 * What each pulled model can do, for the Dream and Dictation pickers. It asks
 * local AI about every model, so it reads once when the page opens and again
 * when the list of models changes or a download ends, not on each status
 * check.
 */
export function useModelInfo(): ModelInfoLoad {
  const {
    state: { models },
  } = useOllama();
  // A finished download may be an embedding model, which the chat list
  // leaves out, so it counts as a change too.
  const {
    state: { completed },
  } = useModelDownloads();
  const [load, setLoad] = useState<ModelInfoLoad>({ kind: "loading" });

  // biome-ignore lint/correctness/useExhaustiveDependencies: a finished download reads the list again
  useEffect(() => {
    if (models.kind === "loading") {
      return;
    }
    if (models.kind === "down") {
      setLoad({ kind: "down" });
      return;
    }
    let cancelled = false;
    getModelInfo()
      .then((info) => {
        if (!cancelled) {
          setLoad({ kind: "ready", models: info });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoad({ kind: "down" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [completed, models]);

  return load;
}
