import assert from "node:assert/strict";
import test from "node:test";
import { createMoveDestinationGuard } from "../src/lib/moveDestination.ts";

test("move choices reject the source folder and its descendants", async () => {
  const isDisabled = createMoveDestinationGuard(["E:\\Originals\\Photos", "E:\\Originals\\notes.txt"]);
  const ambiguous = isDisabled("e:\\originals\\");
  assert.equal(await ambiguous(async (_destination, paths) => paths), true);
  assert.equal(await ambiguous(async () => []), false);
  const extended = createMoveDestinationGuard(["\\\\?\\C:\\Work\\Src\\notes.txt"])("C:\\Work\\src");
  assert.equal(await extended(async (destination, paths) => {
    assert.equal(destination, "C:\\Work\\src");
    assert.deepEqual(paths, ["\\\\?\\C:\\Work\\Src"]);
    return [];
  }), false);
  assert.equal(isDisabled("\\\\?\\E:\\Originals\\Photos"), true);
  assert.equal(isDisabled("E:\\Originals\\Photos\\Nested"), true);
  assert.equal(isDisabled("E:\\Originals\\Photos-old"), false);
  assert.equal(isDisabled("D:\\Exports"), false);
});

test("case-only ancestors are checked at the overlapping component and exact no-ops stay blocked", async () => {
  const guard = createMoveDestinationGuard(["C:\\Work\\Src"]);
  assert.equal(createMoveDestinationGuard(["C:\\"])("C:\\Work"), true);
  assert.equal(guard("C:\\Work"), true);
  const child = guard("C:\\Work\\src\\inside");
  assert.equal(await child(async (directory, paths) => {
    assert.equal(directory, "C:\\Work\\src");
    assert.deepEqual(paths, ["C:\\Work\\Src"]);
    return [];
  }), false);
  assert.equal(await child(async (_directory, paths) => paths), true);
  const original = createMoveDestinationGuard(["C:\\Work\\Project\\project"]);
  const ancestor = original("C:\\Work");
  assert.equal(await ancestor(async (directory, paths, allowMissing) => {
    assert.equal(directory, "C:\\Work\\Project");
    assert.deepEqual(paths, ["C:\\Work\\project"]);
    assert.equal(allowMissing, true);
    return [];
  }), false);
  assert.equal(await ancestor(async (_directory, paths) => paths), true);
  assert.equal(createMoveDestinationGuard(["C:\\Src\\n", "D:\\Other\\m"])("C:\\src"), false);
});

test("move choices cannot overwrite an ancestor that contains a selected item", () => {
  const isDisabled = createMoveDestinationGuard(["E:\\Work\\Project\\Project"]);
  assert.equal(isDisabled("E:\\Work"), true);
  assert.equal(isDisabled("E:\\"), false);
});
