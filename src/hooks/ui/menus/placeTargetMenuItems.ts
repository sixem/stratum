// Shared menu builder for folder-like targets that can be saved as places.
import { folderPathKey, getParentPath, getPathName } from "@/lib";
import { placeKey, type PlaceReference } from "@/lib/placeLocation";
import { openRemotePlace } from "@/modules/remotePlaces";
import type { LinkedPane } from "@/lib/paneLink";
import { writeFileClipboard, writeTextClipboard } from "@/modules/clipboardStore";
import { usePlacesStore } from "@/modules/placesStore";
import type { ContextMenuItem, PlaceContextTarget, Place } from "@/types";
import { showEntryRenamePrompt } from "./showEntryRenamePrompt";

type BuildPlaceTargetMenuItemsOptions = {
  pane: LinkedPane;
  target: PlaceContextTarget | null;
  places: Place[];
  tabActions: ContextMenuItem[];
  onOpenPath?: (path: string) => void;
  onOpenPathNewTab?: (path: string) => void;
  onOpenPathInBackgroundTab?: (path: string) => void;
  otherPane?: { label: string; open: (path: string) => void };
  onSelectTab?: (id: string) => void;
  onRenameFolder: (path: string, name: string) => Promise<unknown>;
  onPasteIntoFolder?: (path: string) => void;
  canPaste: boolean;
  onAddPlace: (path: PlaceReference, name?: string, options?: { pinned?: boolean }) => void;
  onPinPlace: (path: PlaceReference) => void;
  onUnpinPlace: (path: PlaceReference) => void;
  onRemovePlace: (path: PlaceReference) => void;
  onRemoveRecentJump?: (path: string) => void;
  onOpenProperties?: (path: string) => void | Promise<unknown>;
};

export const isSidebarPlaceTarget = (target: PlaceContextTarget | null) =>
  target?.source === "sidebar-place" || target?.source === "sidebar-recent";

const buildAddLabel = (source: PlaceContextTarget["source"]) => {
  if (source === "sidebar-recent") return "Add to places";
  return "Add folder to places";
};

const buildPinLabel = (source: PlaceContextTarget["source"], exists: boolean, pinned: boolean) => {
  if (exists && pinned) return "Unpin from places";
  if (source === "sidebar-recent") return "Pin to places";
  return exists ? "Pin to top" : "Pin to places";
};

export const buildPlaceTargetMenuItems = ({
  target,
  pane,
  places,
  tabActions,
  onOpenPath,
  onOpenPathNewTab,
  onOpenPathInBackgroundTab,
  otherPane,
  onSelectTab,
  onRenameFolder,
  onPasteIntoFolder,
  canPaste,
  onAddPlace,
  onPinPlace,
  onUnpinPlace,
  onRemovePlace,
  onRemoveRecentJump,
  onOpenProperties,
}: BuildPlaceTargetMenuItemsOptions): ContextMenuItem[] => {
  if (!target) return [];
  const path = target.path;
  const items = [...(target.actions ?? []), ...tabActions];
  if (!path) return items;
  if (items.length) items.push({ kind: "divider", id: "place-target-divider-tab" });
  // The folder map supplies its own open commands, since opening a folder there redraws the map.
  const inMap = target.source === "map";
  const existing = places.find(place => placeKey(place) === placeKey(target));
  const isPinned = existing?.pinned === true;
  const remote = target.hostId ? { hostId: target.hostId, path } : undefined;
  const reference = remote ?? path;
  const addOrUpdate = (options?: { pinned?: boolean }) => onAddPlace(reference, target.name, options);

  if (remote) {
    if (isSidebarPlaceTarget(target)) {
      items.push(
        { id: "place-target-open", label: "Open", icon: "open-folder", onSelect: () => openRemotePlace(remote, pane) },
        { id: "place-target-open-new-tab", label: "Open in new tab", icon: "open-new-tab", onSelect: () => openRemotePlace(remote, pane, true) },
        { id: "place-target-copy-path", label: "Copy path", icon: "copy-text", onSelect: () => { void writeTextClipboard(path); } },
        { kind: "divider", id: "place-target-divider-open" },
      );
    }
  } else {
    const hasFolderActions = isSidebarPlaceTarget(target) || target.source === "tab" || inMap;
    const parent = hasFolderActions ? getParentPath(path) : null;
    const hasParent = parent && folderPathKey(parent) !== folderPathKey(path);
    const folderName = getPathName(path);
    const { tabId } = target;
    const open = inMap ? undefined : tabId && onSelectTab ? () => onSelectTab(tabId) :
      onOpenPath ? () => onOpenPath(path) : undefined;
    const navigationStart = items.length;

    if (open) {
      items.push({
        id: "place-target-open",
        label: "Open",
        icon: "open-folder",
        onSelect: open,
      });
    }

    if (onOpenPathNewTab) {
      items.push({
        id: "place-target-open-new-tab",
        label: "Open in new tab",
        icon: "open-new-tab",
        onSelect: () => onOpenPathNewTab(path),
      });
    }

    if (onOpenPathInBackgroundTab) {
      items.push({
        id: "place-target-open-background-tab",
        label: "Open in background tab",
        icon: "open-new-tab",
        onSelect: () => onOpenPathInBackgroundTab(path),
      });
    }

    if (hasFolderActions && otherPane) {
      items.push({
        id: "place-target-open-other-pane",
        label: otherPane.label,
        icon: "open-folder",
        onSelect: () => otherPane.open(path),
      });
    }

    if (hasParent && onOpenPath && !inMap) {
      items.push({
        id: "place-target-open-parent",
        label: "Open parent folder",
        icon: "open-folder",
        onSelect: () => onOpenPath(parent),
      });
    }

    if (items.length > navigationStart) {
      items.push({ kind: "divider", id: "place-target-divider-open" });
    }

    if (hasFolderActions) {
      items.push(
        {
          id: "place-target-copy",
          label: "Copy",
          icon: "copy",
          onSelect: () => { void writeFileClipboard([path], "copy"); },
        },
        {
          id: "place-target-copy-path",
          label: "Copy path",
          icon: "copy-text",
          onSelect: () => { void writeTextClipboard(path); },
        },
      );
      if (onPasteIntoFolder) {
        items.push({
          id: "place-target-paste",
          label: "Paste into folder",
          icon: "paste-into-folder",
          disabled: !canPaste,
          onSelect: () => onPasteIntoFolder(path),
        });
      }
      // The map adds its own rename, which also refreshes the map afterwards.
      if (hasParent && folderName && !inMap) {
        items.push({
          id: "place-target-rename-folder",
          label: "Rename folder…",
          icon: "rename",
          onSelect: () => showEntryRenamePrompt({ path, name: folderName }, onRenameFolder, "Rename folder"),
        });
      }
      items.push({ kind: "divider", id: "place-target-divider-folder" });
    }
  }

  if (target.source === "sidebar-place" && existing) {
    items.push({
      id: "place-target-rename-place",
      label: "Rename place…",
      icon: "rename",
      onSelect: () => showEntryRenamePrompt({ path, name: existing.name },
        (_path, name) => usePlacesStore.getState().renamePlace(reference, name), "Rename place"),
    });
  }

  if (existing) {
    if (target.source === "sidebar-place" && isPinned) {
      const colors = [
        ["Default", undefined], ["Red", "#e36b6b"], ["Orange", "#e9a35b"],
        ["Yellow", "#d8bf62"], ["Green", "#69b985"], ["Blue", "#6c9fe1"], ["Purple", "#ad86d9"],
      ] as const;
      const defaultColor = "rgba(var(--accent-rgb), 0.75)";
      items.push({
        kind: "submenu", id: "place-pin-color", label: "Pin color",
        icon: "pin-shape", iconColor: existing.pinColor ?? defaultColor,
        items: colors.map(([label, color]) => ({
          id: `place-pin-color-${label}`, label, icon: "pin-shape", iconColor: color ?? defaultColor,
          checked: existing.pinColor === color,
          onSelect: () => usePlacesStore.getState().setPinColor(reference, color),
        })),
      });
    }
    items.push({
      id: "place-target-pin-toggle",
      label: buildPinLabel(target.source, true, isPinned),
      icon: isPinned ? "unpin" : "pin",
      onSelect: () => {
        if (isPinned) {
          onUnpinPlace(reference);
        } else {
          onPinPlace(reference);
        }
      },
    });
    items.push({
      id: "place-target-remove",
      label: "Remove from places",
      icon: "remove",
      onSelect: () => onRemovePlace(reference),
    });
  } else {
    items.push({
      id: "place-target-add",
      label: buildAddLabel(target.source),
      icon: "add",
      onSelect: () => addOrUpdate(),
    });
    items.push({
      id: "place-target-pin",
      label: buildPinLabel(target.source, false, false),
      icon: "pin",
      onSelect: () => addOrUpdate({ pinned: true }),
    });
  }

  if (target.source === "sidebar-recent" && onRemoveRecentJump) {
    items.push({ kind: "divider", id: "place-target-divider-recent" });
    items.push({
      id: "place-target-remove-recent",
      label: "Remove from recent jumps",
      icon: "remove",
      onSelect: () => onRemoveRecentJump(path),
    });
  }

  if (!remote && onOpenProperties) {
    items.push({ kind: "divider", id: "place-target-divider-properties" });
    items.push({
      id: "place-target-properties",
      label: "Properties",
      icon: "properties",
      onSelect: () => {
        void onOpenProperties(path);
      },
    });
  }

  return items;
};
