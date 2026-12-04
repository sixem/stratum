// Settings store wiring for persistence and updates.
import { createWithEqualityFn } from "zustand/traditional";
import {
  BOTTOM_PANE_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  SETTINGS_STORAGE_VERSION,
} from "@/constants/settings";
import { coerceKeybinds, DEFAULT_KEYBINDS } from "./keybinds";
import { DEFAULT_SETTINGS, DEFAULT_VIEW_MODE } from "./settings.defaults";
import { coerceRememberedViewMode, coerceSettings, normalizeLegacySettings } from "./settings.normalize";
import { persistedSettings } from "./settings.preferences";
import type { Settings } from "./settings.types";

type SettingsStore = Settings & {
  setSettings: (next: Settings) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  resetSettings: () => void;
};

type StoredSettings = {
  version: number;
  settings: Partial<Settings>;
};

const STORAGE_KEY = SETTINGS_STORAGE_KEY;
const STORAGE_VERSION = SETTINGS_STORAGE_VERSION;

export const resolveDefaultViewMode = ({ defaultViewMode, lastUsedViewMode }: Pick<Settings, "defaultViewMode" | "lastUsedViewMode">) =>
  defaultViewMode === "last" ? lastUsedViewMode ?? DEFAULT_VIEW_MODE : defaultViewMode;

const readLegacyBottomView = (storage: Storage) => {
  try {
    const raw = storage.getItem(BOTTOM_PANE_STORAGE_KEY);
    const pane = raw ? JSON.parse(raw) as { state?: { defaultViewMode?: unknown } } | null : null;
    return coerceRememberedViewMode(pane?.state?.defaultViewMode);
  } catch {
    return null;
  }
};

const readSettingsPayload = (raw: string | null) => {
  const parsed = raw ? JSON.parse(raw) as StoredSettings | Partial<Settings> : {};
  return "settings" in parsed
    ? normalizeLegacySettings(parsed.settings, parsed.version)
    : normalizeLegacySettings(parsed, undefined);
};

export const hasStoredIndexingPreference = () => {
  try {
    const stored = readSettingsPayload(globalThis.localStorage.getItem(STORAGE_KEY));
    return typeof stored.indexedSearchEnabled === "boolean";
  } catch {
    return false;
  }
};

const readStoredSettings = () => {
  try {
    if (!("localStorage" in globalThis)) {
      return DEFAULT_SETTINGS;
    }
    const storage = globalThis.localStorage;
    const raw = storage.getItem(STORAGE_KEY);
    const normalized = readSettingsPayload(raw);
    const settings = raw ? coerceSettings(normalized) : { ...DEFAULT_SETTINGS };
    if (normalized.lastUsedViewMode === undefined) {
      // The bottom pane held the only remembered view in older profiles.
      const remembered = readLegacyBottomView(storage);
      if (remembered) {
        settings.lastUsedViewMode = remembered;
        // Leave an unset indexing preference available for its own migration.
        writeStoredSettings(settings, typeof normalized.indexedSearchEnabled !== "boolean");
      }
    }
    return settings;
  } catch {
    return DEFAULT_SETTINGS;
  }
};

const storageRecord = (settings: Settings | (Omit<Settings, "indexedSearchEnabled"> & { indexedSearchEnabled: undefined })) =>
  [STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, settings })] as const;

export const serializeSettings = (settings: Settings) => storageRecord(persistedSettings(settings));

const writeStoredSettings = (settings: Settings, omitUnsetIndexing = false) => {
  try {
    if (!("localStorage" in globalThis)) return;
    const record = omitUnsetIndexing
      ? storageRecord({ ...persistedSettings(settings), indexedSearchEnabled: undefined })
      : serializeSettings(settings);
    globalThis.localStorage.setItem(...record);
  } catch {
    // Ignore storage errors (private mode, denied, etc.).
  }
};

export const useSettingsStore = createWithEqualityFn<SettingsStore>((set) => ({
  ...readStoredSettings(),
  setSettings: (next) =>
    set({ ...next, keybinds: coerceKeybinds(next.keybinds) }),
  updateSettings: (patch) =>
    set((state) => ({
      ...state,
      ...patch,
      keybinds: patch.keybinds ? coerceKeybinds(patch.keybinds) : state.keybinds,
    })),
  resetSettings: () => set({ ...DEFAULT_SETTINGS, keybinds: DEFAULT_KEYBINDS }),
}));

useSettingsStore.subscribe(state => writeStoredSettings(state));
