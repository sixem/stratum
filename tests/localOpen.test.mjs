// Check the selected paths at the shell IPC boundary without launching desktop applications.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("Open and Properties send exact sibling filenames to the shell", async t => {
  const server = await createServer({
    configFile: false, logLevel: "silent", appType: "custom",
    resolve: { alias: { "@": resolve("src") } },
    server: { middlewareMode: true, watch: { ignored: ["**"] } },
  });
  t.after(() => server.close());
  globalThis.window = { crypto: globalThis.crypto, setTimeout, clearTimeout };
  t.after(() => { clearMocks(); delete globalThis.window; });
  const calls = [];
  mockIPC((command, args) => { calls.push([command, args]); });
  const { useFileManager } = await server.ssrLoadModule("/src/hooks/domain/filesystem/useFileManager.ts");
  const { openPathProperties } = await server.ssrLoadModule("/src/api/opener.ts");
  const plain = "C:\\work\\notes.txt", spaced = plain + "\u00a0";
  let manager;
  function FileManager() {
    manager = useFileManager();
    return null;
  }
  renderToStaticMarkup(createElement(FileManager));
  await manager.openEntry(spaced);
  await openPathProperties([plain, spaced]);
  assert.deepEqual(calls, [
    ["open_path", { path: spaced }],
    ["open_path_properties", { paths: [plain, spaced] }],
  ]);
});
