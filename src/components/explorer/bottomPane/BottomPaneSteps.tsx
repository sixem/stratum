// Back, forward, parent and down-one-level buttons of the bottom pane. Folder,
// remote and phone tabs each supply their own steps.
import type { MouseEvent } from "react";
import { ChevronDownIcon, ChevronUpIcon, NavArrowIcon } from "@/components/icons";
import { ToolbarIconButton } from "@/components/primitives/ToolbarIconButton";

export type NavigationSteps = {
  canGoBack: boolean;
  canGoForward: boolean;
  canGoUp: boolean;
  canGoDown: boolean;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onDown: () => void;
};

type Props = {
  steps: NavigationSteps;
  onHistoryMenu: (event: MouseEvent<HTMLButtonElement>, direction: "back" | "forward") => void;
};

export function BottomPaneSteps({ steps, onHistoryMenu }: Props) {
  return <>
    <ToolbarIconButton
      label="Back"
      ariaLabel="Bottom pane back"
      disabled={!steps.canGoBack}
      onClick={steps.onBack}
      onContextMenu={(event) => onHistoryMenu(event, "back")}
      pressOnPointerDown={false}
    >
      <NavArrowIcon className="nav-arrow is-back" />
    </ToolbarIconButton>
    <ToolbarIconButton
      label="Forward"
      ariaLabel="Bottom pane forward"
      disabled={!steps.canGoForward}
      onClick={steps.onForward}
      onContextMenu={(event) => onHistoryMenu(event, "forward")}
      pressOnPointerDown={false}
    >
      <NavArrowIcon />
    </ToolbarIconButton>
    <ToolbarIconButton
      label="Parent folder"
      ariaLabel="Bottom pane parent folder"
      disabled={!steps.canGoUp}
      onClick={steps.onUp}
      pressOnPointerDown={false}
    >
      <ChevronUpIcon />
    </ToolbarIconButton>
    <ToolbarIconButton
      label="Down one level"
      ariaLabel="Bottom pane down one level"
      disabled={!steps.canGoDown}
      onClick={steps.onDown}
      pressOnPointerDown={false}
    >
      <ChevronDownIcon />
    </ToolbarIconButton>
  </>;
}
