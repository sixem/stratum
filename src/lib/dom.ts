export const isEditableElement = (element: Element | null) => {
  if (!element) return false;
  if (element instanceof HTMLInputElement) return true;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLSelectElement) return true;
  return (element as HTMLElement).isContentEditable;
};

// Open dialogs and menus own the keyboard, even when a click on their text left focus on the page.
const OVERLAY = '[aria-modal="true"], [role="dialog"], [role="menu"], .context-menu[data-open="true"]';
const isShown = (element: Element) =>
  !element.closest('[inert], [aria-hidden="true"]') && element.getClientRects().length > 0;

// True when typed keys belong to a text field, dialog or menu instead of the file view behind it.
export const isTypingElsewhere = (active: Element | null = document.activeElement) =>
  isEditableElement(active) ||
  Boolean(active?.closest(OVERLAY)) ||
  Array.from(document.querySelectorAll('[aria-modal="true"], .context-menu[data-open="true"]')).some(isShown);
