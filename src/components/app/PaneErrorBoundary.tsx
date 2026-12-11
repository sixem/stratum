// Keeps a render error inside one pane, so the other pane, the tabs and the sidebar keep
// working. Switching tabs or folders changes `resetKey` and tries the pane again.
import type { ReactNode } from "react";
import { getLogFolder } from "@/api/diagnostics";
import { openPath } from "@/api/opener";
import { EmptyState } from "@/components/primitives/EmptyState";
import { ErrorBoundary } from "./ErrorBoundary";

type PaneErrorBoundaryProps = {
  // Names the pane in the log, such as "main pane".
  name: string;
  // A new value, such as a different tab or folder, clears the error.
  resetKey: unknown;
  children: ReactNode;
};

const openLogFolder = () => { void getLogFolder().then(openPath).catch(() => {}); };

export const PaneErrorBoundary = ({ name, resetKey, children }: PaneErrorBoundaryProps) => (
  <ErrorBoundary name={name} resetKey={resetKey} fallback={(error, reset) => (
    <div className="pane-loading">
      <EmptyState
        title="This pane ran into a problem"
        subtitle={`${error.message || "Something went wrong."} Switch tabs or folders, or try again. The details are saved in the log.`}
        actions={[{ label: "Try again", onClick: reset }, { label: "Open log folder", onClick: openLogFolder }]}
      />
    </div>
  )}>
    {children}
  </ErrorBoundary>
);
