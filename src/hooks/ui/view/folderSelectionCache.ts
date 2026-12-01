// Keep whole selections for recent folder visits within a window-wide memory budget.
const MAX_FOLDERS = 32;
const MAX_PATHS = 10_000;

export class FolderSelectionCache {
  private entries = new Map<string, { tabId: string; paths: ReadonlySet<string> }>();
  private pathCount = 0;

  take(key: string) {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.pathCount -= entry.paths.size;
    }
    return entry?.paths;
  }

  save(key: string, tabId: string, paths: ReadonlySet<string>) {
    this.take(key);
    if (!paths.size || paths.size > MAX_PATHS) return;
    for (const oldKey of this.entries.keys()) {
      if (this.entries.size < MAX_FOLDERS && this.pathCount + paths.size <= MAX_PATHS) break;
      this.take(oldKey);
    }
    this.entries.set(key, { tabId, paths });
    this.pathCount += paths.size;
  }

  retainTabs(tabs: readonly { id: string }[]) {
    if (!this.entries.size) return;
    const open = new Set(tabs.map(tab => tab.id));
    for (const [key, entry] of this.entries) {
      if (!open.has(entry.tabId)) this.take(key);
    }
  }
}
