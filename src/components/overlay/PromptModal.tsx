// Global prompt modal driven by the prompt store.
import { useEffect, useLayoutEffect, useRef } from "react";
import { isEditableElement } from "@/lib";
import { PressButton } from "@/components/primitives/PressButton";
import { WindowDragRegion } from "@/components/primitives/WindowDragRegion";
import { usePromptStore, type PromptConfig } from "@/modules";
import { useModalFocusTrap } from "@/hooks";

type PromptAction = NonNullable<PromptConfig["actions"]>[number];

export const PromptModal = () => {
  const prompt = usePromptStore((state) => state.prompt);
  const hidePrompt = usePromptStore((state) => state.hidePrompt);
  const backdropPromptRef = useRef<PromptConfig | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap({
    open: Boolean(prompt),
    containerRef: panelRef,
  });

  useLayoutEffect(() => {
    if (!prompt) return;
    const panel = panelRef.current;
    if (!panel) return;
    const input = panel.querySelector<HTMLInputElement>(".prompt-input:not([disabled])");
    if (!input) return;
    const focusAndSelect = () => {
      if (!panel.isConnected) return;
      if (document.activeElement !== input) {
        input.focus({ preventScroll: true });
      }
      input.setSelectionRange(0, input.value.length);
    };

    // Keyboard-opened prompts should be ready immediately.
    focusAndSelect();

    // Re-apply on the next frame once to handle mount-time focus races.
    const frame = window.requestAnimationFrame(() => {
      focusAndSelect();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [prompt]);

  useEffect(() => {
    if (!prompt) return;
    const confirmLabel = prompt.confirmLabel === undefined ? "OK" : prompt.confirmLabel;
    const showConfirm = Boolean(confirmLabel && confirmLabel.trim().length > 0);
    const cancelLabel =
      prompt.cancelLabel === undefined ? (prompt.onCancel ? "Cancel" : null) : prompt.cancelLabel;
    const showCancel = Boolean(cancelLabel && cancelLabel.trim().length > 0);
    const handleKey = (event: KeyboardEvent) => {
      if (usePromptStore.getState().prompt !== prompt) return;
      if (event.repeat) return;
      const focused = document.activeElement;
      if (isEditableElement(focused) && !(event.key === "Escape" && focused?.matches('input[type="checkbox"]'))) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const lowerKey = event.key.toLowerCase();

      // Leave Enter to whichever control has focus. The shortcut still works
      // on the dialog surface, including when opening it leaves focus on body.
      const confirmWithEnter = event.key === "Enter" && (focused === panelRef.current || focused === document.body);
      if (confirmWithEnter || (lowerKey === "y" && showCancel)) {
        if (!showConfirm) return;
        event.preventDefault();
        event.stopPropagation();
        if (hidePrompt(prompt)) prompt.onConfirm?.();
        return;
      }

      if (event.key !== "Escape") return;
      if (prompt.blocking) return;
      event.preventDefault();
      event.stopPropagation();
      if (hidePrompt(prompt)) prompt.onCancel?.();
    };
    window.addEventListener("keydown", handleKey, { capture: true });
    return () => window.removeEventListener("keydown", handleKey, { capture: true });
  }, [hidePrompt, prompt]);

  if (!prompt) return null;

  const confirmLabel = prompt.confirmLabel === undefined ? "OK" : prompt.confirmLabel;
  const cancelLabel =
    prompt.cancelLabel === undefined ? (prompt.onCancel ? "Cancel" : null) : prompt.cancelLabel;
  const showConfirm = Boolean(confirmLabel && confirmLabel.trim().length > 0);
  const showCancel = Boolean(cancelLabel && cancelLabel.trim().length > 0);
  const actions = prompt.actions ?? [];
  const showActions = showConfirm || showCancel || actions.length > 0;

  const handleCancel = () => {
    if (hidePrompt(prompt)) prompt.onCancel?.();
  };

  const handleConfirm = () => {
    if (hidePrompt(prompt)) prompt.onConfirm?.();
  };

  const handleAction = (action: PromptAction) => {
    const active = action.closeOnClick === false
      ? usePromptStore.getState().prompt === prompt
      : hidePrompt(prompt);
    if (active) action.onClick();
  };

  return (
    <div
      className="prompt-modal"
      data-open="true"
      data-above-overlays={prompt.aboveOverlays || undefined}
      aria-hidden="false"
      onMouseDown={(event) => {
        backdropPromptRef.current = event.target === event.currentTarget ? prompt : null;
      }}
      onClick={() => {
        if (!prompt.blocking && backdropPromptRef.current === prompt) {
          handleCancel();
        }
        backdropPromptRef.current = null;
      }}
    >
      <div
        className="prompt-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={prompt.title ? "prompt-title" : undefined}
        ref={panelRef}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <WindowDragRegion deep className="prompt-header" data-empty={!prompt.title || undefined}>
          {prompt.title ? (
            <div className="prompt-title" id="prompt-title">
              {prompt.title}
            </div>
          ) : null}
        </WindowDragRegion>
        <div className="prompt-content">{prompt.content}</div>
        {showActions ? (
          <div className="prompt-footer">
            {prompt.footerNote && <span className="prompt-footer-note">{prompt.footerNote}</span>}
            <div className="prompt-actions">
              {showCancel ? (
                <PressButton type="button" className="btn ghost" onClick={handleCancel}>
                  {cancelLabel}
                </PressButton>
              ) : null}
              {actions.map((action, index) => {
                const variant = action.variant ?? "ghost";
                const className = variant === "ghost" ? "btn ghost" : "btn";
                return (
                  <PressButton
                    key={`${action.label}-${index}`}
                    type="button"
                    className={className}
                    onClick={() => handleAction(action)}
                  >
                    {action.label}
                  </PressButton>
                );
              })}
              {showConfirm ? (
                <PressButton type="button" className={prompt.confirmTone === "danger" ? "btn danger" : "btn primary"} onClick={handleConfirm}>
                  {confirmLabel}
                </PressButton>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};
