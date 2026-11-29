// Exercise the real menu commands and picker with two local paths that differ only in case.
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { QuickMoveOverlay } from "@/components/app/QuickMoveOverlay";
import { useAppContextMenus } from "@/hooks/ui/app/useAppContextMenus";
import { toggleQuickMoveFavorite } from "@/modules/quickMoveStore";
import { useSettingsStore } from "@/modules/settings.store";
import type { ContextMenuItem } from "@/types";
import "@/styles/app.scss";

const noop = () => {};
const paths = ["C:\\work\\Src", "C:\\work\\src"];
const actions: string[] = [];
let identical = false;
let lookups = 0;
mockIPC(async (command, args: any) => {
  if (command === "matching_drop_paths") {
    if (!paths.includes(args.destination) || args.paths.length !== 1 || args.paths[0] === args.destination ||
        !paths.includes(args.paths[0])) throw Error("Unexpected directory comparison");
    lookups++;
    return identical ? args.paths : [];
  }
  if (command === "get_indexed_search_status") return { state: "ready", catalogRevision: 1 };
  if (command === "list_indexed_drive_statuses") return [{ drivePath: "C:\\", searchable: true }];
  if (command === "quick_move_destination_exists") return paths.includes(args.path);
  return [];
}, { shouldMockEvents: true });
useSettingsStore.setState({ indexedSearchEnabled: true, menuPaneTransfers: true });
paths.forEach(path => toggleQuickMoveFavorite(null, path));
const options = (["main", "bottom"] as const).map((pane, i) => {
  const currentPath = paths[i];
  const entry = { name: "notes.txt", path: currentPath + "\\notes.txt", size: 2, modified: 0, isDir: false };
  const record = (mode: string) => async (selection: string[], dest: string) => {
    if (selection.length !== 1 || selection[0] !== entry.path || dest !== paths[1-i]) throw Error("Wrong transfer target");
    actions.push(pane + "-" + mode);
  };
  return {
    pane, currentPath, entryByPath: new Map([[entry.path, entry]]), selected: new Set([entry.path]),
    contextMenu: { kind: "entry", x: 0, y: 0, entry }, mainRef: { current: null }, viewParentPath: "C:\\work",
    onMoveEntries: record("move"), onCopyEntries: record("copy"), sortState: { key: "name", dir: "asc" },
    windowsMenuEnabled: false, beginFileActivity: () => noop, onShellCommand: noop, openContextMenuAt: noop,
    openSortMenu: noop, openEntryMenu: noop, openPlaceTargetMenu: noop, closeContextMenu: noop, onSelectionChange: noop,
    onSortChange: noop, onCreateFolder: noop, onCreateFile: noop, shellAvailability: null, menuOpenPwsh: false,
    menuOpenWsl: false, menuShowConvert: false, onOpenShell: noop, onOpenEntry: noop, onOpenGallery: noop, onOpenDir: noop,
    onOpenDirNewTab: noop, onOpenDirInBackgroundTab: noop, onSelectTab: noop, onCloseAnchoredTab: noop,
    terminalTabs: { closeTab: noop, endTerminalSplit: noop }, onRenameFolder: async () => {},
    onDeleteEntries: async () => null, confirmDelete: true, onClearSelection: noop, onRenameEntry: noop,
    onPasteEntries: noop, onOpenConvertModal: noop, onQuickConvertImages: noop, places: [], onAddPlace: noop,
    onPinPlace: noop, onUnpinPlace: noop, onRemovePlace: noop,
  } satisfies Parameters<typeof useAppContextMenus>[0];
});
function buttons(items: ContextMenuItem[]): React.ReactNode {
  return items.map(item => item.kind === "submenu" ? buttons(item.items) : item.kind === "divider" ? null :
    <button key={item.id} data-action={item.id} disabled={item.disabled} onClick={() => item.onSelect()}>{item.label}</button>);
}
function Menu({ index }: { index: number }) {
  const { contextMenuItems, paneFileCommands } = useAppContextMenus(options[index]);
  return <section id={options[index].pane}>{buttons(contextMenuItems)}
    <button data-action="shortcut" onClick={() => paneFileCommands.transfer("copy", [...options[index].selected])}>Shortcut</button></section>;
}
const root = createRoot(document.getElementById("root")!);
const mount = (revision: number) => root.render(<div key={revision}><Menu index={0}/><Menu index={1}/><QuickMoveOverlay/></div>);
async function wait(check: () => unknown, message: string) {
  for (let i = 0; i < 120; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw Error(message);
}
const button = (pane: string, action: string) => document.querySelector<HTMLButtonElement>(`#${pane} [data-action="${action}"]`);
const choice = (path: string) => [...document.querySelectorAll<HTMLButtonElement>(".quick-move-destination")]
  .find(row => row.querySelector(".quick-move-path")?.textContent === path);
async function run() {
  mount(1);
  for (const [index, { pane }] of options.entries()) {
    for (const mode of ["copy", "move"]) {
      const action = "entry-" + mode + "-to-other-pane";
      await wait(() => button(pane, action), "Distinct pane directory was hidden");
      button(pane, action)!.click();
      await wait(() => actions.includes(pane + "-" + mode), "Pane command did not transfer");
    }
    button(pane, "entry-quick-move")!.click();
    const dest = paths[1-index];
    await wait(() => choice(dest) && !choice(dest)!.disabled, "Distinct Quick Move destination was disabled");
    if (!choice(paths[index])?.disabled) throw Error("Quick Move enabled the exact source folder");
    identical = true;
    choice(dest)!.click();
    await wait(() => document.querySelector(".quick-move-error"), "Quick Move did not recheck the destination");
    identical = false;
    choice(dest)!.click();
    await wait(() => !document.querySelector(".quick-move-panel"), "Quick Move did not complete");
  }
  const before = actions.length;
  identical = true;
  const prior = lookups;
  mount(2);
  await wait(() => lookups >= prior + 2, "Both menus must check their target");
  for (const { pane } of options) {
    if (button(pane, "entry-copy-to-other-pane") || button(pane, "entry-move-to-other-pane")) throw Error("Same-folder pane action was visible");
    button(pane, "shortcut")!.click();
  }
  await wait(() => lookups >= prior + 4, "Shortcuts did not check the destination");
  if (actions.length !== before) throw Error("Same-folder shortcut dispatched a transfer");
}
run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
