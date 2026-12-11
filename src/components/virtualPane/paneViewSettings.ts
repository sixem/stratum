// The settings that remote and phone panes draw with. Pass this to
// useSettingsStore with `shallow`, so a change to an unrelated setting does not
// re-render every row of the pane.
import type { Settings } from "@/modules/settings.types";

export const selectPaneViewSettings = (settings: Settings) => ({
  categoryTinting: settings.categoryTinting,
  gridAutoColumns: settings.gridAutoColumns,
  gridGap: settings.gridGap,
  gridNameEllipsis: settings.gridNameEllipsis,
  gridNameHideExtension: settings.gridNameHideExtension,
  gridShowExtension: settings.gridShowExtension,
  gridShowSize: settings.gridShowSize,
  gridSize: settings.gridSize,
  keybinds: settings.keybinds,
  showParentEntry: settings.showParentEntry,
  smoothScroll: settings.smoothScroll,
  thumbnailFit: settings.thumbnailFit,
});
