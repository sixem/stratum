// Keyboard model for the folder map, handled once on the map so keys work wherever focus sits inside it.
// Folder keys: arrows move to the nearest node on screen, + opens a branch (or steps into it), − closes it
// (or steps back to its parent), and Enter presses the folder's own +/− button: it opens or closes a branch,
// and on the center folder it goes to the parent folder. Typing searches the ring like the file list does,
// moving that ring's window to center a match that lies outside it. Space explores, Shift+Enter browses
// the folder, Ctrl+Enter opens it in a new tab, F2 renames and Ctrl+C copies it,
// and the Menu key or Shift+F10 open its menu. Map keys: Backspace goes to the parent folder, Home returns
// to the center, Escape closes every branch, and the configurable zoom shortcuts zoom or fit the map.
import { useRef } from "react";
import type { KeyboardEvent } from "react";
import { buildKeybindFromEvent, useSettingsStore } from "@/modules";
import { MAX_BRANCHES, nearestInDirection, typeAheadMatch } from "./model";
import type { Branch, Folder, FolderPage, MapNode } from "./model";

// Letters typed within this gap extend the same search.
const TYPE_AHEAD_MS = 800;
const ARROW_DIRECTIONS: Partial<Record<string, readonly [number, number]>> = {
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
};
const ZOOM_STEP = 1.25;

export type MapKeyboardActions = {
  nodes: readonly MapNode[];
  branches: ReadonlyMap<string, Branch>;
  rootPath: string;
  parentPath: string | null;
  // The folder keyboard focus returns to when nothing in the map has it.
  tabStop: string;
  focusNode: (path: string) => void;
  toggle: (path: string, parent: string, branch?: Branch) => void;
  // Reloads a branch with a new window, then focuses the folder `pick` chooses from the loaded page.
  reloadBranch: (path: string, branch: Branch, pick: (page: FolderPage) => Folder | undefined) => void;
  collapseAll: () => boolean;
  goToParent: (path: string) => void;
  explore: (path: string) => void;
  browse: (path: string) => void;
  openNewTab?: (path: string) => void;
  openMenu: (node: MapNode, native: boolean) => void;
  rename?: (node: MapNode) => void;
  copy?: (node: MapNode) => void;
  centerRoot: () => void;
  zoom: (factor: number) => void;
  fit: () => void;
};

export function useMapKeyboard(actions: MapKeyboardActions) {
  const typed = useRef({ text: "", at: 0 });
  const typing = () => performance.now() - typed.current.at < TYPE_AHEAD_MS && typed.current.text.length > 0;
  // The ring a key press searches: the open folder itself, or the ring the focused folder sits in.
  const ringOwner = (node: MapNode) => !node.stub && actions.branches.has(node.path) ? node : node.parent;
  const typeAhead = (node: MapNode, text: string) => {
    typed.current = { text, at: performance.now() };
    const owner = ringOwner(node);
    const branch = owner && actions.branches.get(owner.path);
    if (!owner?.page || !branch || !text) return;
    const match = typeAheadMatch(owner.page.folders, text, node.path);
    const partial = owner.page.count > owner.page.folders.length;
    // A name that only contains the text may hide a better prefix match outside the window.
    if (match && (match.prefix || !partial)) actions.focusNode(match.path);
    else if (partial) actions.reloadBranch(owner.path, { ...branch, seek: text, reveal: undefined }, page => typeAheadMatch(page.folders, text));
  };
  // Printable keys and Backspace while typing. Returns whether the key was used.
  const typeKey = (node: MapNode, event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return false;
    if (event.key === "Backspace" && typing()) typeAhead(node, typed.current.text.slice(0, -1));
    else if (event.key.length === 1 && event.key.trim() && event.key !== "+" && event.key !== "=" && event.key !== "-") {
      typeAhead(node, (typing() ? typed.current.text : "") + event.key.toLocaleLowerCase());
    } else return false;
    return true;
  };

  // Keys for the node that has focus. Returns false for keys the map leaves to the app.
  const nodeKey = (event: KeyboardEvent, binding: string | null, node: MapNode, renameBinding: string) => {
    const { nodes, branches, parentPath } = actions;
    const folder = !node.stub;
    if (binding === "ContextMenu" || binding === "Shift+F10") {
      if (folder) actions.openMenu(node, binding === "Shift+F10");
      return folder;
    }
    if (folder && binding === renameBinding && actions.rename && node.parent) { actions.rename(node); return true; }
    if (folder && binding === "Control+c" && actions.copy) { actions.copy(node); return true; }
    if (folder && binding === "Shift+Enter") { actions.browse(node.path); return true; }
    if (folder && binding === "Control+Enter" && actions.openNewTab) { actions.openNewTab(node.path); return true; }
    if (event.altKey || event.ctrlKey || event.metaKey) return false;
    const branch = folder ? branches.get(node.path) : undefined;
    if (folder && binding === "Enter") {
      if (!node.parent) { if (parentPath) actions.goToParent(parentPath); }
      else if (branch) actions.toggle(node.path, node.parent.path, branch);
      else if (!node.isSymlink && branches.size < MAX_BRANCHES) actions.toggle(node.path, node.parent.path);
      return true;
    }
    if (folder && binding === "Space") { actions.explore(node.path); return true; }
    const arrow = ARROW_DIRECTIONS[event.key];
    if (arrow) {
      const next = nearestInDirection(nodes, node, arrow[0], arrow[1]);
      if (next) actions.focusNode(next.path);
    } else if (event.key === "+" || event.key === "=") {
      if (!folder) return true;
      const first = node.page?.folders[0];
      if (branch && first) actions.focusNode(first.path);
      else if (!branch && node.parent && !node.isSymlink && branches.size < MAX_BRANCHES) actions.toggle(node.path, node.parent.path);
    } else if (event.key === "-") {
      if (branch && node.parent) actions.toggle(node.path, node.parent.path, branch);
      else if (node.parent) actions.focusNode(node.parent.path);
      else if (parentPath) actions.goToParent(parentPath);
    } else return typeKey(node, event);
    return true;
  };

  const tabStopNode = () => actions.nodes.find(item => item.path === actions.tabStop && !item.stub);
  // Typing with focus outside any folder (the map itself, or nothing) searches from the selected folder.
  const typeFromSelection = (event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    const node = tabStopNode();
    // A match takes focus, so later keys (Enter, arrows) act on the folder the search picked.
    return Boolean(node && typeKey(node, event));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const binding = buildKeybindFromEvent(event.nativeEvent);
    const { keybinds } = useSettingsStore.getState();
    const element = (event.target as Element).closest<HTMLElement>("[data-map-path]");
    const node = element ? actions.nodes.find(item => item.path === element.dataset.mapPath) : undefined;
    let handled = true;
    if (binding && binding === keybinds.zoomMapIn) actions.zoom(ZOOM_STEP);
    else if (binding && binding === keybinds.zoomMapOut) actions.zoom(1 / ZOOM_STEP);
    else if (binding && binding === keybinds.fitMap) actions.fit();
    else if (binding === "Home") { actions.focusNode(actions.rootPath); actions.centerRoot(); }
    else if (binding === "Escape") handled = actions.collapseAll();
    else if (node) {
      handled = nodeKey(event, binding, node, keybinds.renameSelection);
      if (!handled && binding === "Backspace" && actions.parentPath) { actions.goToParent(actions.parentPath); handled = true; }
    } else if (binding === "Backspace" && actions.parentPath) actions.goToParent(actions.parentPath);
    // With focus on the map itself, arrows bring focus back to the last folder used.
    else if (binding && ARROW_DIRECTIONS[binding]) actions.focusNode(actions.tabStop);
    else handled = typeFromSelection(event);
    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return { onKeyDown, typeFromSelection };
}
