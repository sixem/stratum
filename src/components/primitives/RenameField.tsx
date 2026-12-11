// Inline rename input with Explorer-like selection behavior.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRenameErrorStore } from "@/modules/renameErrorStore";
import type { RenameCommitReason } from "@/types";
import { splitNameExtension } from "@/lib";

type RenameFieldProps = {
  value: string;
  isDir: boolean;
  className?: string;
  onChange: (value: string) => void;
  onCommit: (reason: RenameCommitReason) => void;
  onCancel: () => void;
};

const getRenameSelection = (name: string, isDir: boolean) => {
  if (isDir) {
    return { start: 0, end: name.length };
  }
  const { base, extension } = splitNameExtension(name);
  if (!extension) {
    return { start: 0, end: name.length };
  }
  return { start: 0, end: base.length };
};

export const RenameField = ({
  value,
  isDir,
  className,
  onChange,
  onCommit,
  onCancel,
}: RenameFieldProps) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const canceledRef = useRef(false);
  const committedRef = useRef(false);
  const error = useRenameErrorStore((state) => state.message);
  const [errorAt, setErrorAt] = useState<{ left: number; top: number } | null>(null);

  // A rejected name keeps editing: allow another commit and return focus to the field.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!error || !input) { setErrorAt(null); return; }
    committedRef.current = false;
    input.focus();
    const rect = input.getBoundingClientRect();
    setErrorAt({ left: rect.left, top: rect.bottom + 4 });
  }, [error]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    const { start, end } = getRenameSelection(value, isDir);
    input.setSelectionRange(start, end);
    // Select the name part once, when editing starts; later edits keep the user's caret.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCommit = () => {
    if (canceledRef.current || committedRef.current) return;
    committedRef.current = true;
    onCommit("enter");
  };

  const handleCommitOnExit = (reason: RenameCommitReason) => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit(reason);
  };

  const handleCancel = () => {
    if (canceledRef.current || committedRef.current) return;
    canceledRef.current = true;
    onCancel();
  };

  return (<>
    <input
      aria-invalid={error ? true : undefined}
      ref={inputRef}
      value={value}
      className={className ?? "rename-input"}
      spellCheck={false}
      onChange={(event) => onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          handleCommit();
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          handleCancel();
        }
      }}
      onBlur={() => handleCommitOnExit("blur")}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    />
    {error && errorAt ? createPortal(
      <div className="rename-error" role="alert" style={{ left: errorAt.left, top: errorAt.top }}>{error}</div>,
      document.body,
    ) : null}
  </>);
};
