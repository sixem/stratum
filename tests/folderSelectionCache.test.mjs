import assert from "node:assert/strict";
import test from "node:test";
import { FolderSelectionCache } from "../src/hooks/ui/view/folderSelectionCache.ts";

test("closing a tab evicts all of its folders while a live tab can restore its selection once", () => {
  const cache = new FolderSelectionCache();
  const selected = new Set(["one", "two"]);
  cache.save("a:first", "a", selected);
  cache.save("a:second", "a", selected);
  cache.save("b:first", "b", selected);
  cache.retainTabs([{ id: "b" }]);
  assert.equal(cache.take("a:first"), undefined);
  assert.equal(cache.take("a:second"), undefined);
  assert.equal(cache.take("b:first"), selected);
  assert.equal(cache.take("b:first"), undefined);
});

test("both the folder and path budgets evict oldest selections as whole units", () => {
  const cache = new FolderSelectionCache();
  const selected = new Set(Array.from({ length: 1000 }, (_, i) => "path" + i));
  for (let i = 0; i < 50; ++i) cache.save(String(i), "tab", selected);
  assert.equal(cache.take("39"), undefined);
  for (let i = 40; i < 50; ++i) assert.equal(cache.take(String(i)), selected);
  for (let i = 0; i < 33; ++i) cache.save(String(i), "tab", new Set(["file"]));
  assert.equal(cache.take("0"), undefined);
  assert.deepEqual(cache.take("1"), new Set(["file"]));
  cache.save("2", "tab", new Set(Array.from({ length: 10001 }, (_, i) => String(i))));
  assert.equal(cache.take("2"), undefined);
});
