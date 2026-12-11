// The indexed search query box, with its filter hint and clear button.
import { useId } from "react";
import type { KeyboardEventHandler, RefObject } from "react";
import { LibraryIcon, TabCloseIcon } from "@/components/icons";
import { TooltipWrapper } from "@/components/overlay/Tooltip";
import { PressButton } from "@/components/primitives";
import { FileFilterHint } from "@/components/primitives/FileFilterHint";

type Props = {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (query: string) => void;
  onKeyDown: KeyboardEventHandler<HTMLInputElement>;
};

export function IndexedSearchField({ inputRef, query, onQueryChange, onKeyDown }: Props) {
  const filterHintId = useId();
  return (
    <div className="indexed-search-field">
      <div className="indexed-search-searchbox">
        <FileFilterHint id={filterHintId}><LibraryIcon className="indexed-search-searchbox-icon" /></FileFilterHint>
        <input
          ref={inputRef}
          type="search"
          className="indexed-search-input"
          value={query}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          placeholder="Search files and folders…"
          aria-label="Search indexed files and folders"
          aria-describedby={filterHintId}
          spellCheck={false}
          autoComplete="off"
          onKeyDown={onKeyDown}
        />
        {query.length > 0 ? (
          <TooltipWrapper text="Clear search">
            <PressButton
              type="button"
              className="indexed-search-clear"
              aria-label="Clear search"
              pressOnPointerDown={false}
              onClick={() => {
                onQueryChange("");
                inputRef.current?.focus();
              }}
            >
              <TabCloseIcon />
            </PressButton>
          </TooltipWrapper>
        ) : null}
      </div>
    </div>
  );
}
