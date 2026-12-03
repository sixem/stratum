// App shell wiring: renders the grouped shell model into the top-level layout.
import { useEffect, useState } from "react";
import { AppOverlays, AppShellLayout, AppWindowFrame } from "@/components";
import { WelcomeSetup } from "@/components/overlay/welcome/WelcomeSetup";
import { useUpdateChecks } from "@/hooks/ui/app/useUpdateChecks";
import { useAppShellModel } from "@/hooks";
import { releaseInputFocusOnEscape } from "@/hooks/ui/inputs/inputFocus";
import { finishWelcome, type WelcomeSettings } from "@/modules/welcome";
import { revealStartupWindow } from "@/lib/startupWindow";
import "@/styles/app.scss";

const App = ({ showWelcome }: { showWelcome: boolean }) => {
  useEffect(() => { void revealStartupWindow(); }, []);
  const [welcomeOpen, setWelcomeOpen] = useState(showWelcome);
  useUpdateChecks(!welcomeOpen);
  const { navigation, view, selection, preview, overlays, paneActions, fileDrop } =
    useAppShellModel(welcomeOpen);
  const closeWelcome = (settings?: WelcomeSettings) => {
    finishWelcome(settings);
    setWelcomeOpen(false);
  };

  return (
    <div className="app-shell" data-preview={preview.open ? "true" : "false"}
      onKeyDown={event => { releaseInputFocusOnEscape(event.nativeEvent, view.mainRef.current); }}>
      <AppShellLayout
        topstack={navigation.topstackProps}
        content={{
          paneActions,
          fileDrop,
          layoutClass: view.layoutClass,
          folderBusy: view.folderBusy,
          folderFailed: view.folderFailed,
          onRetryFolder: view.onRetryFolder,
          sidebarOpen: navigation.sidebarOpen,
          sidebarProps: navigation.sidebarProps,
          activeTabId: view.activeTabId,
          onSelectTab: view.onSelectTab,
          mainRef: view.mainRef,
          onContextMenu: view.onContextMenu,
          onContextMenuDown: view.onContextMenuDown,
          fileViewProps: view.fileViewProps,
          bottomMenu: view.bottomMenu,
          paneCommandsBlocked: view.paneCommandsBlocked,
          mainPreview: view.mainPreview,
          bottomPreview: view.bottomPreview,
        }}
        statusbar={{
          statusBar: selection.statusBar,
          selection: selection.selectionStatus,
        }}
      />
      {welcomeOpen ? <WelcomeSetup onFinish={closeWelcome} /> : null}
      <AppOverlays {...overlays} />
      <AppWindowFrame />
    </div>
  );
};

export default App;
