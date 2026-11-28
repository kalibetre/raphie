import { useEffect, useState } from "react";

import {
  readLocal,
  writeLocal,
} from "../../../infrastructure/preferences/storage";

const key = "raphie:model-recent";
const limit = 5;

/** Models recently chosen in this browser, newest first, by
 * `connectionId:modelId`. */
export function useRecentModels() {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    try {
      const value: unknown = JSON.parse(readLocal(key) ?? "[]");
      if (Array.isArray(value))
        setRecent(
          value
            .filter((id): id is string => typeof id === "string")
            .slice(0, limit),
        );
    } catch {
      /* A malformed browser preference must not block chat. */
    }
  }, []);

  function remember(id: string) {
    const next = [id, ...recent.filter((item) => item !== id)].slice(0, limit);
    setRecent(next);
    writeLocal(key, JSON.stringify(next));
  }

  return { recent, remember };
}
