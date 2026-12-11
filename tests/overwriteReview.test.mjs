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

test("a folder replacement shows its recovery path alongside any transfer failures", async (t) => {
  const server = await loadFileManagerModules(t);
  const { showTransferResult } = await server.ssrLoadModule("/src/hooks/domain/filesystem/runDropTransfer.ts");
  const prompts = [];
  const store = { showPrompt: prompt => prompts.push(prompt) };
  const backup = "C:\\to\\item (backup 2)";
  showTransferResult(store, "Copy", { status: "completed", failures: [] });
  showTransferResult(store, "Copy", { status: "completed", failures: [], folderBackups: [backup] });
  showTransferResult(store, "Move", { status: "failed", failures: ["The next item was locked"], folderBackups: [backup] });
  showTransferResult(store, "Copy", { status: "completed", failures: ["Temporary cleanup failed"] });
  assert.deepEqual(prompts.map(({ title, content }) => [title, content]), [
    ["Copy completed", `Original folder kept at\n${backup}`],
    ["Move failed", `The next item was locked\n\nOriginal folder kept at\n${backup}`],
    ["Copy completed with issues", "Temporary cleanup failed"],
  ]);
});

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
    if (command === "matching_drop_paths") return [];
    if (command === "plain_directories") return args.paths.map(() => false);
    if (command === "inspect_overwrite_targets") return { [destination]: version };
    if (command === "copy_entries" || command === "transfer_entries") {
      submitted.push(command === "copy_entries" ? args.options : args.options.reviewedOverwrites);
      return { status: "completed", published: false, copied: 0, moved: 0, skipped: 0, failures: [], movedEntries: [] };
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

test("drop and clipboard operations keep whitespace-distinct names through Work and cut completion", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const { useFileManagerCopy } = await server.ssrLoadModule("/src/hooks/domain/filesystem/fileManagerCopy.ts");
  const { useTransferStore } = await server.ssrLoadModule("/src/modules/transferStore.ts");
  const plain = "C:\\from\\notes.txt", spaced = plain + "\u00a0", folder = "C:\\to\u00a0";
  const output = path => folder + path.slice(path.lastIndexOf("\\"));
  let clipboard, actions;
  const calls = [];
  mockIPC((command, args) => {
    if (command === "get_file_clipboard") return clipboard;
    if (command === "inspect_overwrite_targets") {
      calls.push([command, args.paths]);
      return {};
    }
    if (command === "plan_copy_entries") {
      calls.push([command, args.paths, args.destination]);
      return { conflicts: [], work: { fileCount: args.paths.length, byteCount: 0 } };
    }
    if (command === "copy_entries" || command === "transfer_entries") {
      calls.push([command, args.paths, args.destination, useTransferStore.getState().jobMetadata[args.transferId].items]);
      const move = command === "transfer_entries";
      return { status: "completed", published: true, copied: move ? 0 : args.paths.length, moved: move ? args.paths.length : 0, skipped: 0, failures: [],
        movedEntries: move ? args.paths.map(sourcePath => ({ sourcePath, destinationPath: output(sourcePath) })) : [] };
    }
    if (command === "finish_file_cut") { calls.push([command, args.moved]); return; }
    throw Error(command);
  });
  function FileManager() {
    actions = useFileManagerCopy({ beginFileActivity: () => () => {}, currentPathRef: { current: folder },
      copyInFlightRef: { current: false }, refreshAfterChange: async () => {}, onRecordMoveUndo() {} });
    return null;
  }
  renderToStaticMarkup(createElement(FileManager));
  // The destination itself can have an unselected sibling differing only in whitespace.
  assert.ok(planDropTransfer(["C:\\to\\other.txt"], folder, "move"));
  for (const paths of [[spaced], [plain, spaced]]) {
    const plan = planDropTransfer(paths, folder, "move");
    assert.equal(plan.destination, folder);
    assert.deepEqual(plan.items.map(item => item.candidate.path), paths);
    assert.deepEqual(plan.items.map(item => item.destination), paths.map(output));

    clipboard = { mode: "move", sequence: 1, paths };
    await actions.pasteEntriesInView();
    assert.deepEqual(calls.splice(0), [
      ["inspect_overwrite_targets", paths.map(output)], ["transfer_entries", paths, folder, paths], ["finish_file_cut", paths],
    ]);
    clipboard = { mode: "copy", sequence: 2, paths };
    await actions.pasteEntriesInView(folder);
    assert.deepEqual(calls.splice(0), [["plan_copy_entries", paths, folder], ["copy_entries", paths, folder, paths]]);
  }
});

test("a copied drop can overwrite one incoming file and skip another with the same name", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const sources = ["C:\\one\\notes.txt", "C:\\two\\notes.txt"], folder = "E:\\to";
  const destination = folder + "\\notes.txt";
  mockIPC((command, args) => {
    if (command === "plain_directories") return args.paths.map(() => false);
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
  assert.equal(await resolveDropTransferConflicts(plan, prompts, true), null);
  assert.equal(comparisons, 3);
  assert.equal(planDropTransfer([to + "\\already.txt"], to), null);
});

test("moving into an alias of a source parent filters only those items before overwrite review", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const destination = "Z:\\saved", source = "C:\\folder", other = "D:\\other";
  const paths = [source + "\\a", source + "\\b", other + "\\c"];
  const calls = [];
  mockIPC((command, args) => {
    calls.push(command);
    if (command === "matching_drop_paths") {
      assert.deepEqual(args, { destination, paths: [source], allowMissing: true });
      return [source];
    }
    assert.equal(command, "inspect_overwrite_targets");
    assert.deepEqual(args.paths, [destination + "\\a", destination + "\\b", destination + "\\c"]);
    return { [args.paths[0]]: "existing-a", [args.paths[1]]: "existing-b" };
  });
  const result = await resolveDropTransferConflicts(planDropTransfer(paths, destination, "move"), {
    showPrompt() { assert.fail("unexpected overwrite prompt"); },
  });
  assert.deepEqual(result.items.map(item => item.candidate.path), [paths[2]]);
  assert.deepEqual(calls, ["inspect_overwrite_targets", "matching_drop_paths"]);
});

test("Overwrite all submits only the winning drag source and counts superseded items as skipped", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const { runDropTransfer } = await server.ssrLoadModule("/src/hooks/domain/filesystem/runDropTransfer.ts");
  const folder = "D:\\to", target = folder + "\\report.txt";
  const sources = ["C:\\one\\report.txt", "C:\\one\\keep.txt", "C:\\two\\report.txt"];
  let submitted, prompts = 0;
  for (const mode of ["copy", "move"]) {
    mockIPC((command, args) => {
      if (command === "matching_drop_paths") return [];
      if (command === "inspect_overwrite_targets") return { [target]: "reviewed version" };
      if (command === "plain_directories") return args.paths.map(() => false);
      assert.equal(command, "transfer_entries");
      submitted = args;
      return { status: "completed", published: true, copied: mode === "copy" ? 2 : 0, moved: mode === "move" ? 2 : 0, skipped: 1, failures: [], movedEntries: [] };
    });
    const store = { showPrompt(prompt) {
      prompts++;
      assert.match(prompt.content, /last approved item/);
      prompt.actions.find(action => action.label === "Overwrite all").onClick();
    } };
    const plan = await resolveDropTransferConflicts(planDropTransfer(sources, folder, mode), store);
    const registerTransferJob = () => ({ id: "drop", finish() {} });
    await runDropTransfer({ plan, promptStore: store, registerTransferJob, currentPathKey: "" });
    assert.deepEqual(submitted.paths, sources.slice(1));
    assert.equal(submitted.options.skippedByPrompt, 1);
    assert.deepEqual(submitted.options.reviewedOverwrites, {
      [sources[2]]: { destinationPath: target, destinationVersion: "reviewed version" },
    });
  }
  assert.equal(prompts, 2);
});

test("duplicates targeting a free name can be skipped, approved or cancelled before transfer", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const folder = "C:\\new", sources = ["C:\\one\\a", "C:\\two\\a", "C:\\three\\a"];
  const plan = planDropTransfer(sources, folder, "move");
  mockIPC(command => { assert.equal(command, "inspect_overwrite_targets"); return {}; });
  for (const newFolder of [true, false]) {
    for (const [answer, winner] of [["Overwrite all", 2], ["Skip all", 0], ["Cancel", null]]) {
      let count = 0;
      const resolved = await resolveDropTransferConflicts(plan, { showPrompt(prompt) {
        count++;
        if (answer === "Cancel") prompt.onCancel();
        else prompt.actions.find(action => action.label === answer).onClick();
      } }, newFolder);
      assert.equal(count, 1);
      if (winner === null) { assert.equal(resolved, null); continue; }
      assert.deepEqual(resolved.items.map(item => item.candidate.path), [sources[winner]]);
      assert.deepEqual(resolved.reviewedOverwrites, {});
      assert.equal(resolved.skippedByPrompt, 2);
    }
  }
});

test("case-only drag names follow their destination folder's comparisons", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const folder = "C:\\to", sources = ["C:\\one\\Report", "C:\\two\\report"];
  for (const sensitive of [false, true]) {
    mockIPC((command, args) => {
      assert.equal(command, "equivalent_drop_names");
      assert.deepEqual(args, { directory: folder, names: ["Report", "report"] });
      return sensitive ? {} : { report: "Report" };
    });
    const plan = await resolveDropTransferConflicts(planDropTransfer(sources, folder, "move"), {
      showPrompt(prompt) { assert.equal(sensitive, false); prompt.onConfirm(); },
    }, true);
    assert.deepEqual(plan.items.map(item => item.candidate.path), sensitive ? sources : [sources[1]]);
  }
});

// Answers a folder prompt, optionally ticking "Do this for the next folders" first.
const answerFolder = (prompt, label, forAll = false) => {
  if (forAll) {
    const label = [prompt.content.props.children].flat().find(child => child?.type === "label");
    const input = [label.props.children].flat().find(child => child?.type === "input");
    input.props.onChange({ currentTarget: { checked: true } });
  }
  if (label === "Merge") prompt.onConfirm();
  else prompt.actions.find(action => action.label === label).onClick();
};

test("dropped folders merge, replace or skip, and only files inside merged folders are reviewed", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const folder = "D:\\to", sources = ["C:\\from\\A", "C:\\from\\B", "C:\\from\\C", "C:\\from\\note.txt"];
  const target = path => folder + path.slice(path.lastIndexOf("\\"));
  const nested = name => ({ sourcePath: `${sources[0]}\\${name}`, destinationPath: `${target(sources[0])}\\${name}`, destinationVersion: `${name} version`, kind: "fileToFile" });
  const planned = [];
  mockIPC((command, args) => {
    if (command === "inspect_overwrite_targets") return Object.fromEntries(args.paths.map(path => [path, `${path} version`]));
    if (command === "plain_directories") return args.paths.map(path => !path.endsWith(".txt"));
    if (command === "matching_drop_paths") return [];
    assert.equal(command, "plan_copy_entries");
    planned.push([args.paths, args.destination]);
    return { conflicts: [nested("x.txt"), nested("y.txt")], folders: [], work: { fileCount: 2, byteCount: 0 } };
  });
  const answers = [["Folder already exists", "Merge"], ["Folder already exists", "Replace"], ["Folder already exists", "Skip"],
    ["Item already exists", "Overwrite"], ["Item already exists", "Overwrite"], ["Item already exists", "Skip"]];
  const resolved = await resolveDropTransferConflicts(planDropTransfer(sources, folder, "move"), { showPrompt(prompt) {
    const [title, answer] = answers.shift();
    assert.equal(prompt.title, title);
    if (title === "Folder already exists") answerFolder(prompt, answer);
    else if (answer === "Overwrite") prompt.onConfirm();
    else prompt.actions.find(action => action.label === answer).onClick();
  } });
  assert.deepEqual(answers, []);
  assert.deepEqual(planned, [[[sources[0]], folder]]);
  assert.deepEqual(resolved.items.map(item => item.candidate.path), [sources[0], sources[1], sources[3]]);
  assert.equal(resolved.skippedByPrompt, 1);
  assert.deepEqual(resolved.mergeFolders, [sources[0]]);
  assert.deepEqual(resolved.reviewedOverwrites, {
    [sources[1]]: { destinationPath: target(sources[1]), destinationVersion: `${target(sources[1])} version` },
    [sources[3]]: { destinationPath: target(sources[3]), destinationVersion: `${target(sources[3])} version` },
    [nested("x.txt").sourcePath]: { destinationPath: nested("x.txt").destinationPath, destinationVersion: "x.txt version" },
  });
});

test("one folder answer can apply to the rest, and cancelling a folder stops the transfer", async (t) => {
  const server = await loadFileManagerModules(t);
  const { planDropTransfer, resolveDropTransferConflicts } = await server.ssrLoadModule("/src/hooks/domain/filesystem/dropTransferPlanning.ts");
  const folder = "D:\\to", sources = ["C:\\from\\A", "C:\\from\\B", "C:\\from\\C"];
  mockIPC((command, args) => {
    if (command === "inspect_overwrite_targets") return Object.fromEntries(args.paths.map(path => [path, "version"]));
    if (command === "plain_directories") return args.paths.map(() => true);
    if (command === "matching_drop_paths") return [];
    assert.equal(command, "plan_copy_entries");
    return { conflicts: [], folders: [], work: { fileCount: 0, byteCount: 0 } };
  });
  let prompts = 0;
  const merged = await resolveDropTransferConflicts(planDropTransfer(sources, folder, "move"), { showPrompt(prompt) {
    prompts++;
    assert.match(prompt.content.props.children.find(child => child?.type === "label").props.children[1], /next 2 folders/);
    answerFolder(prompt, "Merge", true);
  } });
  assert.equal(prompts, 1);
  assert.deepEqual(merged.mergeFolders, sources);
  assert.deepEqual(merged.reviewedOverwrites, {});
  const cancelled = await resolveDropTransferConflicts(planDropTransfer(sources, folder, "move"), { showPrompt(prompt) {
    prompt.onCancel();
  } });
  assert.equal(cancelled, null);
});

test("a copied folder can replace its namesake without reviewing the files inside it", async (t) => {
  const server = await loadFileManagerModules(t);
  const { useFileManagerCopy } = await server.ssrLoadModule("/src/hooks/domain/filesystem/fileManagerCopy.ts");
  const { usePromptStore } = await server.ssrLoadModule("/src/modules/promptStore.ts");
  const folder = "D:\\to", sources = ["C:\\from\\A", "C:\\from\\B", "C:\\from\\note.txt"];
  const conflict = (source, kind) => ({
    sourcePath: source, destinationPath: folder + source.slice("C:\\from".length), destinationVersion: `${source} version`, kind,
  });
  const submitted = [];
  mockIPC((command, args) => {
    if (command === "plan_copy_entries") return {
      folders: [conflict(sources[0], "directoryToDirectory"), conflict(sources[1], "directoryToDirectory")],
      conflicts: [conflict(`${sources[0]}\\inside.txt`, "fileToFile"), conflict(`${sources[1]}\\inside.txt`, "fileToFile"), conflict(sources[2], "fileToFile")],
      work: { fileCount: 3, byteCount: 0 },
    };
    assert.equal(command, "copy_entries");
    submitted.push(args.options);
    return { status: "completed", published: true, copied: 2, skipped: 0, failures: [] };
  });
  const answers = ["Replace", "Merge", "Skip", "Overwrite"];
  const contents = [];
  usePromptStore.setState({ showPrompt(prompt) {
    contents.push(prompt.title);
    const answer = answers.shift();
    if (prompt.title === "Folder already exists") answerFolder(prompt, answer);
    else if (answer === "Overwrite") prompt.onConfirm();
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
  await actions.copyEntriesToFolder(sources, folder);
  assert.deepEqual(answers, []);
  // The completion prompt follows the four answers.
  assert.deepEqual(contents.slice(0, 4), ["Folder already exists", "Folder already exists", "Item already exists", "Item already exists"]);
  const replace = conflict(sources[0]);
  const inside = conflict(`${sources[1]}\\inside.txt`);
  const file = conflict(sources[2]);
  // Only the merged folder is listed, so the copy refuses any other occupied folder.
  assert.deepEqual(submitted.map(options => options.mergeFolders), [[sources[1]]]);
  assert.deepEqual(submitted.map(options => options.decisions), [[
    { sourcePath: replace.sourcePath, destinationPath: replace.destinationPath, action: "overwrite", destinationVersion: replace.destinationVersion },
    { sourcePath: inside.sourcePath, destinationPath: inside.destinationPath, action: "skip" },
    { sourcePath: file.sourcePath, destinationPath: file.destinationPath, action: "overwrite", destinationVersion: file.destinationVersion },
  ]]);
});
