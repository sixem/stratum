// Reads the current snapshot of a lookup source and re-renders only the calling
// component when a new snapshot is published.
import { startTransition, useEffect, useState } from "react";
import type { LookupSource } from "@/types";

type Subscription<Snapshot> = { source: LookupSource<Snapshot>; snapshot: Snapshot };

// Snapshot updates are applied as transitions, matching how the thumbnail and
// metadata caches published before they moved out of the app root: a large
// batch of new thumbnails should never block input. useSyncExternalStore is
// avoided on purpose because it always renders synchronously.
export const useLookupSnapshot = <Snapshot>(source: LookupSource<Snapshot>): Snapshot => {
  const [state, setState] = useState<Subscription<Snapshot>>(
    () => ({ source, snapshot: source.getSnapshot() }),
  );
  let current = state;
  if (state.source !== source) {
    // A new source (for example a different pane or a remote listing) replaces
    // the old one in the same render instead of showing one stale frame.
    current = { source, snapshot: source.getSnapshot() };
    setState(current);
  }

  useEffect(() => {
    const sync = () => {
      startTransition(() => {
        setState((previous) => {
          const snapshot = source.getSnapshot();
          return previous.source === source && Object.is(previous.snapshot, snapshot)
            ? previous
            : { source, snapshot };
        });
      });
    };
    const unsubscribe = source.subscribe(sync);
    // Catch a snapshot published between render and subscription.
    sync();
    return unsubscribe;
  }, [source]);

  return current.snapshot;
};
