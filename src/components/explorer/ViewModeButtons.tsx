// View controls shared by both file panes. Map keeps the tab's browsing mode.
import { GridIcon, ListIcon } from "@/components/icons";
import { ToolbarIconButton } from "@/components/primitives/ToolbarIconButton";
import { PATHBAR_TOOLTIP_DELAY_MS } from "@/constants";
import { FolderNetworkIcon } from "@/components/icons/FolderNetworkIcon";
import { getPaneSessionStore } from "@/modules/sessionStore";
import type { ViewMode } from "@/types";

export function ViewModeButtons({ viewMode, onChange, bottom = false }: {
  viewMode: ViewMode; onChange: (view: ViewMode) => void; bottom?: boolean;
}) {
  const useSession = getPaneSessionStore(bottom ? "bottom" : "main");
  const tab = useSession(s => s.tabs.find(tab => tab.id === s.activeTabId));
  const path = tab?.kind === "remote" ? tab.remote.path : tab?.path;
  const mapped = !!path && tab?.mapVisit?.path === path;
  const enterMap = () => {
    if (!tab || !path || mapped) return;
    const mapVisit = { path, id: crypto.randomUUID() };
    useSession.getState().setTabs(tabs => tabs.map(item => item.id === tab.id ? { ...item, mapVisit } : item));
  };
  return <>
    <ToolbarIconButton label="List view" ariaLabel={bottom ? "Bottom pane list view" : "List view"}
      active={!mapped && viewMode === "list"} pressed={!mapped && viewMode === "list"} tooltipDelayMs={PATHBAR_TOOLTIP_DELAY_MS}
      pressOnPointerDown={bottom ? false : undefined} onClick={() => onChange("list")}>
      <ListIcon />
    </ToolbarIconButton>
    <ToolbarIconButton label="Thumbnails view" ariaLabel={bottom ? "Bottom pane thumbnails view" : "Thumbnails view"}
      active={!mapped && viewMode === "thumbs"} pressed={!mapped && viewMode === "thumbs"} tooltipDelayMs={PATHBAR_TOOLTIP_DELAY_MS}
      pressOnPointerDown={bottom ? false : undefined} onClick={() => onChange("thumbs")}>
      <GridIcon />
    </ToolbarIconButton>
    <ToolbarIconButton label="Map view" ariaLabel={bottom ? "Bottom pane map view" : "Map view"}
      disabled={!path || tab?.kind === "terminal"} active={mapped} pressed={mapped} tooltipDelayMs={PATHBAR_TOOLTIP_DELAY_MS}
      pressOnPointerDown={bottom ? false : undefined} onClick={enterMap}>
      <FolderNetworkIcon />
    </ToolbarIconButton>
  </>;
}
