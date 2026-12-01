import assert from "node:assert/strict";
import test from "node:test";
import { createTransferCheck } from "../src/lib/transferCommand.ts";

const folder = { profileId: "server", sessionId: 4, path: "/files" };
const other = { ...folder, path: "/dest" };
const file = { path: "/files/A", isDir: false };
const tree = { path: "/files/tree", isDir: true };
const link = { path: "/files/link", isDir: true, isSymlink: true };
const remote = entries => createTransferCheck({ kind: "remote", folder, entries });

test("a selection containing a remote link can move only by same-session rename", () => {
  const check = remote([file, link]);
  assert.equal(check(other, "move"), false);
  assert.equal(check(other, "copy"), true);
  for (const destination of ["C:\\saved", { ...other, profileId: "second" },
    { ...other, sessionId: undefined }, { ...other, sessionId: 5 }]) {
    assert.equal(check(destination, "move"), true);
    assert.equal(check(destination, "copy"), true);
  }
});

test("remote targets use exact host paths and reject moves and copies into selected folders", () => {
  const check = remote([file, tree]);
  for (const action of ["copy", "move"]) {
    for (const path of [folder.path, tree.path, tree.path + "/nested"]) {
      assert.equal(check({ ...other, path }, action), true);
      assert.equal(check({ ...other, profileId: "second", path }, action), false);
    }
    assert.equal(check({ ...other, path: "/files/TREE" }, action), false);
    assert.equal(check({ ...other, path: "/files/treehouse" }, action), false);
    assert.equal(check({ ...other, sessionId: 5 }, action), true);
    assert.equal(check("C:\\download", action), false);
    assert.equal(remote([])(other, action), true);
  }
});

test("local pane commands and Quick Move defer ambiguous local spellings to Windows", async () => {
  const check = createTransferCheck({ kind: "local", paths: ["C:\\files\\Src\\one"] });
  for (const action of ["copy", "move"]) {
    assert.equal(check("C:\\files\\Src", action), true);
    const ambiguous = check("C:\\files\\src", action);
    assert.equal(await ambiguous(async (_, paths) => paths), true);
    assert.equal(await ambiguous(async () => []), false);
    assert.equal(check(other, action), false);
  }
});

test("automatic drops keep per-drive copy and move planning between local folders", () => {
  const check = createTransferCheck({ kind: "local", paths: ["C:\\source\\a", "D:\\source\\b"] });
  assert.equal(check("C:\\destination", "auto"), false);
  assert.equal(check("C:\\source\\a", "auto"), true);
  assert.equal(check(other, "auto"), true);
  assert.equal(remote([file])("C:\\destination", "auto"), true);
});
