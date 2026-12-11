// Selection for panes whose folders are not on disk (remote and phone panes).
// Leaving a folder saves its selection in a bounded in-memory cache, and coming
// back restores it, so a refresh or a round trip keeps what the user picked.
import { useLayoutEffect } from "react";
import { useSelection } from "@/hooks/ui/selection/useSelection";
import { remoteSelectionCache } from "../remote/remoteViewCache";

export type PaneSelection = ReturnType<typeof useSelection>;

export function useCachedPaneSelection(paths: string[], resetKey: string, cacheKey: string): PaneSelection {
  const selection = useSelection({ items: paths, resetKey });
  const { setSelection, getSelectionSnapshot, getAnchorPath } = selection;
  // Restore once on entry; the selection hook prunes missing paths on refresh.
  // setSelection changes with the listing, which must not restore again.
  useLayoutEffect(() => {
    const saved = remoteSelectionCache.get(cacheKey);
    if (saved) setSelection(saved.paths, saved.anchor ?? undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);
  useLayoutEffect(() => () => {
    const snapshot = [...getSelectionSnapshot()];
    const estimatedBytes = snapshot.reduce((bytes, path) => bytes + 64 + path.length * 2, 64);
    remoteSelectionCache.set(cacheKey, { paths: snapshot, anchor: getAnchorPath() }, estimatedBytes);
  }, [cacheKey, getSelectionSnapshot, getAnchorPath]);
  return selection;
}
