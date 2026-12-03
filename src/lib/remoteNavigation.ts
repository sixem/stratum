// Remote paths are case sensitive; preserve their exact spelling through tab history.
import type { RemoteTab } from "@/types/tabs";

import { jumpThroughTabHistory, visitPath } from "../hooks/domain/session/tabHistoryStacks.ts";

import { resolveCrumbTrailPath } from "./crumbTrail.ts";

export function navigateRemoteTab(tab: RemoteTab, destination: { path: string; intent?: "listing" } | "back" | "forward", offset = 0, expectedPath?: string): RemoteTab {
  const { back = [], forward = [] } = tab.remoteHistory ?? {};
  const from = tab.remote.path;
  const remoteHistory = { back: [...back], forward: [...forward] };
  const current = tab.mapVisit ?? from;
  if (typeof destination === "object" && from === destination.path && (!tab.mapVisit || destination.intent !== "listing")) return tab;
  const next = typeof destination === "object" ? (tab.mapVisit && !destination.intent
    ? { path: destination.path, id: crypto.randomUUID() } : destination.path)
    : jumpThroughTabHistory(remoteHistory, destination, current, offset, 40, expectedPath);
  if (!next || next === current) return tab;
  const path = visitPath(next);
  if (!path.startsWith("/")) return tab;
  if (typeof destination === "object") {
    remoteHistory.back = [...back.slice(-39), current];
    remoteHistory.forward = [];
  }
  return { ...tab, remote: { ...tab.remote, path }, remoteHistory, mapVisit: typeof next === "object" ? next : undefined, scrollTop: 0,
    crumbTrailPath: resolveCrumbTrailPath(path, tab.crumbTrailPath || from, true) };
}
