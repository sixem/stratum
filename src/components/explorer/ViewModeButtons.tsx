// View controls shared by both file panes. Map keeps the tab's browsing mode.
import { useEffect } from "react";
import { GridIcon, ListIcon } from "@/components/icons";
import { ToolbarIconButton } from "@/components/primitives/ToolbarIconButton";
import { PATHBAR_TOOLTIP_DELAY_MS } from "@/constants";
import { getPaneSessionStore } from "@/modules/sessionStore";
import { recallMapVisit, rememberMapVisit } from "./folderMap/recentVisits";
import type { ViewMode } from "@/types";

export function ViewModeButtons({ viewMode, onChange, bottom = false }: {
  viewMode: ViewMode; onChange: (view: ViewMode) => void; bottom?: boolean;
}) {
  const useSession = getPaneSessionStore(bottom ? "bottom" : "main");
  const tab = useSession(s => s.tabs.find(tab => tab.id === s.activeTabId));
  const path = tab?.kind === "remote" ? tab.remote.path : tab?.path;
  const mapped = !!path && tab?.mapVisit?.path === path;
  const tabId = tab?.id, visit = tab?.mapVisit;
  useEffect(() => { if (tabId && visit) rememberMapVisit(tabId, visit); }, [tabId, visit]);
  const toggleMap = () => {
    if (!tab || !path) return;
    if (mapped) { onChange(viewMode); return; }
    // Returning to a folder's map restores how it was left.
    const mapVisit = recallMapVisit(tab.id, path) ?? { path, id: crypto.randomUUID() };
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
    <span className="map-tool-divider" aria-hidden="true" />
    <ToolbarIconButton label={mapped ? "Exit folder map" : "Explore folder map"} ariaLabel={bottom ? "Bottom pane map view" : "Map view"}
      disabled={!path || tab?.kind === "terminal"} active={mapped} pressed={mapped} tooltipDelayMs={PATHBAR_TOOLTIP_DELAY_MS}
      pressOnPointerDown={bottom ? false : undefined} onClick={toggleMap}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m10.628 11.163 3.744 2.674" />
        <path d="m16.895 13.21 2.21-4.42" />
        <path d="m5.163 15.372 2.674-3.744" />
        <circle cx="16" cy="15" r="2" />
        <circle cx="20" cy="7" r="2" />
        <circle cx="4" cy="17" r="2" />
        <circle cx="9" cy="10" r="2" />
      </svg>
    </ToolbarIconButton>
  </>;
}
