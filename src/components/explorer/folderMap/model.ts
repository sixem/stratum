// The map retains one page per open branch. History owns only the camera and branch choices.
import type { FolderMapVisit } from "@/types/tabs";

export const PAGE_SIZE = 8;
export const MAX_BRANCHES = 12;
export type Folder = { name: string; path: string; isSymlink?: boolean };
export type FolderPage = { folders: Folder[]; index: number; count: number };
export type Branch = { parent: string | null; index: number };
export type Camera = { x: number; y: number; scale: number };
type Snapshot = { camera?: Camera; selected: string; branches: Map<string, Branch> };
const snapshots = new WeakMap<FolderMapVisit, Snapshot>();

export function mapSnapshot(visit: FolderMapVisit): Snapshot {
  let state = snapshots.get(visit);
  if (!state) {
    state = { selected: visit.path, branches: new Map([[visit.path, { parent: null, index: 0 }]]) };
    snapshots.set(visit, state);
  }
  return state;
}

// Only the requested page (or the new last page after a removal) survives this scan.
export function folderPage(entries: Iterable<Folder & { isDir: boolean }>, index: number): FolderPage {
  let count = 0;
  const window: Folder[] = [];
  const start = index * PAGE_SIZE;
  for (const entry of entries) {
    if (!entry.isDir) continue;
    if (count < start + PAGE_SIZE) window[count % PAGE_SIZE] = entry;
    count++;
  }
  const last = Math.max(0, Math.ceil(count / PAGE_SIZE) - 1);
  const page = Math.min(index, last);
  const folders = window.slice(0, Math.min(PAGE_SIZE, count - page * PAGE_SIZE))
    .map(({ name, path, isSymlink }) => ({ name, path, isSymlink }));
  return { folders, index: page, count };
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

export type MapNode = Folder & { x: number; y: number; parent?: MapNode; page?: FolderPage };

// Place each parent between its outermost children, leaving enough space for labels and page controls.
export function layoutMap(root: Folder, pageFor: (path: string) => FolderPage | undefined) {
  const nodes: MapNode[] = [];
  const seen = new Set<string>();
  let row = 0;
  function place(folder: Folder, x: number, parent?: MapNode): MapNode {
    const page = pageFor(folder.path);
    const node: MapNode = { ...folder, x, y: 0, parent, page };
    nodes.push(node);
    seen.add(folder.path);
    const children = page?.folders.filter(child => !seen.has(child.path)).map(child => place(child, x + 204, node));
    if (children?.length) {
      node.y = (children[0].y + children[children.length - 1].y) / 2;
    } else node.y = row++ * 78;
    return node;
  }
  const middle = place(root, 0).y;
  for (const node of nodes) node.y -= middle;
  return nodes;
}
