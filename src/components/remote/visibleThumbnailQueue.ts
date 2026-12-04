// Keep one current request per view while obsolete requests wind down independently.
export class VisibleThumbnailQueue<T extends { key: string }> {
  private queued: T[] = [];
  private active: { key: string; controller: AbortController } | null = null;
  private disposed = false;
  private readonly request: (item: T, signal: AbortSignal) => Promise<void>;

  constructor(request: (item: T, signal: AbortSignal) => Promise<void>) {
    this.request = request;
  }

  update(items: T[]) {
    if (this.disposed) return;
    const seen = new Set<string>();
    const wanted = items.filter(item => {
      if (seen.has(item.key)) return false;
      seen.add(item.key);
      return true;
    });
    if (this.active && !seen.has(this.active.key)) {
      this.active.controller.abort();
      this.active = null;
    }
    this.queued = wanted.filter(item => item.key !== this.active?.key);
    this.pump();
  }

  dispose() {
    this.disposed = true;
    this.queued = [];
    this.active?.controller.abort();
    this.active = null;
  }

  private pump() {
    if (this.disposed || this.active) return;
    const item = this.queued.shift();
    if (!item) return;
    const active = { key: item.key, controller: new AbortController() };
    this.active = active;
    void Promise.resolve().then(() => this.request(item, active.controller.signal)).catch(() => {
      // A later visibility change can retry failed requests.
    }).finally(() => {
      if (this.active !== active) return;
      this.active = null;
      this.pump();
    });
  }
}
