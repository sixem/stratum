// Resolve case-only menu choices outside render. Discard answers when the selection changes.
import { useCallback, useEffect, useState } from "react";
import { matchingDropPaths } from "@/api/fs";
import type { DestinationCheck } from "@/lib/moveDestination";

export function useMoveDestinationChecks(checks: ReadonlyMap<string, DestinationCheck>) {
  const [resolved, setResolved] = useState<ReadonlyMap<DestinationCheck, boolean>>(() => new Map());
  useEffect(() => {
    let current = true;
    const lookups = [...new Set(checks.values())].filter(check => typeof check !== "boolean");
    if (lookups.length) {
      void Promise.all(lookups.map(async check =>
        [check, await check(matchingDropPaths).catch(() => true)] as const
      )).then(results => { if (current) setResolved(new Map(results)); });
    }
    return () => { current = false; };
  }, [checks]);
  return useCallback((key: string) => {
    const check = checks.get(key);
    return typeof check === "function" ? resolved.get(check) ?? true : Boolean(check);
  }, [checks, resolved]);
}
