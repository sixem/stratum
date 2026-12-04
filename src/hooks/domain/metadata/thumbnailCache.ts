// Keep displayed thumbnails resident and share immutable URL lookups with renderers.
import { PathSnapshot } from "../../../lib/pathSnapshot.ts";
import type { ThumbnailLookup, ThumbnailView } from "@/types";

const CACHE_LIMIT = 1024;
const RETRY_QUERY = "?retry=1";
type Thumbnail = { url: string; signature?: string; failedUrl?: string };

const urls = (rows: PathSnapshot<Thumbnail>): ThumbnailLookup => ({
  get: path => rows.get(path)?.url,
  has: path => rows.has(path),
});

export class ThumbnailCache {
  private readonly records = new Map<string, Thumbnail>();
  private readonly visible = new Map<ThumbnailView, Set<string>>();
  // Newly hidden and refreshed records go to the back of the eviction queue.
  private readonly evictable = new Set<string>();
  private readonly updates = new Map<string, Thumbnail>();
  private readonly removed = new Set<string>();
  private published = new PathSnapshot<Thumbnail>();
  private lookup = urls(this.published);

  get(path: string) {
    return this.records.get(path);
  }

  private isVisible(path: string) {
    for (const paths of this.visible.values()) if (paths.has(path)) return true;
    return false;
  }

  setVisible(view: ThumbnailView, paths: readonly string[]) {
    const previous = this.visible.get(view);
    const next = new Set(paths);
    if (next.size) this.visible.set(view, next);
    else this.visible.delete(view);
    for (const path of next) this.evictable.delete(path);
    if (previous) {
      for (const path of previous) {
        if (this.records.has(path) && !this.isVisible(path)) this.evictable.add(path);
      }
    }
    return this.trim();
  }

  private trim() {
    if (this.records.size <= CACHE_LIMIT) return false;
    let changed = false;
    // If the windows themselves exceed the limit, only their visible records survive.
    for (const path of this.evictable) {
      if (this.records.size <= CACHE_LIMIT) break;
      this.records.delete(path);
      this.evictable.delete(path);
      this.updates.delete(path);
      if (this.published.has(path)) {
        this.removed.add(path);
        changed = true;
      }
    }
    return changed;
  }

  canRetry(path: string, failedUrl: string) {
    const record = this.records.get(path);
    return record?.url === failedUrl && !failedUrl.endsWith(RETRY_QUERY) && record.failedUrl !== failedUrl;
  }

  markRetry(path: string, failedUrl: string) {
    const record = this.records.get(path);
    if (record?.url === failedUrl) this.records.set(path, { ...record, failedUrl });
  }

  store(path: string, url: string, signature?: string) {
    const previous = this.records.get(path);
    const failedUrl = previous?.failedUrl === url ? url : undefined;
    if (failedUrl) url += RETRY_QUERY;
    signature ??= previous?.url === url ? previous.signature : undefined;
    if (previous?.url === url && previous.signature === signature) return;
    const record = { url, signature, failedUrl };
    this.records.set(path, record);
    this.updates.set(path, record);
    this.removed.delete(path);
    if (!this.isVisible(path)) {
      this.evictable.delete(path);
      this.evictable.add(path);
    }
    this.trim();
  }

  publish() {
    if (this.updates.size || this.removed.size) {
      this.published = this.published.withUpdates(this.updates, this.removed);
      this.lookup = urls(this.published);
      this.updates.clear();
      this.removed.clear();
    }
    return this.lookup;
  }

  clear() {
    // Keep viewport registrations across cache resets and option changes.
    this.records.clear();
    this.evictable.clear();
    this.updates.clear();
    this.removed.clear();
    this.published = new PathSnapshot();
    this.lookup = urls(this.published);
    return this.lookup;
  }
}
