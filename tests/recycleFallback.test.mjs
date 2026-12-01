import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

async function mountWindowsDelete(t) {
  const server = await createServer({
    configFile: false, logLevel: "silent", appType: "custom",
    resolve: { alias: { "@": resolve("src") } },
    server: { middlewareMode: true, watch: { ignored: ["**"] } },
  });
  t.after(() => server.close());
  t.mock.getter(globalThis, "navigator", () => ({ userAgent: "Windows" }));
  globalThis.window = { crypto: globalThis.crypto };
  globalThis.__TAURI__ = {};
  t.after(() => { clearMocks(); delete globalThis.window; delete globalThis.__TAURI__; });
  const { useFileManagerDelete } = await server.ssrLoadModule("/src/hooks/domain/filesystem/fileManagerDelete.ts");
  const { usePromptStore } = await server.ssrLoadModule("/src/modules/promptStore.ts");
  const { useTransferStore } = await server.ssrLoadModule("/src/modules/transferStore.ts");
  const undo = [];
  const refresh = t.mock.fn(async () => {});
  let actions;
  function FileManager() {
    actions = useFileManagerDelete({
      deleteInFlightRef: { current: false }, trashRootRef: { current: new Map() },
      homePathRef: { current: null }, homeDriveKeyRef: { current: null },
      pushUndo: action => undo.push(action), refreshAfterChange: refresh,
    });
    return null;
  }
  renderToStaticMarkup(createElement(FileManager));
  return { ...actions, usePromptStore, useTransferStore, undo, refresh };
}

test("Recycle Bin fallback sends the original identities and reports a replacement in Work", async t => {
  const { deleteEntriesInView, usePromptStore, useTransferStore, refresh, undo } = await mountWindowsDelete(t);
  const recycled = "C:\\work\\recycled", stable = "C:\\work\\stable", changed = "C:\\work\\changed";
  const unknown = "C:\\work\\unidentified";
  const selected = [recycled, stable, changed, unknown];
  const observed = { [stable]: "stable-id", [changed]: "original-id" };
  const files = new Map(Object.entries(observed));
  const failures = [`${unknown}: identity unavailable`];
  const prompts = [];
  const requests = [];
  mockIPC((command, args) => {
    if (command === "trash_entries") return {
      deleted: 1, skipped: 0, cancelled: false, failures,
      failedPaths: [stable, changed, unknown], fallbackIdentities: observed, recycleUndoReceipt: "undo",
    };
    assert.equal(command, "delete_entries");
    requests.push(args);
    const errors = [];
    for (const path of args.paths) {
      if (args.expectedIdentities?.[path] === files.get(path)) files.delete(path);
      else errors.push(`${path}: item changed`);
    }
    return { deleted: args.paths.length - errors.length, skipped: 0, cancelled: false, failures: errors };
  });
  usePromptStore.setState({ showPrompt(prompt) {
    prompts.push(prompt);
    if (prompt.confirmLabel === "Delete permanently") {
      files.set(changed, "replacement-id");
      void prompt.onConfirm();
    }
  } });
  const result = await deleteEntriesInView(selected);
  assert.deepEqual(result, { deleted: 2, skipped: 0, cancelled: false, failures: [...failures, `${changed}: item changed`] });
  assert.equal(requests.length, 1);
  const [{ paths, expectedIdentities, transferId }] = requests;
  assert.deepEqual(paths, [stable, changed]);
  assert.deepEqual(expectedIdentities, observed);
  assert.deepEqual([...files], [[changed, "replacement-id"]]);
  assert.deepEqual(useTransferStore.getState().jobMetadata[transferId].items, paths);
  assert.equal(useTransferStore.getState().jobMetadata[transferId].failures, 1);
  assert.match(prompts[0].content, /Delete 2 items permanently/);
  assert.ok(prompts[1].content.includes(changed));
  assert.deepEqual(undo, [{ type: "recycle", receiptId: "undo" }]);
  assert.equal(refresh.mock.callCount(), 2);
});

test("declining permanent deletion, cancelling recycle, and missing identities leave failed items alone", async t => {
  const { deleteEntriesInView, usePromptStore } = await mountWindowsDelete(t);
  const path = "C:\\work\\file";
  const commands = [], prompts = [];
  const failed = { deleted: 0, skipped: 0, cancelled: false, failures: ["Recycle unavailable"] };
  let report = { ...failed, failedPaths: [path], fallbackIdentities: { [path]: "id" }, recycleUndoReceipt: null };
  mockIPC(command => { commands.push(command); return report; });
  usePromptStore.setState({ showPrompt(prompt) {
    prompts.push(prompt.confirmLabel);
    prompt.onCancel?.();
  } });
  assert.deepEqual(await deleteEntriesInView([path]), failed);
  report = { ...report, cancelled: true };
  assert.deepEqual(await deleteEntriesInView([path]), { ...failed, cancelled: true });
  report = { ...report, fallbackIdentities: {}, cancelled: false };
  assert.deepEqual(await deleteEntriesInView([path]), failed);
  assert.deepEqual(commands, ["trash_entries", "trash_entries", "trash_entries"]);
  assert.deepEqual(prompts, ["Delete permanently", "OK"]);
});
