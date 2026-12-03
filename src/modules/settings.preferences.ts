// Defaults, stored-value decoders, and backup policy for every preference.
import type { ViewMode } from "@/types";
import { coerceHiddenContextMenuActions } from "@/lib/contextMenuVisibility";
import {
  GRID_AUTO_COLUMNS_DEFAULT,
  GRID_AUTO_COLUMNS_MAX,
  GRID_AUTO_COLUMNS_MIN,
  GRID_GAP_DEFAULT,
  GRID_GAP_MAX,
  GRID_GAP_MIN,
  RECENT_MOVE_LIMIT_MAX,
  RECENT_MOVE_LIMIT_MIN,
  SIDEBAR_RECENT_LIMIT_MAX,
  SIDEBAR_RECENT_LIMIT_MIN,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from "@/constants";
import { DEFAULT_KEYBINDS, coerceKeybinds } from "./keybinds";
import { DEFAULT_TERMINAL_THEME, coerceTerminalTheme } from "./terminalThemes";
import { coerceTerminalFont } from "./terminalFonts";
import {
  DEFAULT_TERMINAL_CURSOR_STYLE, DEFAULT_TERMINAL_FONT_SIZE, DEFAULT_TERMINAL_FONT_WEIGHT, DEFAULT_TERMINAL_SCROLLBACK,
  coerceTerminalCursorStyle, coerceTerminalFontSize, coerceTerminalFontWeight, coerceTerminalScrollback,
} from "./terminalPreferences";
import type {
  GridNameEllipsis,
  GridSize,
  Settings,
  SidebarSectionId,
  ThumbnailFit,
} from "./settings.types";

export const SIDEBAR_SECTION_DEFINITIONS: { id: SidebarSectionId; label: string }[] = [
  { id: "places", label: "Places" },
  { id: "recent", label: "Recent jumps" },
  { id: "tips", label: "Tips" },
];

export const DEFAULT_SIDEBAR_SECTION_ORDER = SIDEBAR_SECTION_DEFINITIONS.map(
  (item) => item.id,
);
export const DEFAULT_SIDEBAR_HIDDEN_SECTIONS: SidebarSectionId[] = [];
export const DEFAULT_VIEW_MODE = "thumbs";

const clampNumber = (value: unknown, fallback: number, min: number, max: number) => {
  if (typeof value !== "number" || Number.isNaN(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
};

const coerceExcludedIndexedDrives = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const roots = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const root = item.trim().replace(/[\\/]+$/, "");
    if (/^[a-z]:$/i.test(root)) roots.add(root.toUpperCase() + "\\");
  }
  return [...roots].sort();
};

const coerceThumbnailFit = (value: unknown): ThumbnailFit => {
  return value === "contain" ? "contain" : "cover";
};

export const coerceRememberedViewMode = (value: unknown): ViewMode | null =>
  value === "list" || value === "thumbs" ? value : null;

const coerceNewTabSort = (value: unknown): Settings["newTabSort"] => {
  if (!value || typeof value !== "object") return null;
  const { key, dir } = value as Partial<NonNullable<Settings["newTabSort"]>>;
  if (key !== "name" && key !== "modified" && key !== "size") return null;
  return dir === "asc" || dir === "desc" ? { key, dir } : null;
};

const coerceGridSize = (value: unknown): GridSize => {
  if (value === "large" || value === "normal" || value === "small" || value === "auto") {
    return value;
  }
  return value === "compact" ? "small" : "auto";
};

const coerceGridNameEllipsis = (value: unknown): GridNameEllipsis => {
  return value === "middle" ? "middle" : "end";
};

const isSidebarSectionId = (value: unknown): value is SidebarSectionId => {
  return SIDEBAR_SECTION_DEFINITIONS.some((item) => item.id === value);
};

export const normalizeSidebarSectionOrder = (value: unknown): SidebarSectionId[] => {
  const next: SidebarSectionId[] = [];
  const seen = new Set<SidebarSectionId>();
  if (Array.isArray(value)) {
    value.forEach((item) => {
      if (!isSidebarSectionId(item)) return;
      if (seen.has(item)) return;
      seen.add(item);
      next.push(item);
    });
  }
  SIDEBAR_SECTION_DEFINITIONS.forEach((item) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    next.push(item.id);
  });
  return next;
};

export const normalizeSidebarHiddenSections = (value: unknown): SidebarSectionId[] => {
  const hidden: SidebarSectionId[] = [];
  if (!Array.isArray(value)) return hidden;
  const seen = new Set<SidebarSectionId>();
  value.forEach((item) => {
    if (!isSidebarSectionId(item)) return;
    if (seen.has(item)) return;
    seen.add(item);
    hidden.push(item);
  });
  return hidden;
};

type Preference<T> = {
  initial: T;
  decode: (raw: unknown) => T;
  backup: "portable" | "machine";
};

const portable = <T>(initial: T, decode: (raw: unknown) => T) =>
  ({ initial, decode, backup: "portable" as const });
const flag = (initial: boolean, missing = initial) =>
  portable(initial, raw => typeof raw === "boolean" ? raw : missing);
const bounded = (initial: number, min: number, max: number) =>
  portable(initial, raw => clampNumber(raw, initial, min, max));
const choice = <const T extends string | number>(initial: T, ...others: T[]) =>
  portable(initial, raw => others.find(option => option === raw) ?? initial);

const preferences = {
  remoteThumbnails: flag(false),
  confirmRemoteOpen: flag(true),
  remoteVideoThumbnails: flag(false),
  remoteShowHidden: flag(true),
  autoCheckUpdates: flag(true),
  updateDelayHours: choice(24, 0, 72, 168),
  sidebarOpen: flag(true),
  sidebarWidth: bounded(SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX),
  sidebarRecentLimit: bounded(10, SIDEBAR_RECENT_LIMIT_MIN, SIDEBAR_RECENT_LIMIT_MAX),
  sidebarSectionOrder: portable(DEFAULT_SIDEBAR_SECTION_ORDER, normalizeSidebarSectionOrder),
  sidebarHiddenSections: portable(DEFAULT_SIDEBAR_HIDDEN_SECTIONS, normalizeSidebarHiddenSections),
  defaultViewMode: choice(DEFAULT_VIEW_MODE, "list", "last"),
  lastUsedViewMode: portable(null, coerceRememberedViewMode),
  startupMode: choice("resume", "workspace", "start"),
  startupWorkspaceId: portable(null, raw => typeof raw === "string" && raw.length ? raw : null),
  newTabSort: portable(null, coerceNewTabSort),
  rememberRecentLocations: flag(true),
  showTabNumbers: flag(false),
  fixedWidthTabs: flag(false),
  animateTabChanges: flag(false),
  wrapTabNavigation: flag(true),
  tabDropSubfolders: flag(false),
  tabDropParentFolder: flag(false),
  showRecycleBinButton: flag(false),
  showDriveToggle: flag(true),
  collapseDrivePickerOnBlur: flag(false),
  showDriveDetails: flag(true),
  showTopbarFolderChevrons: flag(true),
  fullWidthBreadcrumbs: flag(false),
  showWorkProgressFill: flag(true),
  smoothScroll: flag(false),
  deferOffscreenRemovals: flag(false),
  smartTabJump: flag(true),
  terminalTabNavigation: flag(false),
  accentTheme: choice("red", "purple", "green", "yellow", "orange", "teal", "white"),
  pinShape: choice("circle", "square", "diamond", "asterisk", "pill"),
  terminalTheme: portable(DEFAULT_TERMINAL_THEME, coerceTerminalTheme),
  terminalFontFamily: portable(null, coerceTerminalFont),
  terminalFontSize: portable(DEFAULT_TERMINAL_FONT_SIZE, coerceTerminalFontSize),
  terminalFontWeight: portable(DEFAULT_TERMINAL_FONT_WEIGHT, coerceTerminalFontWeight),
  terminalCursorStyle: portable(DEFAULT_TERMINAL_CURSOR_STYLE, coerceTerminalCursorStyle),
  terminalScrollback: portable(DEFAULT_TERMINAL_SCROLLBACK, coerceTerminalScrollback),
  darkMode: flag(false),
  categoryTinting: flag(false),
  showParentEntry: flag(true),
  showHiddenItems: flag(false),
  keepFilterOnNavigation: flag(false),
  confirmDelete: flag(true),
  confirmClose: flag(true),
  warnOnUnsavedWorkspaces: flag(true),
  ambientBackground: flag(false),
  blurOverlays: flag(true),
  showTooltips: flag(true),
  keybinds: portable(DEFAULT_KEYBINDS, coerceKeybinds),
  gridSize: portable("auto", coerceGridSize),
  // Profiles predating per-tab sizing keep shared sizing.
  rememberTabGridSize: flag(true, false),
  gridAutoColumns: bounded(GRID_AUTO_COLUMNS_DEFAULT, GRID_AUTO_COLUMNS_MIN, GRID_AUTO_COLUMNS_MAX),
  gridGap: bounded(GRID_GAP_DEFAULT, GRID_GAP_MIN, GRID_GAP_MAX),
  gridRounded: flag(true),
  gridCentered: flag(true),
  gridShowSize: flag(true),
  gridShowExtension: flag(true),
  gridNameEllipsis: portable("middle", coerceGridNameEllipsis),
  gridNameHideExtension: flag(false),
  listDensity: choice("comfortable", "compact"),
  listShowSize: flag(true),
  listShowModified: flag(true),
  menuUseWindowsForItems: flag(false),
  menuOpenPwsh: flag(true),
  menuOpenWsl: flag(false),
  menuShowConvert: flag(true),
  menuPaneTransfers: flag(false),
  menuSelectionActions: flag(false),
  menuOpenBackgroundTab: flag(false),
  hiddenContextMenuActions: portable([], coerceHiddenContextMenuActions),
  rememberMoveDestinations: flag(false),
  recentMoveLimit: bounded(8, RECENT_MOVE_LIMIT_MIN, RECENT_MOVE_LIMIT_MAX),
  indexedSearchEnabled: flag(false),
  excludedIndexedDrives: portable([], coerceExcludedIndexedDrives),
  thumbnailsEnabled: flag(true),
  thumbnailSize: bounded(224, 96, 320),
  thumbnailQuality: bounded(80, 50, 95),
  thumbnailFormat: choice("webp", "jpeg"),
  thumbnailFolders: flag(true),
  thumbnailVideos: flag(true),
  thumbnailSvgs: flag(false),
  thumbnailCacheMb: bounded(512, 128, 4096),
  thumbnailFit: portable("contain", coerceThumbnailFit),
  thumbnailAppIcons: flag(true),
  videoAutoplay: flag(true),
  galleryAudio: flag(false),
  galleryUpscale: flag(false),
  ffmpegPath: { initial: "", decode: (raw: unknown) => typeof raw === "string" ? raw : "", backup: "machine" },
} satisfies { [K in keyof Settings]: Preference<Settings[K]> };

const keys = Object.keys(preferences) as (keyof Settings)[];
type PortableKey = { [K in keyof Settings]: typeof preferences[K]["backup"] extends "portable" ? K : never }[keyof Settings];
export type PortableSettings = Pick<Settings, PortableKey>;
const portableKeys = keys.filter((key): key is PortableKey => preferences[key].backup === "portable");

// Object.fromEntries loses the key/value relationship preserved by the exhaustive schema above.
function collect<K extends keyof Settings>(keys: readonly K[], read: (key: K) => Settings[K]): Pick<Settings, K> {
  return Object.fromEntries(keys.map(key => [key, read(key)])) as Pick<Settings, K>;
}

export const DEFAULT_SETTINGS: Settings = collect(keys, key => preferences[key].initial);
export const coerceSettings = (value: Partial<Settings> | null | undefined): Settings =>
  collect(keys, key => preferences[key].decode(value?.[key]));
export const persistedSettings = (settings: Settings): Settings => collect(keys, key => settings[key]);
export const portableSettings = (settings: Settings): PortableSettings => collect(portableKeys, key => settings[key]);
export const restorePortableSettings = (incoming: PortableSettings, local: Settings): Settings =>
  ({ ...persistedSettings(local), ...collect(portableKeys, key => incoming[key]) });
