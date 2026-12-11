// Context menu items for a remote listing: the background menu, and the menu
// for an entry or the selection it belongs to.
import { buildPaneTransferItems } from "@/hooks/ui/menus/entryMenu/buildPaneTransferItems";
import { buildEntryOpenItems } from "@/hooks/ui/menus/entryMenu/buildEntryOpenItems";
import { buildEntryRenameItems } from "@/hooks/ui/menus/entryMenu/buildEntryRenameItems";
import type { usePaneTransferCommand } from "@/hooks/ui/menus/usePaneTransferCommand";
import { useCreateEntryPrompt } from "@/hooks/ui/app/useCreateEntryPrompt";
import { isPreviewableEntry } from "@/lib/fileKind";
import { writeTextClipboard } from "@/modules/clipboardStore";
import { usePlacesStore } from "@/modules/placesStore";
import { useRemoteHosts } from "@/modules/remoteHosts";
import type { ContextMenuItem } from "@/types";
import { entriesForPaths } from "../virtualPane/entriesForPaths";
import { showLocalCopies } from "./LocalCopies";
import type { RemoteEntry } from "./remoteDirectory";
import { showRemoteError } from "./remoteErrors";
import { showRemoteProperties } from "./RemoteProperties";
import type { useRemoteOperations } from "./useRemoteOperations";
import { resolveRemoteLink } from "./useRemoteLinks";

type Options = {
  // The open menu, with the entry it was opened on; no path is the background.
  menu: { path?: string } | null;
  path: string;
  hostId: string;
  sessionId: number;
  entries: RemoteEntry[];
  entryByPath: Map<string, RemoteEntry>;
  selected: Set<string>;
  backgroundMenu: ContextMenuItem[];
  canPaste: boolean;
  galleryAudio: boolean;
  menuPaneTransfers: boolean;
  ops: ReturnType<typeof useRemoteOperations>;
  paneTransfer: ReturnType<typeof usePaneTransferCommand>;
  openFile: (path: string) => void;
  openGallery: (path: string) => void;
  onNavigate: (path: string) => void;
  onOpenTab: (path: string) => void;
  copySelection: (paths: string[], mode?: "copy" | "move") => void;
  paste: (destination?: string) => void;
  quickMove: (items: RemoteEntry[]) => unknown;
  createFolderAndOpen: (folder: string, name: string) => Promise<void>;
};

export function useRemoteEntryMenu({
  menu, path, hostId, sessionId, entries, entryByPath, selected, backgroundMenu, canPaste, galleryAudio,
  menuPaneTransfers, ops, paneTransfer, openFile, openGallery, onNavigate, onOpenTab, copySelection, paste,
  quickMove, createFolderAndOpen,
}: Options): ContextMenuItem[] {
  const createPrompt = useCreateEntryPrompt();
  const menuPath = menu?.path;
  const pinPath = menuPath ?? path;
  const savedPlace = usePlacesStore(state => state.places.find(place => place.hostId === hostId && place.path === pinPath));
  const pinItem: ContextMenuItem = {
    id: "place-target-pin-toggle", label: savedPlace?.pinned ? "Unpin from places" : "Pin to places",
    icon: savedPlace?.pinned ? "unpin" : "pin",
    onSelect: () => {
      const store = usePlacesStore.getState();
      if (savedPlace?.pinned) store.unpinPlace(savedPlace);
      else store.addPlace({ hostId, path: pinPath }, undefined, { pinned: true });
    },
  };
  const menuEntry = menuPath ? entryByPath.get(menuPath) : undefined;
  const menuEntries = !menuEntry ? [] : selected.has(menuEntry.path)
    ? entriesForPaths(selected, entryByPath) : [menuEntry];
  const menuPaths = menuEntries.map(entry => entry.path);
  const showCreate = (folder: string, kind: "file" | "folder") => createPrompt({
    kind, parentPath: folder, preserveWhitespace: true,
    onCreate: (target, name) => ops.create(target, name, kind === "folder"),
    onCreateAndGo: kind === "folder" ? createFolderAndOpen : undefined,
  });
  if (!menu) return [];
  if (!menuPath) return [...backgroundMenu, pinItem];
  if (!menuEntry) return [];
  return [
    ...buildEntryOpenItems({ target: menuEntry, targetCount: menuPaths.length, onOpenEntry: openFile,
      onOpenDir: onNavigate, onOpenDirNewTab: onOpenTab,
      onOpenGallery: !menuEntry.isSymlink && isPreviewableEntry(menuEntry, galleryAudio) ? openGallery : undefined,
      galleryPath: menuEntry.path }),
    ...(!menuEntry.isDir && menuPaths.length === 1 ? [{ id: "local-copies", label: "Show local copies…", icon: "open-folder" as const,
      onSelect: () => {
        const host = useRemoteHosts.getState().profiles.find(profile => profile.id === hostId)?.destination;
        if (!host) { showLocalCopies(); return; }
        if (!menuEntry.isSymlink) { showLocalCopies({ profileId: hostId, host, path: menuEntry.path }); return; }
        void resolveRemoteLink(hostId, sessionId, menuEntry.path).then(result => {
          if (result.kind === "file") showLocalCopies({ profileId: hostId, host, path: result.path });
        }).catch(error => showRemoteError("Couldn't resolve symbolic link", error));
      } }] : []),
    ...(menuEntry.isDir && menuPaths.length === 1 ? [pinItem] : []),
    ...(menuEntry.isDir && !menuEntry.isSymlink && menuPaths.length === 1 ? [
      { id: "new-folder", label: "New folder", icon: "new-folder" as const, onSelect: () => showCreate(menuEntry.path, "folder") },
      { id: "new-file", label: "New file", icon: "new-file" as const, onSelect: () => showCreate(menuEntry.path, "file") },
    ] : []),
    { id: "entry-cut", icon: "cut", label: "Cut", onSelect: () => copySelection(menuPaths, "move") },
    { id: "copy", icon: "copy", label: "Copy", onSelect: () => copySelection(menuPaths) },
    // Same submenu ID as local entries so the menu visibility settings apply to both.
    { kind: "submenu", id: "entry-copy-as-text", label: "Copy as text", icon: "copy-text", items: [
      { id: "entry-copy-full-paths", label: menuEntries.length === 1 ? "Full path" : "Full paths", icon: "copy",
        onSelect: () => { void writeTextClipboard(menuEntries.map(entry => entry.path).join("\r\n")); } },
      { id: "entry-copy-file-names", label: menuEntries.length === 1 ? "File name" : "File names", icon: "copy",
        onSelect: () => { void writeTextClipboard(menuEntries.map(entry => entry.name).join("\r\n")); } },
    ] },
    { id: "entry-quick-move", label: "Quick Move…", icon: "paste-into-folder", onSelect: () => quickMove(menuEntries) },
    ...(menuEntry.isDir && !menuEntry.isSymlink && menuPaths.length === 1 ? [{ id: "paste", icon: "paste-into-folder" as const,
      label: "Paste into folder", disabled: !canPaste, onSelect: () => paste(menuEntry.path) }] : []),
    ...(menuPaneTransfers ? buildPaneTransferItems(paneTransfer(menuPaths)) : []),
    ...buildEntryRenameItems({ target: menuEntry, hasTargets: true, multiple: menuPaths.length > 1,
      onRenameEntry: () => menuPaths.length === 1 ? ops.startRename(menuEntry) : ops.startBatchRename(entries.filter(entry => selected.has(entry.path)))}),
    { id: "entry-delete", label: "Delete", icon: "delete", onSelect: () => ops.deleteEntries(menuEntries) },
    { kind: "divider", id: "entry-divider-properties" },
    { id: "entry-properties", label: "Properties", icon: "properties", disabled: menuPaths.length !== 1,
      onSelect: () => showRemoteProperties({ profileId: hostId, sessionId, path: menuEntry.path }) },
  ];
}
