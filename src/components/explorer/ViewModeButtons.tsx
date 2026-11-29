// List and thumbnail controls shared by both file panes.
import { GridIcon, ListIcon } from "@/components/icons";
import { ToolbarIconButton } from "@/components/primitives/ToolbarIconButton";
import { PATHBAR_TOOLTIP_DELAY_MS } from "@/constants";
import type { ViewMode } from "@/types";

export function ViewModeButtons({ viewMode, onChange, bottom = false }: {
  viewMode: ViewMode; onChange: (view: ViewMode) => void; bottom?: boolean;
}) {
  return <>
    <ToolbarIconButton label="List view" ariaLabel={bottom ? "Bottom pane list view" : "List view"}
      active={viewMode === "list"} pressed={viewMode === "list"} tooltipDelayMs={PATHBAR_TOOLTIP_DELAY_MS}
      pressOnPointerDown={bottom ? false : undefined} onClick={() => onChange("list")}>
      <ListIcon />
    </ToolbarIconButton>
    <ToolbarIconButton label="Thumbnails view" ariaLabel={bottom ? "Bottom pane thumbnails view" : "Thumbnails view"}
      active={viewMode === "thumbs"} pressed={viewMode === "thumbs"} tooltipDelayMs={PATHBAR_TOOLTIP_DELAY_MS}
      pressOnPointerDown={bottom ? false : undefined} onClick={() => onChange("thumbs")}>
      <GridIcon />
    </ToolbarIconButton>
  </>;
}
