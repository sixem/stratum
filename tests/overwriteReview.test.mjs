import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

async function loadFileManagerModules(t) {
  const server = await createServer({
    configFile: false, logLevel: "silent", appType: "custom",
    resolve: { alias: { "@": resolve("src") } },
    server: { middlewareMode: true, watch: { ignored: ["**"] } },
  });
  t.after(() => server.close());
  globalThis.window = { crypto: globalThis.crypto };
  t.after(() => { clearMocks(); delete globalThis.window; });
  return server;
}

test("paste reviews each incoming file and submits its decision and progress estimate to Work", async (t) => {
  const server = await loadFileManagerModules(t);
  const { useFileManagerCopy } = await server.ssrLoadModule("/src/hooks/domain/filesystem/fileManagerCopy.ts");
  const { usePromptStore } = await server.ssrLoadModule("/src/modules/promptStore.ts");

  const source = "C:\\from\\notes.txt", folder = "C:\\to", destination = folder + "\\notes.txt";
  const second = "C:\\other\\notes.txt";
  let version;
  const submitted = [];
  const work = { fileCount: 2, byteCount: 123 };
  const answers = ["Overwrite", "Skip", "Overwrite all", "Skip all", "Overwrite"];
  const prompts = [];
  mockIPC((command, args) => {
    if (command === "plan_copy_entries") return {
      work,
      conflicts: [
        { sourcePath: source, destinationPath: destination, destinationVersion: version, kind: "fileToFile" },
        { sourcePath: second, destinationPath: destination, destinationVersion: "later-observation", kind: "fileToFile" },
      ],
    };
    if (command === "inspect_overwrite_targets") return { [destination]: version };
    if (command === "copy_entries" || command === "transfer_entries") {
      submitted.push(command === "copy_entries" ? args.options : args.options.reviewedOverwrites);
      return { copied: 0, moved: 0, skipped: 0, failures: [], movedEntries: [] };
    }
    throw new Error(command);
  });
  usePromptStore.setState({ showPrompt(prompt) {
    assert.equal(prompt.confirmLabel, "Overwrite", String(prompt.content));
    prompts.push(prompt.content);
    version = "editor-save";
    const answer = answers.shift();
    if (answer === "Overwrite") prompt.onConfirm();
    else prompt.actions.find(action => action.label === answer).onClick();
  } });
  let actions;
  function FileManager() {
    actions = useFileManagerCopy({
      beginFileActivity: () => () => {}, currentPathRef: { current: "C:\\from" },
      copyInFlightRef: { current: false }, refreshAfterChange: async () => {}, onRecordMoveUndo() {},
    });
    return null;
  }
  renderToStaticMarkup(createElement(FileManager));
  version = "copy-review";
  await actions.copyEntriesToFolder([source, second], folder);
  version = "bulk-review";
  await actions.copyEntriesToFolder([source, second], folder);
  await actions.copyEntriesToFolder([source, second], folder);
  version = "move-review";
  await actions.moveEntriesInView([source], folder);
  assert.deepEqual(answers, []);
  assert.ok(prompts[0].includes(source));
  assert.ok(prompts[1].includes(second));
  const firstOverwrite = stamp => ({ sourcePath: source, destinationPath: destination, action: "overwrite", destinationVersion: stamp });
  const skip = path => ({ sourcePath: path, destinationPath: destination, action: "skip" });
  assert.deepEqual(submitted, [
    { decisions: [firstOverwrite("copy-review"), skip(second)], work },
    { decisions: [firstOverwrite("bulk-review"), { sourcePath: second, destinationPath: destination, action: "overwrite", destinationVersion: "later-observation" }], work },
    { decisions: [skip(source), skip(second)], work },
    { [source]: { destinationPath: destination, destinationVersion: "move-review" } },
  ]);
});

test("a copied drop can overwrite one incoming file and skip another with the same name", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const sources = ["C:\\one\\notes.txt", "C:\\two\\notes.txt"], folder = "E:\\to";
  const destination = folder + "\\notes.txt";
  mockIPC(command => {
    assert.equal(command, "inspect_overwrite_targets");
    return { [destination]: "approved" };
  });
  const seen = [];
  const resolved = await resolveDropTransferConflicts(planDropTransfer(sources, folder, "copy"), {
    showPrompt(prompt) {
      seen.push(prompt.content);
      if (seen.length === 1) prompt.onConfirm();
      else prompt.actions.find(action => action.label === "Skip").onClick();
    },
  });
  assert.deepEqual(seen.map((message, i) => message.includes(sources[i])), [true, true]);
  assert.equal(resolved.skippedByPrompt, 1);
  assert.deepEqual(resolved.items.map(item => item.candidate.path), [sources[0]]);
  assert.deepEqual(resolved.reviewedOverwrites, { [sources[0]]: { destinationPath: destination, destinationVersion: "approved" } });
});

test("drops compare ambiguous parents once and keep distinct case-sensitive destinations", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const from = "C:\\work\\Src", to = "C:\\work\\src";
  const paths = [from + "\\notes.txt", from + "\\second.txt", to + "\\already.txt"];
  const plan = planDropTransfer(paths, to, "move");
  const prompts = { showPrompt() { assert.fail("unexpected conflict"); } };
  let same = false, comparisons = 0;
  mockIPC((command, args) => {
    if (command === "matching_drop_paths") {
      comparisons++;
      assert.deepEqual(args, { destination: to, paths: [from] });
      return same ? [from] : [];
    }
    assert.equal(command, "inspect_overwrite_targets");
    return {};
  });
  const distinct = await resolveDropTransferConflicts(plan, prompts);
  assert.deepEqual(distinct.items.map(item => item.candidate.path), paths.slice(0, 2));
  same = true;
  assert.equal(await resolveDropTransferConflicts(plan, prompts), null);
  assert.equal(comparisons, 2);
  assert.equal(planDropTransfer([to + "\\already.txt"], to), null);
});
