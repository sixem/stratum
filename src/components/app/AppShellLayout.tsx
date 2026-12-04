// App shell layout: wires the topstack, content, and status bar.
import { useState } from "react";
import { useBottomPaneStore } from "@/modules/bottomPaneStore";
import type { PaneSummary } from "../explorer/bottomPane/BottomPane";
import type { ComponentProps } from "react";
import type { AppContentContainerProps } from "./AppContentContainer";
import type { AppTopstackContainerProps } from "./AppTopstackContainer";
import { AppLayout } from "./AppLayout";
import { AppStatusbar } from "./AppStatusbar";
import { RemoteDragPreview } from "@/components/remote/RemoteDragPreview";

type AppShellLayoutProps = {
  topstack: AppTopstackContainerProps;
  content: Omit<AppContentContainerProps, "onBottomSummary">;
  statusbar: ComponentProps<typeof AppStatusbar>;
};

export const AppShellLayout = ({
  topstack,
  content,
  statusbar,
}: AppShellLayoutProps) => {
  const [bottom, setBottom] = useState<PaneSummary | null>(null);
  const bottomActive = useBottomPaneStore(state => state.open && state.active);
  const focused = bottomActive ? bottom : null;
  const sidebarProps = focused
    ? { ...content.sidebarProps, activePath: focused.path }
    : content.sidebarProps;
  const labels = focused ? { countLabel: focused.path ? focused.countLabel : "" } : {};
  const selection = focused ? (focused.path ? focused.selection : null) : statusbar.selection;
  const paneStatus = focused?.loadingPath ? { message: `Loading ${focused.loadingPath}`, level: "loading" as const }
    : focused?.failedPath ? { message: "Couldn't open folder", level: "error" as const } : {};
  return (
    <div className="app-shell-frame">
      <AppLayout topstack={topstack} content={{ ...content, sidebarProps, onBottomSummary: setBottom }} />
      <AppStatusbar statusBar={{ ...statusbar.statusBar, ...labels, ...paneStatus }} selection={selection} />
      <RemoteDragPreview />
    </div>
  );
};
