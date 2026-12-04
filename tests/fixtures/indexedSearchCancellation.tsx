// Exercise independent search surfaces while older IPC replies remain pending.
import { useMemo } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useIndexedSearchResults } from "@/components/overlay/indexedSearchModal/useIndexedSearchResults";
import { useQuickMoveFolderSearch } from "@/components/overlay/quickMove/useQuickMoveFolderSearch";

const pause = () => new Promise(resolve => setTimeout(resolve, 25));
async function wait(condition: () => unknown, message: string) {
  for (let i = 0; i < 120; i++) { if (condition()) return; await pause(); }
  throw new Error(message);
}
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

type Pending = { id: string; surface: string; query: string; cursor?: string; resolve: (value: object) => void };
const pending: Pending[] = [];
const cancelled: string[] = [];
let nextId = 0;
let indexed: ReturnType<typeof useIndexedSearchResults>;
let quick: ReturnType<typeof useQuickMoveFolderSearch>;

function Fixture({ query, folder }: { query: string; folder: string }) {
  indexed = useIndexedSearchResults({ open: true, query, catalogPending: false, catalogRevision: 1 });
  const scope = useMemo(() => ({ search: folder, scopeRoots: ["C:\\"], maxDepth: null }), [folder]);
  quick = useQuickMoveFolderSearch(scope, true, 1);
  return <div><div ref={indexed.resultsViewportRef} /><output data-index>{indexed.results.map(item => item.name).join()}</output>
    <output data-quick>{quick.matches.map(item => item.name).join()}</output></div>;
}

const result = (name: string, cursor: string | null = null) => ({
  matches: [{ name, path: `C:\\${name}`, kind: "file", parentPath: "C:\\" }], nextCursor: cursor,
});

async function run() {
  mockIPC((command, args) => {
    if (command === "begin_indexed_query") return String(++nextId);
    if (command === "cancel_indexed_query") { cancelled.push(args.requestId as string); return null; }
    if (command === "query_indexed_path_page" || command === "query_indexed_folder_page") {
      const query = args.query as { query?: string; search?: string; cursor?: string };
      return new Promise(resolve => pending.push({ id: args.requestId as string, surface: command,
        query: query.query ?? query.search ?? "", cursor: query.cursor, resolve }));
    }
    return null;
  });
  const root = createRoot(document.getElementById("root")!);
  const render = (query: string, folder: string) => flushSync(() => root.render(<Fixture query={query} folder={folder} />));
  const find = (surface: string, query: string) => pending.find(item => item.surface === surface && item.query === query);
  const paths = "query_indexed_path_page", folders = "query_indexed_folder_page";
  render("old", "old-folder");
  await wait(() => find(paths, "old") && find(folders, "old-folder"), "Initial searches did not start");
  const oldIndex = find(paths, "old")!, oldFolder = find(folders, "old-folder")!;

  render("new", "old-folder");
  await wait(() => find(paths, "new"), "New indexed query waited for the old one");
  check(cancelled.includes(oldIndex.id), "The old indexed query was not cancelled");
  check(!cancelled.includes(oldFolder.id), "Indexed cancellation affected Quick Move");
  find(paths, "new")!.resolve(result("new-result", "next"));
  await wait(() => indexed.results[0]?.name === "new-result", "New indexed results did not appear");

  render("new", "new-folder");
  await wait(() => find(folders, "new-folder"), "New Quick Move query waited for the old one");
  check(cancelled.includes(oldFolder.id), "The old Quick Move query was not cancelled");
  find(folders, "new-folder")!.resolve(result("new-folder-result"));
  await wait(() => quick.matches[0]?.name === "new-folder-result", "New Quick Move results did not appear");
  oldIndex.resolve(result("outdated"));
  oldFolder.resolve(result("outdated-folder"));
  await pause();
  check(indexed.results[0]?.name === "new-result" && quick.matches[0]?.name === "new-folder-result",
    "An obsolete response replaced current results");

  flushSync(() => indexed.loadMore());
  await wait(() => pending.some(item => item.surface === paths && item.cursor === "next"), "The next page did not start");
  const page = pending.find(item => item.surface === paths && item.cursor === "next")!;
  render("final", "new-folder");
  await wait(() => find(paths, "final"), "A new query waited for an obsolete page");
  check(cancelled.includes(page.id), "The obsolete page was not cancelled");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
