// Exercise the main window bindings and the lower pane's own keyboard handler in Edge.
import { useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { bottomPaneKeys } from "@/components/explorer/bottomPane/bottomPaneKeys";
import { useFileViewSelection } from "@/hooks/ui/selection/useFileViewSelection";
import { useSelectionShortcuts } from "@/hooks/ui/selection/useSelectionShortcuts";
import { useFileViewModel } from "@/hooks/ui/view/useFileViewModel";
import { useFileViewInteractions } from "@/hooks/ui/view/useFileViewInteractions";
import { setBottomPaneActive, useBottomPaneStore } from "@/modules/bottomPaneStore";
import type { ViewMode } from "@/types";

const noop = () => {};
const entries = Array.from("abcdef", name => ({ name, path: name, isDir: false, size: 1, modified: 0 }));
const root = createRoot(document.getElementById("root")!);

function Panes({ viewMode, listing }: { viewMode: ViewMode; listing: typeof entries }) {
  const main = useRef<HTMLDivElement>(null), bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null), columns = useRef(2);
  const model = useFileViewModel(listing, null);
  const upper = useFileViewSelection({ viewModel: model, resetKey: viewMode });
  const lower = useFileViewSelection({ viewModel: model, resetKey: viewMode });
  useSelectionShortcuts({ ...upper, viewMode, mainRef: main, gridColumnsRef: columns,
    settingsOpen: false, searchOverlayOpen: false, smartTabBlocked: false, smartTabJump: false,
    blockReveal: false, previewOpen: false, contextMenuOpen: false, loading: false,
    requestScrollToIndex: noop, onOpenEntry: noop, onOpenDir: noop });
  // Only the navigation inputs are needed for the lower pane's arrow handler.
  const onKeyDown = bottomPaneKeys({ folder: { model, selection: lower, dir: { currentPath: "fixture" },
    tabs: { viewMode } }, files: bottom, searchInput: input, ready: true, gridColumns: columns,
    paths: [...lower.selected], scrollTo: noop, handleTypeahead: () => false, handleTabJump: () => false,
  } as Parameters<typeof bottomPaneKeys>[0]);
  return <>
    <div id="main" tabIndex={0} ref={main} onFocusCapture={() => setBottomPaneActive(false)}
      data-selection={[...upper.selected].join("")}><input /></div>
    <div id="bottom" tabIndex={0} ref={bottom} onFocusCapture={() => setBottomPaneActive(true)}
      data-selection={[...lower.selected].join("")} onKeyDown={onKeyDown}><input /></div>
  </>;
}

function run() {
  useBottomPaneStore.setState({ open: true, active: false });
  for (const viewMode of ["list", "thumbs"] as const) {
    const render = (listing = entries) => flushSync(() => root.render(<Panes viewMode={viewMode} listing={listing} />));
    render();
    for (const id of ["main", "bottom"]) {
      const pane = document.getElementById(id)!;
      pane.focus();
      const step = (key: string, shiftKey: boolean, expected: string, repeat = false) => {
        const event = new KeyboardEvent("keydown", { key, code: key, shiftKey, repeat, bubbles: true, cancelable: true });
        flushSync(() => pane.dispatchEvent(event));
        if (!event.defaultPrevented || pane.dataset.selection !== expected) {
          throw Error([id, viewMode, key, expected, pane.dataset.selection].join(" "));
        }
      };
      step("ArrowDown", false, "a");
      const next = viewMode === "list" ? "ArrowDown" : "ArrowRight";
      const previous = viewMode === "list" ? "ArrowUp" : "ArrowLeft";
      step(next, false, "b");
      step(next, true, "bc");
      step(next, true, "bcd", true);
      step(previous, true, "bc");
      step(previous, true, "b");
      step(previous, true, "ab");
      step(next, true, "b");
      step("ArrowDown", true, viewMode === "list" ? "bc" : "bcd");
      // Sorting keeps the endpoint attached to its item, even when its index changes.
      render([...entries].reverse());
      step(previous, true, viewMode === "list" ? "dcb" : "edcb");
      pane.querySelector("input")!.focus();
      const edit = new KeyboardEvent("keydown", { key: next, shiftKey: true, bubbles: true, cancelable: true });
      pane.querySelector("input")!.dispatchEvent(edit);
      if (edit.defaultPrevented) throw Error(id + " intercepted selection inside a text input");
      render();
    }
  }
}

function checkSavedSelections() {
  const first = { id: "first" }, second = { id: "second" };
  let selection: ReturnType<typeof useFileViewInteractions>;
  function Folder({ active, tabs, path }: { active: string; tabs: { id: string }[]; path: string }) {
    selection = useFileViewInteractions({
      viewModel: useFileViewModel(entries, null), activeTabId: active, tabs, currentPath: path,
      viewMode: "list", deferredSearchValue: "", navigationRevealPath: null, blockReveal: false,
      previewOpenRef: useRef(false), mainRef: useRef(null), settingsOpen: false, promptOpen: false,
      contextMenuOpen: false, loading: false, requestScrollToIndex: noop,
    });
    return null;
  }
  const visit = (id: string, path: string, tabs = [first, second]) =>
    flushSync(() => root.render(<Folder active={id} path={path} tabs={tabs} />));
  const choose = (path: string) => flushSync(() => selection.setSelection([path], path));
  const expect = (paths: string) => {
    if ([...selection.selected].join() !== paths) throw Error("Unexpected restored selection: " + [...selection.selected]);
  };
  visit(first.id, "/one");
  choose("a");
  visit(first.id, "/two");
  choose("b");
  visit(second.id, "/one");
  expect("");
  choose("c");
  visit(first.id, "/one");
  expect("a");
  visit(second.id, "/one", [second]);
  expect("c");
  visit(first.id, "/one");
  expect("");
  visit(first.id, "/two");
  expect("");
}

try {
  run();
  checkSavedSelections();
  document.documentElement.dataset.testResult = "passed";
} catch (error) {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error);
}
