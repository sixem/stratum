// The map retains one window of folders per open branch. History owns only the camera and branch choices.
import type { FolderMapVisit } from "@/types/tabs";

// Folders shown when a branch opens, and how many more each "+N more" adds.
export const ROOT_BATCH = 24;
export const BRANCH_BATCH = 16;
// A branch never shows more than this many folders at once; "+N more" slides the window past it.
export const MAX_SHOWN = 64;
export const MAX_BRANCHES = 12;
export type Folder = { name: string; path: string; isSymlink?: boolean };
// `start` is the window's first position in the sorted folder list; `count` is the total number of folders.
export type FolderPage = { folders: Folder[]; start: number; count: number };
// `seek` asks the next read to center the window on the first folder whose name starts with it
// (or, failing that, contains it). `reveal` centers it on one exact folder path instead.
export type Branch = { parent: string | null; start: number; size: number; seek?: string; reveal?: string };
export type Camera = { x: number; y: number; scale: number };
type Snapshot = { camera?: Camera; selected: string; branches: Map<string, Branch> };
const snapshots = new WeakMap<FolderMapVisit, Snapshot>();

export const openBranch = (parent: string | null): Branch =>
  ({ parent, start: 0, size: parent === null ? ROOT_BATCH : BRANCH_BATCH });

// A visit opens on `focus`, the folder picked in the list or grid, when given. Without one,
// a revisit keeps how it was left. Call it with `focus` only when the map mounts.
export function mapSnapshot(visit: FolderMapVisit, focus?: string): Snapshot {
  let state = snapshots.get(visit);
  if (!state || (focus && focus !== state.selected)) {
    const root = focus ? { ...openBranch(null), reveal: focus } : openBranch(null);
    state = { selected: focus ?? visit.path, branches: new Map([[visit.path, root]]) };
    snapshots.set(visit, state);
  }
  return state;
}

// Branch windows after "+N more" or "N earlier". The window grows up to MAX_SHOWN, then slides.
export function showMore(branch: Branch, page: FolderPage): Branch {
  const batch = branch.parent === null ? ROOT_BATCH : BRANCH_BATCH;
  const size = Math.min(MAX_SHOWN, page.folders.length + batch);
  const end = Math.min(page.count, page.start + page.folders.length + batch);
  return { parent: branch.parent, start: Math.max(0, end - size), size };
}
export function showEarlier(branch: Branch, page: FolderPage): Branch {
  const batch = branch.parent === null ? ROOT_BATCH : BRANCH_BATCH;
  const start = Math.max(0, page.start - batch);
  return { parent: branch.parent, start, size: Math.min(MAX_SHOWN, page.start + page.folders.length - start) };
}

const startsWith = (name: string, prefix: string) => name.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase());
const contains = (name: string, text: string) => name.toLocaleLowerCase().includes(text.toLocaleLowerCase());

// Reads one window of folders, skipping files. Only the window survives the scan, however wide the folder is.
// `entries` is called again only when a seek misses or the window lies past the end after deletions.
export function folderPage(entries: () => Iterable<Folder & { isDir: boolean }>, branch: Branch): FolderPage {
  type Entry = Folder & { isDir: boolean };
  const toFolder = (entry: Entry): Folder => ({ name: entry.name, path: entry.path, isSymlink: entry.isSymlink });
  const collect = (start: number) => {
    let count = 0, first = -1;
    const folders: Folder[] = [];
    for (const entry of entries()) {
      if (!entry.isDir) continue;
      if (first < 0 && count >= start) first = count;
      if (first >= 0 && folders.length < branch.size) folders.push(toFolder(entry));
      count++;
    }
    return { folders, start: first, count };
  };
  // One pass that keeps only the folders just before the first match, so the match lands
  // mid-window with its neighbours around it. Near the end the window shifts back to stay full.
  const around = (matches: (entry: Entry) => boolean) => {
    const keep = branch.size - 1;
    let before: Entry[] = [];
    const after: Entry[] = [];
    let count = 0, first = -1;
    for (const entry of entries()) {
      if (!entry.isDir) continue;
      if (first < 0) {
        if (matches(entry)) { first = count; after.push(entry); }
        else {
          before.push(entry);
          if (before.length > 2 * keep + 32) before = before.slice(before.length - keep);
        }
      } else if (after.length < branch.size) after.push(entry);
      count++;
    }
    if (first < 0) return undefined;
    const lead = Math.min(before.length, keep, Math.max(Math.floor(branch.size / 2), branch.size - after.length));
    const folders = [...before.slice(before.length - lead), ...after.slice(0, branch.size - lead)].map(toFolder);
    return { folders, start: first - lead, count };
  };
  const { seek, reveal } = branch;
  const found = reveal ? around(entry => entry.path === reveal)
    : seek ? around(entry => startsWith(entry.name, seek)) ?? around(entry => contains(entry.name, seek)) : undefined;
  if (found) return found;
  let page = collect(branch.start);
  if (page.start < 0) page = collect(Math.max(0, page.count - branch.size));
  return { ...page, start: Math.max(0, page.start) };
}

export function changeBranch(current: Map<string, Branch>, path: string, branch?: Branch) {
  const next = new Map(current);
  // Parents are always inserted before their children. Drop invisible descendants on paging or collapse.
  const removed = new Set([path]);
  for (const [key, child] of current) {
    if (child.parent && removed.has(child.parent)) { next.delete(key); removed.add(key); }
  }
  if (branch) next.set(path, branch);
  else next.delete(path);
  return next;
}

// A stub stands for folders outside a branch's window: "N earlier" before it, "+N more" after it.
export type MapStub = { side: "before" | "after"; hidden: number };
// `loading` marks an open branch whose current window is still being read (`page` may be the previous one).
export type MapNode = Folder & { x: number; y: number; parent?: MapNode; page?: FolderPage; stub?: MapStub; loading?: boolean };

export const stubPath = (parent: string, side: MapStub["side"]) => `${parent}\n${side}`;

// Same-ring neighbours need this much room for a glyph and a short label.
const NODE_SPACING = 72;
// Distance between staggered rings, in vertical map units (horizontal distances are stretched for labels).
const RING_GAP = 58;
const ringsFor = (slots: number) => slots <= 10 ? 1 : slots <= 28 ? 2 : 3;

// Each sibling owns a direction. Expanding it never redistributes the other root branches.
// Crowded branches alternate their folders between up to three rings, so neighbours never share a radius.
export function layoutMap(root: Folder, pageFor: (path: string) => FolderPage | undefined) {
  const nodes: MapNode[] = [];
  const seen = new Set<string>();
  function place(folder: Folder, x: number, y: number, angle: number, sector: number, parent?: MapNode, stub?: MapStub) {
    if (seen.has(folder.path)) return;
    seen.add(folder.path);
    const page = stub ? undefined : pageFor(folder.path);
    const node: MapNode = { ...folder, x, y, parent, page, stub };
    nodes.push(node);
    if (!page?.folders.length) return;
    const slots: { folder: Folder; stub?: MapStub }[] = page.folders.map(child => ({ folder: child }));
    const after = page.count - page.start - page.folders.length;
    if (page.start > 0) slots.unshift({ folder: { name: "", path: stubPath(folder.path, "before") }, stub: { side: "before", hidden: page.start } });
    if (after > 0) slots.push({ folder: { name: "", path: stubPath(folder.path, "after") }, stub: { side: "after", hidden: after } });
    const arc = parent ? Math.min(Math.PI * 0.88, Math.max(1.25, sector)) : 2 * Math.PI;
    const step = arc / slots.length;
    const rings = ringsFor(slots.length);
    const radius = Math.max(118, NODE_SPACING / (2 * Math.sin(Math.min(Math.PI / 2, rings * step / 2))));
    slots.forEach(({ folder: child, stub: childStub }, index) => {
      const direction = parent ? angle + (index - (slots.length - 1) / 2) * step : -Math.PI / 2 + index * step;
      const ring = radius + (index % rings) * RING_GAP;
      // Scale the horizontal axis to leave room for folder names under the glyphs.
      place(child, x + 1.65 * ring * Math.cos(direction), y + ring * Math.sin(direction), direction, step, node, childStub);
    });
  }
  place(root, 0, 0, 0, 2 * Math.PI);
  return nodes;
}

// Arrow-key navigation: the closest node ahead in that direction, preferring nodes near the straight line.
export function nearestInDirection(nodes: readonly MapNode[], from: MapNode, dx: number, dy: number) {
  let best: MapNode | undefined, bestScore = Infinity;
  for (const node of nodes) {
    const ahead = (node.x - from.x) * dx + (node.y - from.y) * dy;
    const aside = Math.abs((node.x - from.x) * dy - (node.y - from.y) * dx);
    // Only nodes within 60° of the arrow's direction count, so Up never lands on a node beside the current one.
    if (ahead <= 1 || aside > ahead * Math.sqrt(3)) continue;
    const score = ahead + 2 * aside;
    if (score < bestScore) { best = node; bestScore = score; }
  }
  return best;
}

// Type-ahead, as in the file list: the next folder whose name starts with the typed text, else the
// first that contains it. Repeating one letter cycles through the folders that start with it,
// beginning after the current one. `prefix` tells whether the match starts with the text.
export function typeAheadMatch(folders: readonly Folder[], typed: string, current?: string) {
  const repeated = typed.length > 1 && [...typed].every(char => char === typed[0]);
  const query = repeated ? typed[0] : typed;
  const from = repeated || query.length === 1 ? folders.findIndex(folder => folder.path === current) + 1 : 0;
  for (let i = 0; i < folders.length; i++) {
    const folder = folders[(from + i) % folders.length];
    if (startsWith(folder.name, query)) return { ...folder, prefix: true };
  }
  const folder = query.length > 1 ? folders.find(item => contains(item.name, query)) : undefined;
  return folder && { ...folder, prefix: false };
}
