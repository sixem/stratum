// Apply profile migrations before decoding individual preferences.
import { SETTINGS_STORAGE_VERSION } from "@/constants";
import { DEFAULT_SIDEBAR_HIDDEN_SECTIONS } from "./settings.preferences";
import type { Settings } from "./settings.types";
export { coerceSettings, coerceRememberedViewMode, normalizeSidebarSectionOrder, normalizeSidebarHiddenSections } from "./settings.preferences";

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
