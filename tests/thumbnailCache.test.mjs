import assert from "node:assert/strict";
import test from "node:test";
import { ThumbnailCache } from "../src/hooks/domain/metadata/thumbnailCache.ts";

test("50,000 ready thumbnails keep both panes resident and update a bounded snapshot", () => {
  const cache = new ThumbnailCache();
  cache.setVisible("main", ["0", "2"]);
  cache.setVisible("bottom", ["1", "2"]);
  let first;
  let visited = 0;
  const iterate = Map.prototype[Symbol.iterator];
  // Count entries in maps traversed during publication, including snapshot compaction.
  Map.prototype[Symbol.iterator] = function () {
    visited += this.size;
    return iterate.call(this);
  };
  try {
    for (let i = 0; i < 50_000; i++) {
      const path = String(i);
      cache.store(path, path + ".webp", "v1");
      if ((i + 1) % 120 === 0) {
        const lookup = cache.publish();
        first ??= lookup;
      }
    }
  } finally {
    Map.prototype[Symbol.iterator] = iterate;
  }

  const latest = cache.publish();
  let retained = 0;
  for (let i = 0; i < 50_000; i++) {
    const path = String(i);
    const entry = cache.get(path);
    assert.equal(latest.has(path), !!entry);
    if (entry) {
      retained++;
      assert.equal(latest.get(path), path + ".webp");
      assert.equal(entry.signature, "v1");
    }
  }
  assert.equal(retained, 1024);
  for (const path of ["0", "1", "2", "49999"]) assert.ok(latest.has(path));
  assert.equal(latest.has("3"), false);
  assert.ok(first.has("3"));
  assert.equal(first.has("49999"), false);
  assert.ok(visited < 500_000, `traversed maps containing ${visited} entries`);
});

test("oversized visible windows shrink as each view scrolls or closes", () => {
  const cache = new ThumbnailCache();
  const paths = Array.from({ length: 1200 }, (_, i) => String(i));
  cache.setVisible("main", paths);
  cache.setVisible("bottom", ["0"]);
  for (const path of paths) cache.store(path, path + ".webp", "original");
  cache.store("offscreen", "offscreen.webp", "original");
  const large = cache.publish();
  assert.ok(paths.every(path => large.has(path)));
  assert.equal(cache.get("offscreen"), undefined);

  cache.setVisible("main", []);
  const smaller = cache.publish();
  assert.equal(paths.filter(path => smaller.has(path)).length, 1024);
  assert.ok(smaller.has("0"));
  assert.ok(large.has("1"));
  assert.equal(smaller.has("1"), false);

  cache.clear();
  cache.store("0", "current.webp", "after reset");
  for (const path of paths.slice(1)) cache.store(path, path + ".webp", "after reset");
  assert.equal(cache.publish().get("0"), "current.webp");
  cache.setVisible("bottom", []);
  for (const path of paths) cache.store("new-" + path, path + ".webp", "after scrolling");
  assert.equal(cache.publish().has("0"), false);
});

test("evicting a failed URL also releases its retry and signature", () => {
  const cache = new ThumbnailCache();
  cache.store("a", "cache.webp", "old");
  assert.ok(cache.canRetry("a", "cache.webp"));
  cache.markRetry("a", "cache.webp");
  assert.equal(cache.canRetry("a", "cache.webp"), false);
  cache.store("a", "cache.webp", "old");
  const retried = cache.publish();
  assert.equal(retried.get("a"), "cache.webp?retry=1");
  for (let i = 0; i < 1024; i++) cache.store(String(i), "other.webp", "other");
  assert.equal(cache.publish().get("a"), undefined);
  assert.equal(cache.get("a"), undefined);
  cache.store("a", "cache.webp", "new");
  assert.equal(cache.publish().get("a"), "cache.webp");
  assert.ok(cache.canRetry("a", "cache.webp"));
  assert.equal(cache.get("a").signature, "new");
  assert.equal(retried.get("a"), "cache.webp?retry=1");
});
