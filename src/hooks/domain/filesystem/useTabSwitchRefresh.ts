// Shortly after the active tab changes, asks whether that tab's folder may have
// changed while it was in the background. The short delay lets quick tab
// cycling settle before any listing runs.
import { useEffect, useRef } from "react";

const TAB_SWITCH_CHECK_DELAY_MS = 140;

export const useTabSwitchRefresh = (
  enabled: boolean,
  activeTabId: string | null,
  // Stable callback; runs with the tab that is active once the delay ends.
  onTabSettled: (tabId: string) => void,
) => {
  const lastTabIdRef = useRef<string | null>(null);
  const activeTabIdRef = useRef(activeTabId);

  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  useEffect(() => {
    if (!enabled || !activeTabId || lastTabIdRef.current === activeTabId) return;
    lastTabIdRef.current = activeTabId;
    const timer = window.setTimeout(() => {
      const tabId = activeTabIdRef.current;
      if (tabId) onTabSettled(tabId);
    }, TAB_SWITCH_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [activeTabId, enabled, onTabSettled]);
};
