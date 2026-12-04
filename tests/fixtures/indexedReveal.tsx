// Exercise indexed result menus, tab loading, and file selection together.
import { useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { PromptModal } from "@/components/overlay/PromptModal";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useIndexedSearchResultMenu } from "@/components/overlay/indexedSearchModal/useIndexedSearchResultMenu";
import { useTabSession } from "@/hooks/domain/session/useTabSession";
import { useFileViewModel } from "@/hooks/ui/view/useFileViewModel";
import { useNavigationReveal } from "@/hooks/ui/view/useNavigationReveal";
import { createSessionTab, useSessionStore } from "@/modules/sessionStore";
import { useSettingsStore } from "@/modules/settings.store";
import { revealGalleryItem } from "@/modules/galleryReveal";
import type { FileEntry, IndexedPathMatch } from "@/types";

const wait = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const results: IndexedPathMatch[] = [
  { path: "C:\\one\\a.txt", name: "a.txt", kind: "file", parentPath: "C:\\one" },
  { path: "C:\\one\\b.txt", name: "b.txt", kind: "file", parentPath: "C:\\one" },
  { path: "C:\\one\\missing.txt", name: "missing.txt", kind: "file", parentPath: "C:\\one" },
  { path: "C:\\two\\c.txt\u00a0", name: "c.txt\u00a0", kind: "file", parentPath: "C:\\two" },
];
const entries: Record<string, FileEntry[]> = {
  "C:\\one": [
    { path: results[0].path, name: "a.txt", isDir: false },
    { path: results[1].path, name: "b.txt", isDir: false },
    // A stale file result must not select a newly created folder at that path.
    { path: results[2].path, name: "missing.txt", isDir: true },
  ],
  "C:\\two": [{ path: results[3].path, name: results[3].name, isDir: false }],
};
const selections: { tabId: string | null; paths: string[]; anchor?: string }[] = [];
const scrolls: number[] = [];
let api: {
  tabs: ReturnType<typeof useTabSession>;
  menu: ReturnType<typeof useIndexedSearchResultMenu>;
};
const renames: string[][] = [];
let closed = 0;
let chosenPaths = new Set(results.map(item => item.path));

function Fixture() {
  const [directory, setDirectory] = useState({ path: "C:\\base", entries: [] as FileEntry[] });
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const request = useRef(0);
  const loadDir = useCallback(async (path: string) => {
    const id = ++request.current;
    setLoadingPath(path);
    await wait(120);
    if (id !== request.current) return;
    setDirectory({ path, entries: entries[path] ?? [] });
    setLoadingPath(null);
  }, []);
  const clearDir = useCallback(() => { request.current++; setLoadingPath(null); }, []);
  const tabs = useTabSession({ currentPath: directory.path, loadingPath, loadDir, clearDir, keepFilterOnNavigation: false });
  const viewModel = useFileViewModel(directory.entries, null);
  const setSelection = useCallback((paths: string[], anchor?: string) => {
    selections.push({ tabId: useSessionStore.getState().activeTabId, paths, anchor });
  }, []);
  const scrollToIndex = useCallback((index: number) => { scrolls.push(index); }, []);
  useNavigationReveal({ path: tabs.navigationRevealPath, viewKey: `${tabs.activeTabId}:${directory.path}`,
    loading: Boolean(loadingPath), viewModel, setSelection, scrollToIndex });
  const menu = useIndexedSearchResultMenu({
    visible: true, results, copyPaths: chosenPaths,
    actions: {
      windowsMenuEnabled: false, beginFileActivity: () => () => {}, confirmDelete: false,
      menuShowConvert: false, onShellCommand: () => {}, onOpenFolder: () => {},
      onOpenFolderNewTab: tabs.openInNewTab, onRename: async (path, name) => { renames.push([path, name]); },
      onDeleteEntries: async () => null, onOpenConvertModal: () => {}, onQuickConvertImages: () => {},
    },
    closeSearch: () => { closed++; }, openResult: () => {}, openGallery: () => {},
    selectResult: () => {}, selectResultForCopy: () => {},
  });
  api = { tabs, menu };
  return <PromptModal />;
}

async function run() {
  mockIPC(() => null);
  useSettingsStore.setState({ hiddenContextMenuActions: ["open-with"] });
  const initial = createSessionTab("C:\\base");
  useSessionStore.setState({ tabs: [initial], activeTabId: initial.id, closedTabs: [], recentJumps: [] });
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<Fixture />));
  flushSync(() => api.menu.openAt(results[0], { x: 0, y: 0 }, false));
  const background = api.menu.props.items.find(item => item.id === "indexed-open-containing-folder-background");
  check(background, "Background action missing");
  flushSync(() => background.onSelect?.());
  check(!closed && api.tabs.activeTabId === initial.id, "Background opening should keep the current tab and search open");
  const one = api.tabs.tabs.find(tab => tab.path === "C:\\one")!;
  const two = api.tabs.tabs.find(tab => tab.path === "C:\\two")!;
  check(one && two && one.id !== two.id, "Selected files should be grouped into separate folder tabs");

  flushSync(() => api.tabs.selectTab(one.id));
  await wait(40);
  flushSync(() => api.tabs.selectTab(two.id));
  await wait(250);
  check(selections.some(item => item.tabId === two.id && item.paths.join() === results[3].path), "Second tab should reveal its own file");
  flushSync(() => api.tabs.selectTab(one.id));
  await wait(250);
  const first = selections.find(item => item.tabId === one.id);
  check(first?.paths.join() === `${results[0].path},${results[1].path}` && first.anchor === results[0].path,
    "First tab should select existing files and skip stale or replaced results");
  check(scrolls.at(-1) === 0, "First selected file should be scrolled into view");
  const count = selections.length;
  flushSync(() => api.tabs.selectTab(two.id));
  await wait(250);
  flushSync(() => api.tabs.selectTab(one.id));
  await wait(250);
  check(selections.length === count, "A reveal should not repeat on later visits");

  flushSync(() => api.menu.openAt(results[0], { x: 0, y: 0 }, false));
  const foreground = api.menu.props.items.find(item => item.id === "indexed-open-containing-folder");
  check(foreground, "Foreground action missing");
  flushSync(() => foreground.onSelect?.());
  await wait(250);
  const active = api.tabs.tabs.find(tab => tab.id === api.tabs.activeTabId);
  check(closed === 1 && active?.path === "C:\\one", "Foreground opening should activate the first folder");
  check(selections.some(item => item.tabId === active?.id && item.paths.length === 2), "Foreground tab should select its matching files");

  chosenPaths = new Set([results[3].path]);
  flushSync(() => root.render(<Fixture />));
  flushSync(() => api.menu.openAt(results[3], { x: 0, y: 0 }, false));
  flushSync(() => api.menu.props.items.find(item => item.id === "indexed-open-containing-folder")!.onSelect?.());
  await wait(250);
  const single = api.tabs.activeTabId;
  check(selections.some(item => item.tabId === single && item.paths.join() === results[3].path), "A single file should be selected");

  const tabCount = api.tabs.tabs.length;
  flushSync(() => revealGalleryItem(results[0].path));
  await wait(250);
  check(api.tabs.tabs.length === tabCount && api.tabs.activeTabId === one.id,
    "Gallery reveal should focus the existing folder tab");
  check(selections.at(-1)?.paths.join() === results[0].path, "Gallery reveal should select the requested item");
  check(scrolls.at(-1) === 0, "Gallery reveal should scroll the requested item into view");

  chosenPaths = new Set([results[2].path]);
  flushSync(() => root.render(<Fixture />));
  flushSync(() => api.menu.openAt(results[2], { x: 0, y: 0 }, false));
  flushSync(() => api.menu.props.items.find(item => item.id === "indexed-open-containing-folder")!.onSelect?.());
  await wait(250);
  const stale = api.tabs.activeTabId;
  check(!selections.some(item => item.tabId === stale), "A stale result should not select another entry");
  entries["C:\\one"] = [{ path: results[2].path, name: "missing.txt", isDir: false }];
  flushSync(() => api.tabs.selectTab(two.id));
  await wait(250);
  flushSync(() => api.tabs.selectTab(stale!));
  await wait(250);
  check(!selections.some(item => item.tabId === stale), "A stale reveal should not select a file that appears later");
  chosenPaths = new Set([results[3].path]);
  flushSync(() => root.render(<Fixture />));
  const openRename = () => {
    flushSync(() => api.menu.openAt(results[3], { x: 0, y: 0 }, false));
    const rename = api.menu.props.items.find(item => item.id === "entry-rename");
    check(rename, "Indexed rename action missing");
    flushSync(() => rename.onSelect?.());
    const input = document.querySelector<HTMLInputElement>(".prompt-input");
    check(input?.value === results[3].name, "Rename must display the exact filename");
    return input;
  };
  const confirm = (input: HTMLInputElement) => flushSync(() => input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  ));
  confirm(openRename());
  check(!renames.length, "Confirming the original name must be a no-op");
  const input = openRename();
  const next = " new name\u00a0";
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, next);
  flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  confirm(input);
  check(renames[0]?.[0] === results[3].path && renames[0]?.[1] === next, "Rename must preserve legal whitespace");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
