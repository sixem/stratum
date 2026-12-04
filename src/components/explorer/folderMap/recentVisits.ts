// Remembers each tab's recent map visits, so switching back to the map on the same folder
// restores its camera and open branches instead of starting over.
import type { FolderMapVisit } from "@/types/tabs";

const LIMIT = 40;
const recent = new Map<string, FolderMapVisit>();
const visitKey = (tabId: string, path: string) => `${tabId}\n${path}`;

export function rememberMapVisit(tabId: string, visit: FolderMapVisit) {
  const key = visitKey(tabId, visit.path);
  recent.delete(key);
  recent.set(key, visit);
  // Maps keep insertion order, so the first key is the least recently shown visit.
  if (recent.size > LIMIT) recent.delete(recent.keys().next().value!);
}

export const recallMapVisit = (tabId: string, path: string) => recent.get(visitKey(tabId, path));
