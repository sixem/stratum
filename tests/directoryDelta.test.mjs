import assert from "node:assert/strict";
import test from "node:test";
import { applyDirectoryDelta } from "../src/lib/directoryDelta.ts";

const folder = "E:\\Work";
const pathOf = (name) => `${folder}\\${name}`;
const file = (name, size = 1, modified = 0) => ({ name, path: pathOf(name), isDir: false, size, modified });
const dir = (name) => ({ name, path: pathOf(name), isDir: true, size: null, modified: null });
const byName = { key: "name", dir: "asc" };
const names = (result) => result.entries.map((entry) => entry.name);

test("watch patches insert new rows in natural order after the folders", () => {
  const entries = [dir("b"), file("file1"), file("file10")];
  const result = applyDirectoryDelta(entries, [pathOf("a"), pathOf("file2")], [dir("a"), file("file2")], byName);
  assert.deepEqual(names(result), ["a", "b", "file1", "file2", "file10"]);
  assert.equal(result.countChange, 2);
});

test("watch patches drop missing rows and move rows whose sort key changed", () => {
  const bySize = { key: "size", dir: "desc" };
  const entries = [file("big", 30), file("mid", 20), file("small", 10)];
  const result = applyDirectoryDelta(
    entries,
    [pathOf("mid"), pathOf("small"), pathOf("gone-before-stat")],
    [file("small", 50)],
    bySize,
  );
  assert.deepEqual(names(result), ["small", "big"]);
  assert.equal(result.countChange, -1);
});

test("watch patches treat duplicate and unnamed fresh rows as one change", () => {
  const result = applyDirectoryDelta([file("a")], [], [file("b"), file("b", 2)], byName);
  assert.deepEqual(names(result), ["a", "b"]);
  assert.equal(result.entries[1].size, 2);
  assert.equal(result.countChange, 1);
});

test("a rename patch replaces the old row with the new one", () => {
  const entries = [file("alpha"), file("omega")];
  const result = applyDirectoryDelta(entries, [pathOf("alpha"), pathOf("zeta")], [file("zeta")], byName);
  assert.deepEqual(names(result), ["omega", "zeta"]);
  assert.equal(result.countChange, 0);
});
