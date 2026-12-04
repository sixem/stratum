// Share the base map across small updates. A single bounded overlay keeps lookup
// cost constant and preserves the values seen by earlier renders.

const MAX_OVERLAY_ENTRIES = 512;
const REMOVED = Symbol("removed");

export class PathSnapshot<Value extends NonNullable<unknown>> {
  private readonly base: ReadonlyMap<string, Value>;
  private readonly changes: ReadonlyMap<string, Value | typeof REMOVED>;

  constructor(base: ReadonlyMap<string, Value> = new Map(), changes: ReadonlyMap<string, Value | typeof REMOVED> = new Map()) {
    this.base = base;
    this.changes = changes;
  }

  get(path: string) {
    const value = this.changes.get(path);
    return value === REMOVED ? undefined : value ?? this.base.get(path);
  }

  has(path: string) {
    return this.get(path) !== undefined;
  }

  withUpdates(updates: ReadonlyMap<string, Value>, removed?: ReadonlySet<string>): PathSnapshot<Value> {
    let changes: Map<string, Value | typeof REMOVED> | undefined;
    if (removed) {
      for (const path of removed) {
        if (updates.has(path) || !this.has(path)) continue;
        changes ??= new Map(this.changes);
        if (this.base.has(path)) changes.set(path, REMOVED);
        else changes.delete(path);
      }
    }
    for (const [path, value] of updates) {
      if (this.get(path) === value) continue;
      (changes ??= new Map(this.changes)).set(path, value);
    }
    if (!changes) return this;
    if (changes.size <= MAX_OVERLAY_ENTRIES) return new PathSnapshot(this.base, changes);

    const base = new Map(this.base);
    for (const [path, value] of changes) {
      if (value === REMOVED) base.delete(path);
      else base.set(path, value);
    }
    return new PathSnapshot(base);
  }
}
