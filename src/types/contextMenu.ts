// Shared shapes for context menu state and items.
import type { PointerEvent } from "react";
import type { FileEntry } from "./fs";

export type EntryContextTarget = Pick<FileEntry, "name" | "path" | "isDir">;

export type PlaceContextSource =
  | "sidebar-place"
  | "sidebar-recent"
  | "crumb"
  | "tab"
  | "entry"
  | "map";

export type PlaceContextTarget = {
  hostId?: string;
  name: string;
  path: string;
  source: PlaceContextSource;
  tabId?: string;
  // Items the source view adds above the shared folder actions (the folder map's own commands).
  actions?: ContextMenuItem[];
};

// What a file pane offers the folder map: the shared folder menu (by pointer or keyboard) and folder rename.
export type FolderMapCommands = {
  openMenu: (event: PointerEvent, target: PlaceContextTarget) => void;
  closeMenuOnPress: (event: PointerEvent, target: PlaceContextTarget) => void;
  // `native` opens the Windows menu, as Shift+F10 does elsewhere in the app.
  openMenuAt: (target: PlaceContextTarget, point: { x: number; y: number }, native: boolean) => void;
  // `onRenamed` runs after a successful rename, so the map can read the parent folder again.
  renameFolder: (path: string, onRenamed?: () => void) => void;
};

export type ContextMenuIcon =
  | "open"
  | "open-external"
  | "open-folder"
  | "open-gallery"
  | "open-new-tab"
  | "open-with"
  | "new-folder"
  | "new-file"
  | "paste"
  | "paste-into-folder"
  | "terminal"
  | "anchor"
  | "split-tab"
  | "separate-tabs"
  | "pin"
  | "unpin"
  | "pin-shape"
  | "add"
  | "remove"
  | "hide"
  | "refresh"
  | "convert"
  | "quick-convert"
  | "cut"
  | "copy"
  | "copy-text"
  | "delete"
  | "rename"
  | "select-same-extension"
  | "invert-selection"
  | "properties"
  | "more-options";

export type ContextMenuItem =
  | {
      kind?: "item";
      id: string;
      label: string;
      onSelect: () => void;
      active?: boolean;
      checked?: boolean;
      hint?: string;
      tooltip?: string;
      disabled?: boolean;
      icon?: ContextMenuIcon;
      iconColor?: string;
      iconUrl?: string;
    }
  | {
      kind: "submenu";
      id: string;
      label: string;
      items: ContextMenuItem[];
      wide?: boolean;
      hint?: string;
      disabled?: boolean;
      icon?: ContextMenuIcon;
      iconColor?: string;
    }
  | {
      kind: "divider";
      id: string;
    };
