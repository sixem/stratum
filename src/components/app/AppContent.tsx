// Owns the main layout body (sidebar + file view) and the focusable main container.
import { lazy, Suspense, useState } from "react";
import type { CSSProperties, ComponentProps, ReactNode, RefObject } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { TerminalPane } from "@/components/terminal/TerminalPane";
import { TerminalSplitView } from "@/components/terminal/TerminalSplitView";
import { useSessionStore } from "@/modules/sessionStore";
import { FileView, PerfProfiler, Sidebar } from "@/components";
import { SidebarDivider } from "@/components/navigation/SidebarDivider";
import { PaneErrorBoundary } from "./PaneErrorBoundary";
import { useSettingsStore } from "@/modules";
import { useRemoteDrag } from "@/modules/remoteDrag";
import { focusFilePaneBackground } from "@/hooks/ui/inputs/inputFocus";
import type { PanePreviewBindings } from "@/hooks/ui/view/useQuickPreview";
import { useTabReveal } from "@/hooks/ui/view/useTabReveal";
import { folderPathKey } from "@/lib/paths";
import type { BottomMenuBindings } from "@/hooks/ui/app/useAppContextMenus";

import {
  MIN_MAIN_PANE_HEIGHT, PANE_DIVIDER_HEIGHT, setBottomPaneActive, showBottomPane, useBottomPaneStore,
} from "@/modules/bottomPaneStore";
import { PaneDivider } from "../explorer/bottomPane/PaneDivider";
import type { PaneActions, PaneDrop, PaneSummary } from "../explorer/bottomPane/BottomPane";

const RemoteTabPane = lazy(() => import("../remote/RemoteTabPane").then(m => ({ default: m.RemoteTabPane })));
const DeviceTabPane = lazy(() => import("../device/DeviceTabPane").then(m => ({ default: m.DeviceTabPane })));

const BottomPane = lazy(() => import("../explorer/bottomPane/BottomPane").then(module => ({ default: module.BottomPane })));

type AppContentProps = {
  onBottomSummary: (summary: PaneSummary) => void;
  mainCrumbs?: ReactNode;
  crumbsInContent?: boolean;
  paneActions: PaneActions;
  fileDrop: PaneDrop;
  layoutClass: string;
  folderBusy: boolean;
  folderFailed: boolean;
  onRetryFolder: () => void;
  sidebarOpen: boolean;
  sidebarProps: ComponentProps<typeof Sidebar>;
  activeTabId: string | null;
  onSelectTab: (id: string) => void;
  mainRef: RefObject<HTMLElement | null>;
  fileViewProps: ComponentProps<typeof FileView>;
  bottomMenu: BottomMenuBindings;
  paneCommandsBlocked: boolean;
  mainPreview: PanePreviewBindings;
  bottomPreview: PanePreviewBindings;
  onContextMenu?: (event: ReactPointerEvent) => void;
  onContextMenuDown?: (event: ReactPointerEvent) => void;
};

export const AppContent = ({
  onBottomSummary,
  mainCrumbs,
  crumbsInContent = false,
  paneActions,
  fileDrop,
  layoutClass,
  folderBusy,
  folderFailed,
  onRetryFolder,
  sidebarOpen,
  sidebarProps,
  activeTabId,
  onSelectTab,
  mainRef,
  fileViewProps,
  bottomMenu,
  paneCommandsBlocked,
  mainPreview,
  bottomPreview,
  onContextMenu,
  onContextMenuDown,
}: AppContentProps) => {
  const activeTab = useSessionStore(state => state.tabs.find(tab => tab.id === activeTabId));
  const terminal = activeTab?.terminal;
  const remote = activeTab?.kind === "remote" ? activeTab : null;
  const device = activeTab?.kind === "device" ? activeTab : null;
  const split = useBottomPaneStore(state => state.open);
  const bottomHeight = useBottomPaneStore(state => `${state.height}${state.heightUnit}`);
  const bottomActive = useBottomPaneStore(state => state.open && state.active);
  const sidebarWidth = useSettingsStore(state => state.sidebarWidth);
  const remoteDrop = useRemoteDrag(state => state.preview?.action !== "unavailable" &&
    state.preview && state.target?.pane === "main" ? state.target : null);
  const animateTabChanges = useSettingsStore(state => state.animateTabChanges);
  useTabReveal(mainRef, {
    tabId: activeTabId,
    ready: !folderBusy && !folderFailed && !fileViewProps.loading,
    enabled: animateTabChanges,
    view: activeTab?.mapVisit ? "map" : fileViewProps.showLander ? "lander" : fileViewProps.viewMode,
    pathKey: folderPathKey(fileViewProps.currentPath),
  });
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const paneViewProps = { ...fileViewProps, gridResizeDeferred: sidebarResizing };
  const upperPath = fileViewProps.loading || fileViewProps.showLander ? "" : fileViewProps.currentPath;
  // Opening another tab, folder or folder map gives a crashed main pane a fresh try.
  const mainPaneKey = JSON.stringify([activeTabId, remote?.path ?? device?.device.path ?? fileViewProps.currentPath, activeTab?.mapVisit?.id ?? null]);
  return (
    <PerfProfiler id="app-content">
      <div
        className={layoutClass}
        data-split={split}
        data-active-pane={bottomActive ? "bottom" : "main"}
        data-crumbs-in-content={crumbsInContent || undefined}
        style={{
          "--sidebar-width": `${sidebarWidth}px`,
          "--bottom-height": bottomHeight,
          "--pane-divider-height": `${PANE_DIVIDER_HEIGHT}px`,
          "--main-pane-min-height": `${MIN_MAIN_PANE_HEIGHT}px`,
        } as CSSProperties}
        onPointerDown={(event) => {
          if (event.button !== 2 || (event.target as Element).closest("[data-remote-pane]")) return;
          onContextMenuDown?.(event);
        }}
        onPointerUp={(event) => {
          if (event.button !== 2 || (event.target as Element).closest("[data-remote-pane]")) return;
          onContextMenu?.(event);
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        {sidebarOpen ? (
          <PerfProfiler id="sidebar">
            <Sidebar {...sidebarProps} {...(bottomActive && {
              onSelect: (path: string) => showBottomPane(path, false),
              onSelectRecent: (path: string) => showBottomPane(path, false),
              onSelectNewTab: (path: string) => showBottomPane(path),
            })} />
            <SidebarDivider width={sidebarWidth} onResizeChange={setSidebarResizing} />
          </PerfProfiler>
        ) : null}
        {crumbsInContent && <div className="main-crumbs"
          onPointerDownCapture={() => setBottomPaneActive(false)}
          onFocusCapture={() => setBottomPaneActive(false)}
          onPointerDown={(event) => { if (event.button === 2) event.stopPropagation(); }}
          onPointerUp={(event) => { if (event.button === 2) event.stopPropagation(); }}>
          {mainCrumbs}
        </div>}
        <div className="pane-stack" data-split={split}>
        <TerminalSplitView pane="main" tab={activeTab} filePaneRef={mainRef} onSelectTab={onSelectTab} commandsBlocked={paneCommandsBlocked}>
        <main className="main upper-files" data-file-pane="main" data-pane-path={terminal || remote || device ? "" : upperPath} data-remote-pane={remote || device ? true : undefined}
          data-start-view={(!remote && !device && fileViewProps.showLander) || undefined}
          data-drop-background={fileDrop.backgroundHovered && fileDrop.hoveredPane === "main" ||
            remoteDrop?.kind === "pane" || remoteDrop?.kind === "remote-pane" || undefined}
          onPointerDownCapture={event => {
            setBottomPaneActive(false);
            if (!terminal && !remote && !device) focusFilePaneBackground(event);
          }}
          onFocusCapture={() => setBottomPaneActive(false)} ref={mainRef} tabIndex={-1} aria-busy={folderBusy}>
          {!terminal && !remote && !device && folderBusy && (
            <div className="folder-load-progress" role="progressbar" aria-label="Loading folder" />
          )}
          <PerfProfiler id="file-view">
            <PaneErrorBoundary name="main pane" resetKey={mainPaneKey}>
            {remote ? <Suspense fallback={<div className="pane-loading">Opening remote folder…</div>}>
              <RemoteTabPane key={remote.id} tab={remote} pane="main" preview={mainPreview} onPreviewRelease={fileViewProps.onEntryPreviewRelease} />
            </Suspense> : device ? <Suspense fallback={<div className="pane-loading">Opening phone…</div>}>
              <DeviceTabPane key={device.id} tab={device} pane="main" />
            </Suspense>
            : terminal ? <TerminalPane terminal={terminal} /> : folderFailed ? (
              <div className="pane-loading">
                <button className="btn ghost" type="button" onClick={onRetryFolder}>Retry opening folder</button>
              </div>
            ) : (
              <FileView {...paneViewProps} dropTargetPath={remoteDrop?.kind === "entry" ? remoteDrop.path :
                fileDrop.hoveredPane === "main" ? fileDrop.dropTargetPath : null} />
            )}
            </PaneErrorBoundary>
          </PerfProfiler>
        </main>
        </TerminalSplitView>
        {split && <>
          <PaneDivider />
          {/* The bottom pane guards its own content; this catches a failure in its tabs or toolbar. */}
          <PaneErrorBoundary name="bottom pane" resetKey={split}>
            <Suspense fallback={<div className="pane-loading">Opening bottom pane…</div>}>
              <BottomPane upper={paneViewProps} actions={paneActions} drop={fileDrop} menu={bottomMenu} commandsBlocked={paneCommandsBlocked}
                onSummary={onBottomSummary} bottomPreview={bottomPreview} />
            </Suspense>
          </PaneErrorBoundary>
        </>}
        </div>
      </div>
    </PerfProfiler>
  );
};
