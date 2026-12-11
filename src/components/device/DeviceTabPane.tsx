// A tab showing a folder on a phone or other portable device (MTP). It reuses the
// remote panes' layout and status line; listings come from the Windows Shell.
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { DeviceTab } from "@/types/tabs";
import type { LinkedPane } from "@/lib/paneLink";
import { EmptyState } from "@/components/primitives/EmptyState";
import { buildKeybindFromEvent } from "@/modules/keybinds";
import { useSettingsStore } from "@/modules/settings.store";
import { useBottomPaneStore } from "@/modules/bottomPaneStore";
import { useRemoteStatus } from "@/modules/remoteStatus";
import { openDeviceTab, updateDeviceTab } from "@/modules/deviceTabs";
import { navigateDeviceTab } from "@/lib/deviceNavigation";
import { remoteParent } from "@/lib/remotePaths";
import { useStatusLabels } from "@/hooks/domain/metadata/useStatusLabels";
import { filterRemoteEntries, sortRemoteEntries } from "../remote/remoteDirectory";
import { hasVisibleShortcutOverlay, isRemotePaneActive, isRemotePaneShortcutFocus } from "../remote/remotePaneKeyboard";
import { DeviceEntries } from "./DeviceEntries";
import { useDeviceListing } from "./useDeviceListing";
import "../remote/remoteFolder.scss";

export function DeviceTabPane({ pane, tab }: { pane: LinkedPane; tab: DeviceTab }) {
  const { id, device } = tab;
  const deviceRef = useMemo(() => ({ id: device.deviceId, name: device.deviceName }), [device.deviceId, device.deviceName]);
  const navigate = useCallback((path: string) => updateDeviceTab(pane, id, current => navigateDeviceTab(current, { path })), [pane, id]);
  const openTab = useCallback((path: string) => openDeviceTab(device, path, pane, { newTab: true }), [device, pane]);
  // A replugged phone answers under a new ID; keep the tab pointing at it.
  const onDeviceMoved = useCallback((deviceId: string) => updateDeviceTab(pane, id, current =>
    ({ ...current, device: { ...current.device, deviceId } })), [pane, id]);
  const { data, error, loading, refresh } = useDeviceListing(device, tab.refreshVersion, onDeviceMoved);
  const { key: sortKey, dir: sortDirection } = tab.sort;
  // Phones show dot folders in Explorer too, so nothing is hidden here.
  const sorted = useMemo(() => data ? sortRemoteEntries(data.entries, { key: sortKey, dir: sortDirection }, true) : [],
    [data, sortKey, sortDirection]);
  const entries = useMemo(() => filterRemoteEntries(sorted, tab.search), [sorted, tab.search]);

  const refreshKeybind = useSettingsStore(s => s.keybinds.refresh);
  useEffect(() => {
    if (!refreshKeybind) return;
    const onRefresh = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || buildKeybindFromEvent(event) !== refreshKeybind) return;
      if (!isRemotePaneActive(pane, useBottomPaneStore.getState().active)) return;
      if (!isRemotePaneShortcutFocus(pane, document.activeElement, document) || hasVisibleShortcutOverlay(document)) return;
      event.preventDefault(); event.stopPropagation();
      refresh();
    };
    window.addEventListener("keydown", onRefresh, true);
    return () => window.removeEventListener("keydown", onRefresh, true);
  }, [pane, refresh, refreshKeybind]);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const entryMeta = useMemo(() => new Map(entries.map(entry => [entry.path, entry])), [entries]);
  const visibleSelection = useMemo(() => new Set([...selected].filter(path => entryMeta.has(path))), [selected, entryMeta]);
  const total = data?.entries.length ?? 0;
  const { countLabel, selectionLabel } = useStatusLabels({ selected: visibleSelection, entryMeta,
    isFiltered: Boolean(tab.search.trim()) || entries.length !== total, visibleCount: entries.length, totalCount: total });
  const message = error || (loading ? data ? "Refreshing folder…" : "Reading the phone…" : "");
  const level = error ? "error" : loading ? "loading" : "idle";
  useLayoutEffect(() => {
    useRemoteStatus.setState({ [pane]: { countLabel: data ? countLabel : "", selectionLabel, message, level } });
    return () => useRemoteStatus.setState({ [pane]: null });
  }, [pane, data, countLabel, selectionLabel, message, level]);

  // An empty device root usually means the phone is locked or not in File transfer mode.
  const lockedHint = data && !loading && data.path === "/" && data.entries.length === 0;
  let content;
  if (error && !data) {
    content = <EmptyState title="Couldn't open the phone folder" subtitle={error} actions={[
      { label: "Try again", onClick: refresh },
      ...(device.path !== "/" ? [{ label: "Go to the phone", onClick: () => navigate("/") }] : []),
    ]} />;
  } else if (!data) {
    content = <div className="remote-loading" role="status">Reading the phone…</div>;
  } else if (lockedHint) {
    content = <EmptyState title="Nothing to show yet" subtitle={`Unlock ${device.deviceName} and choose File transfer when it asks how to use USB.`}
      actions={[{ label: "Try again", onClick: refresh }]} />;
  } else {
    content = <DeviceEntries key={JSON.stringify([id, device.deviceName, data.path])} device={deviceRef} entries={entries}
      pane={pane} tabId={id} path={data.path} search={tab.search} viewMode={tab.viewMode} sort={tab.sort}
      onSelection={setSelected} onNavigate={navigate} onOpenTab={openTab} onRefresh={refresh}
      onSort={sort => updateDeviceTab(pane, id, current => ({ ...current, sort, scrollTop: 0 }))}
      scrollTop={tab.scrollTop} />;
  }
  return <section className="remote-folder" aria-label={`Phone folder ${device.path}`} data-device-pane={pane}
    onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }} onKeyDown={e => {
      if (e.target instanceof HTMLInputElement || !e.altKey) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault(); e.stopPropagation();
        updateDeviceTab(pane, id, current => navigateDeviceTab(current, e.key === "ArrowLeft" ? "back" : "forward"));
      } else if (e.key === "ArrowUp" && device.path !== "/") {
        e.preventDefault(); e.stopPropagation();
        navigate(remoteParent(device.path));
      }
    }}>
    <div className="remote-body">{content}</div>
    {data && data.omittedEntries > 0 && <p className="remote-omitted">{data.omittedEntries} {data.omittedEntries === 1 ? "item isn't" : "items aren't"} shown.</p>}
  </section>;
}
