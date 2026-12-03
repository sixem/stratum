// Shared close control for dialog headers. Modal backdrops cover the custom
// title bar, so the app window's minimize and maximize controls sit beside it.
import type { Ref } from "react";
import { WindowCloseIcon, WindowMaximizeIcon, WindowMinimizeIcon } from "@/components/icons";
import { isTauriEnv, runWindowAction } from "@/components/navigation/WindowControls";

type DialogCloseButtonProps = {
  className?: string;
  label?: string;
  onClose: () => void;
  ref?: Ref<HTMLButtonElement>;
};

export const DialogCloseButton = ({ className, label = "Close", onClose, ref }: DialogCloseButtonProps) => (
  <div className={className ? `dialog-window-controls ${className}` : "dialog-window-controls"}>
    {isTauriEnv() && <>
      <button type="button" className="dialog-close dialog-window-button" aria-label="Minimize window"
        onClick={() => runWindowAction("minimize")}>
        <WindowMinimizeIcon />
      </button>
      <button type="button" className="dialog-close dialog-window-button" aria-label="Maximize or restore window"
        onClick={() => runWindowAction("toggleMaximize")}>
        <WindowMaximizeIcon />
      </button>
    </>}
    <button
      ref={ref}
      type="button"
      className="dialog-close"
      aria-label={label}
      onClick={onClose}
    >
      <WindowCloseIcon />
    </button>
  </div>
);
