// Subscribable sources for fast-changing path lookups (thumbnails, entry metadata).
// The source object stays stable for the lifetime of its owner, so it can be
// passed through the app shell without re-rendering it. Only components that
// read the current snapshot subscribe and re-render when it changes.
import type { EntryMetaLookup } from "./fs";
import type { ThumbnailLookup } from "./thumbs";

export type LookupSource<Snapshot> = {
  getSnapshot: () => Snapshot;
  subscribe: (listener: () => void) => () => void;
};

export type EntryMetaSource = LookupSource<EntryMetaLookup>;
export type ThumbnailSource = LookupSource<ThumbnailLookup>;
