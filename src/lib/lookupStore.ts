// Holds the latest immutable snapshot of a path lookup and notifies subscribers
// when a new snapshot is published. Producers keep batching their own updates;
// this store only decides who hears about each published snapshot.
import type { LookupSource } from "../types/lookupSource.ts";

export class LookupStore<Snapshot> implements LookupSource<Snapshot> {
  private snapshot: Snapshot;
  private readonly listeners = new Set<() => void>();

  constructor(initial: Snapshot) {
    this.snapshot = initial;
  }

  // Arrow properties so the methods can be handed to React without binding.
  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  // Publishing the same snapshot again is a no-op.
  set(next: Snapshot) {
    if (Object.is(next, this.snapshot)) return;
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }
}

const noopUnsubscribe = () => {};
const noopSubscribe = () => noopUnsubscribe;

// Wraps a lookup that never changes on its own (for example a remote listing map
// that is replaced as a whole) so it can be passed where a source is expected.
export const staticLookupSource = <Snapshot>(snapshot: Snapshot): LookupSource<Snapshot> => ({
  getSnapshot: () => snapshot,
  subscribe: noopSubscribe,
});
