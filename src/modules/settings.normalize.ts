// Normalizes persisted settings payloads into safe, typed values.
import type { ViewMode } from "@/types";
import { coerceHiddenContextMenuActions } from "@/lib/contextMenuVisibility";
import {
  GRID_AUTO_COLUMNS_MAX,
  GRID_AUTO_COLUMNS_MIN,
  GRID_GAP_MAX,
  GRID_GAP_MIN,
  RECENT_MOVE_LIMIT_MAX,
  RECENT_MOVE_LIMIT_MIN,
  SETTINGS_STORAGE_VERSION,
  SIDEBAR_RECENT_LIMIT_MAX,
  SIDEBAR_RECENT_LIMIT_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from "@/constants";
import { coerceKeybinds } from "./keybinds";
import { coerceTerminalTheme } from "./terminalThemes";
import { coerceTerminalFont } from "./terminalFonts";
import { coerceTerminalCursorStyle, coerceTerminalFontSize, coerceTerminalFontWeight, coerceTerminalScrollback } from "./terminalPreferences";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SIDEBAR_HIDDEN_SECTIONS,
  DEFAULT_VIEW_MODE,
  SIDEBAR_SECTION_DEFINITIONS,
} from "./settings.defaults";
import type {
  AccentTheme,
  GridNameEllipsis,
  GridSize,
  Settings,
  SidebarSectionId,
  ThumbnailFit,
  ThumbnailFormat,
} from "./settings.types";

const clampNumber = (value: unknown, fallback: number, min: number, max: number) => {
  if (typeof value !== "number" || Number.isNaN(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
};

const coerceFormat = (value: unknown): ThumbnailFormat => {
  return value === "jpeg" ? "jpeg" : "webp";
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

const coerceAccentTheme = (value: unknown): AccentTheme => {
  switch (value) {
    case "purple":
    case "green":
    case "yellow":
    case "orange":
    case "teal":
    case "white":
    case "red":
      return value;
    default:
      return DEFAULT_SETTINGS.accentTheme;
  }
};

const coerceGridSize = (value: unknown): GridSize => {
  if (value === "large" || value === "normal" || value === "small" || value === "auto") {
    return value;
  }
  return value === "compact" ? "small" : DEFAULT_SETTINGS.gridSize;
};

const coerceGridAutoColumns = (value: unknown): number => {
  return clampNumber(
    value,
    DEFAULT_SETTINGS.gridAutoColumns,
    GRID_AUTO_COLUMNS_MIN,
    GRID_AUTO_COLUMNS_MAX,
  );
};

const coerceGridGap = (value: unknown): number => {
  return clampNumber(value, DEFAULT_SETTINGS.gridGap, GRID_GAP_MIN, GRID_GAP_MAX);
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

const coerceSidebarRecentLimit = (value: unknown) => {
  return clampNumber(
    value,
    DEFAULT_SETTINGS.sidebarRecentLimit,
    SIDEBAR_RECENT_LIMIT_MIN,
    SIDEBAR_RECENT_LIMIT_MAX,
  );
};

export const coerceSettings = (value: Partial<Settings> | null | undefined): Settings => {
  return {
    remoteThumbnails: value?.remoteThumbnails === true,
    confirmRemoteOpen: value?.confirmRemoteOpen !== false,
    remoteVideoThumbnails: value?.remoteVideoThumbnails === true,
    remoteShowHidden: value?.remoteShowHidden !== false,
    autoCheckUpdates: value?.autoCheckUpdates !== false,
    updateDelayHours: value?.updateDelayHours === 0 || value?.updateDelayHours === 72 || value?.updateDelayHours === 168
      ? value.updateDelayHours : DEFAULT_SETTINGS.updateDelayHours,
    sidebarOpen:
      typeof value?.sidebarOpen === "boolean" ? value.sidebarOpen : DEFAULT_SETTINGS.sidebarOpen,
    sidebarWidth: clampNumber(value?.sidebarWidth, DEFAULT_SETTINGS.sidebarWidth, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX),
    sidebarRecentLimit: coerceSidebarRecentLimit(value?.sidebarRecentLimit),
    sidebarSectionOrder: normalizeSidebarSectionOrder(value?.sidebarSectionOrder),
    sidebarHiddenSections: normalizeSidebarHiddenSections(value?.sidebarHiddenSections),
    defaultViewMode: value?.defaultViewMode === "last"
      ? "last" : coerceRememberedViewMode(value?.defaultViewMode) ?? DEFAULT_VIEW_MODE,
    lastUsedViewMode: coerceRememberedViewMode(value?.lastUsedViewMode),
    startupMode: value?.startupMode === "workspace" || value?.startupMode === "start"
      ? value.startupMode : DEFAULT_SETTINGS.startupMode,
    startupWorkspaceId: typeof value?.startupWorkspaceId === "string" && value.startupWorkspaceId.length
      ? value.startupWorkspaceId : DEFAULT_SETTINGS.startupWorkspaceId,
    newTabSort: coerceNewTabSort(value?.newTabSort),
    rememberRecentLocations: typeof value?.rememberRecentLocations === "boolean"
      ? value.rememberRecentLocations : DEFAULT_SETTINGS.rememberRecentLocations,
    showTabNumbers:
      typeof value?.showTabNumbers === "boolean"
        ? value.showTabNumbers
        : DEFAULT_SETTINGS.showTabNumbers,
    fixedWidthTabs:
      typeof value?.fixedWidthTabs === "boolean"
        ? value.fixedWidthTabs
        : DEFAULT_SETTINGS.fixedWidthTabs,
    animateTabChanges:
      typeof value?.animateTabChanges === "boolean"
        ? value.animateTabChanges
        : DEFAULT_SETTINGS.animateTabChanges,
    wrapTabNavigation: value?.wrapTabNavigation !== false,
    tabDropSubfolders:
      typeof value?.tabDropSubfolders === "boolean"
        ? value.tabDropSubfolders
        : DEFAULT_SETTINGS.tabDropSubfolders,
    tabDropParentFolder:
      typeof value?.tabDropParentFolder === "boolean"
        ? value.tabDropParentFolder
        : DEFAULT_SETTINGS.tabDropParentFolder,
    showRecycleBinButton:
      typeof value?.showRecycleBinButton === "boolean"
        ? value.showRecycleBinButton
        : DEFAULT_SETTINGS.showRecycleBinButton,
    showDriveToggle:
      typeof value?.showDriveToggle === "boolean"
        ? value.showDriveToggle
        : DEFAULT_SETTINGS.showDriveToggle,
    collapseDrivePickerOnBlur:
      typeof value?.collapseDrivePickerOnBlur === "boolean"
        ? value.collapseDrivePickerOnBlur
        : DEFAULT_SETTINGS.collapseDrivePickerOnBlur,
    showTopbarFolderChevrons:
      typeof value?.showTopbarFolderChevrons === "boolean"
        ? value.showTopbarFolderChevrons
        : DEFAULT_SETTINGS.showTopbarFolderChevrons,
    showWorkProgressFill: value?.showWorkProgressFill !== false,
    smoothScroll:
      typeof value?.smoothScroll === "boolean"
        ? value.smoothScroll
        : DEFAULT_SETTINGS.smoothScroll,
    deferOffscreenRemovals: value?.deferOffscreenRemovals === true,
    smartTabJump:
      typeof value?.smartTabJump === "boolean"
        ? value.smartTabJump
        : DEFAULT_SETTINGS.smartTabJump,
    terminalTabNavigation: value?.terminalTabNavigation === true,
    fullWidthBreadcrumbs: value?.fullWidthBreadcrumbs === true,
    accentTheme: coerceAccentTheme(value?.accentTheme),
    pinShape: value?.pinShape === "square" || value?.pinShape === "diamond" || value?.pinShape === "asterisk" || value?.pinShape === "pill"
      ? value.pinShape : DEFAULT_SETTINGS.pinShape,
    terminalTheme: coerceTerminalTheme(value?.terminalTheme),
    terminalFontFamily: coerceTerminalFont(value?.terminalFontFamily),
    terminalFontSize: coerceTerminalFontSize(value?.terminalFontSize),
    terminalFontWeight: coerceTerminalFontWeight(value?.terminalFontWeight),
    terminalCursorStyle: coerceTerminalCursorStyle(value?.terminalCursorStyle),
    terminalScrollback: coerceTerminalScrollback(value?.terminalScrollback),
    darkMode:
      typeof value?.darkMode === "boolean" ? value.darkMode : DEFAULT_SETTINGS.darkMode,
    categoryTinting:
      typeof value?.categoryTinting === "boolean"
        ? value.categoryTinting
        : DEFAULT_SETTINGS.categoryTinting,
    showParentEntry:
      typeof value?.showParentEntry === "boolean"
        ? value.showParentEntry
        : DEFAULT_SETTINGS.showParentEntry,
    keepFilterOnNavigation:
      typeof value?.keepFilterOnNavigation === "boolean"
        ? value.keepFilterOnNavigation
        : DEFAULT_SETTINGS.keepFilterOnNavigation,
    confirmDelete:
      typeof value?.confirmDelete === "boolean"
        ? value.confirmDelete
        : DEFAULT_SETTINGS.confirmDelete,
    confirmClose:
      typeof value?.confirmClose === "boolean"
        ? value.confirmClose
        : DEFAULT_SETTINGS.confirmClose,
    warnOnUnsavedWorkspaces:
      typeof value?.warnOnUnsavedWorkspaces === "boolean"
        ? value.warnOnUnsavedWorkspaces
        : DEFAULT_SETTINGS.warnOnUnsavedWorkspaces,
    ambientBackground:
      typeof value?.ambientBackground === "boolean"
        ? value.ambientBackground
        : DEFAULT_SETTINGS.ambientBackground,
    blurOverlays:
      typeof value?.blurOverlays === "boolean"
        ? value.blurOverlays
        : DEFAULT_SETTINGS.blurOverlays,
    showTooltips: value?.showTooltips !== false,
    keybinds: coerceKeybinds(value?.keybinds),
    gridSize: coerceGridSize(value?.gridSize),
    // Profiles saved before this setting used shared sizing.
    rememberTabGridSize: value?.rememberTabGridSize === true,
    gridAutoColumns: coerceGridAutoColumns(value?.gridAutoColumns),
    gridGap: coerceGridGap(value?.gridGap),
    gridRounded:
      typeof value?.gridRounded === "boolean"
        ? value.gridRounded
        : DEFAULT_SETTINGS.gridRounded,
    gridCentered:
      typeof value?.gridCentered === "boolean"
        ? value.gridCentered
        : DEFAULT_SETTINGS.gridCentered,
    gridShowSize:
      typeof value?.gridShowSize === "boolean"
        ? value.gridShowSize
        : DEFAULT_SETTINGS.gridShowSize,
    gridShowExtension:
      typeof value?.gridShowExtension === "boolean"
        ? value.gridShowExtension
        : DEFAULT_SETTINGS.gridShowExtension,
    gridNameEllipsis: coerceGridNameEllipsis(value?.gridNameEllipsis),
    gridNameHideExtension:
      typeof value?.gridNameHideExtension === "boolean"
        ? value.gridNameHideExtension
        : DEFAULT_SETTINGS.gridNameHideExtension,
    listDensity: value?.listDensity === "compact" ? "compact" : DEFAULT_SETTINGS.listDensity,
    listShowSize: value?.listShowSize !== false,
    listShowModified: value?.listShowModified !== false,
    menuUseWindowsForItems: value?.menuUseWindowsForItems === true,
    menuOpenPwsh:
      typeof value?.menuOpenPwsh === "boolean"
        ? value.menuOpenPwsh
        : DEFAULT_SETTINGS.menuOpenPwsh,
    menuOpenWsl:
      typeof value?.menuOpenWsl === "boolean"
        ? value.menuOpenWsl
        : DEFAULT_SETTINGS.menuOpenWsl,
    menuShowConvert:
      typeof value?.menuShowConvert === "boolean"
        ? value.menuShowConvert
        : DEFAULT_SETTINGS.menuShowConvert,
    menuPaneTransfers: value?.menuPaneTransfers === true,
    menuSelectionActions: value?.menuSelectionActions === true,
    menuOpenBackgroundTab: value?.menuOpenBackgroundTab === true,
    hiddenContextMenuActions: coerceHiddenContextMenuActions(value?.hiddenContextMenuActions),
    rememberMoveDestinations: value?.rememberMoveDestinations === true,
    recentMoveLimit: clampNumber(
      value?.recentMoveLimit, DEFAULT_SETTINGS.recentMoveLimit, RECENT_MOVE_LIMIT_MIN, RECENT_MOVE_LIMIT_MAX,
    ),
    indexedSearchEnabled:
      typeof value?.indexedSearchEnabled === "boolean"
        ? value.indexedSearchEnabled
        : DEFAULT_SETTINGS.indexedSearchEnabled,
    excludedIndexedDrives: coerceExcludedIndexedDrives(value?.excludedIndexedDrives),
    thumbnailsEnabled:
      typeof value?.thumbnailsEnabled === "boolean"
        ? value.thumbnailsEnabled
        : DEFAULT_SETTINGS.thumbnailsEnabled,
    thumbnailSize: clampNumber(value?.thumbnailSize, DEFAULT_SETTINGS.thumbnailSize, 96, 320),
    thumbnailQuality: clampNumber(
      value?.thumbnailQuality,
      DEFAULT_SETTINGS.thumbnailQuality,
      50,
      95,
    ),
    thumbnailFormat: coerceFormat(value?.thumbnailFormat),
    thumbnailFolders:
      typeof value?.thumbnailFolders === "boolean"
        ? value.thumbnailFolders
        : DEFAULT_SETTINGS.thumbnailFolders,
    thumbnailVideos:
      typeof value?.thumbnailVideos === "boolean"
        ? value.thumbnailVideos
        : DEFAULT_SETTINGS.thumbnailVideos,
    thumbnailSvgs:
      typeof value?.thumbnailSvgs === "boolean"
        ? value.thumbnailSvgs
        : DEFAULT_SETTINGS.thumbnailSvgs,
    thumbnailCacheMb: clampNumber(
      value?.thumbnailCacheMb,
      DEFAULT_SETTINGS.thumbnailCacheMb,
      128,
      4096,
    ),
    thumbnailFit: coerceThumbnailFit(value?.thumbnailFit),
    thumbnailAppIcons:
      typeof value?.thumbnailAppIcons === "boolean"
        ? value.thumbnailAppIcons
        : DEFAULT_SETTINGS.thumbnailAppIcons,
    videoAutoplay: typeof value?.videoAutoplay === "boolean" ? value.videoAutoplay : DEFAULT_SETTINGS.videoAutoplay,
    galleryAudio: typeof value?.galleryAudio === "boolean" ? value.galleryAudio : DEFAULT_SETTINGS.galleryAudio,
    galleryUpscale: typeof value?.galleryUpscale === "boolean" ? value.galleryUpscale : DEFAULT_SETTINGS.galleryUpscale,
    ffmpegPath:
      typeof value?.ffmpegPath === "string" ? value.ffmpegPath : DEFAULT_SETTINGS.ffmpegPath,
  };
};

// Map pre-v11 grid size labels to the new small/normal/large set.
export const normalizeLegacySettings = (
  settings: Partial<Settings>,
  version: number | undefined,
): Partial<Settings> => {
  if (version != null && version >= SETTINGS_STORAGE_VERSION) return settings;
  let next = settings;
  if (version == null || version < 11) {
    const legacyGridSize = next.gridSize as string | undefined;
    if (legacyGridSize === "large") {
      next = { ...next, gridSize: "normal" };
    } else if (legacyGridSize === "compact") {
      next = { ...next, gridSize: "small" };
    }
  }
  if (!("sidebarHiddenSections" in next)) {
    const showTips =
      typeof (next as { sidebarShowTips?: boolean }).sidebarShowTips === "boolean"
        ? (next as { sidebarShowTips?: boolean }).sidebarShowTips
        : true;
    next = {
      ...next,
      sidebarHiddenSections: showTips ? DEFAULT_SIDEBAR_HIDDEN_SECTIONS : ["tips"],
    };
  }
  return next;
};
