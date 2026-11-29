// One shared snapshot and polling schedule for the shell and index views.
import { create } from "zustand";
import { getIndexedSearchSnapshot } from "@/api/indexedSearch";
import type { IndexedDriveStatus, IndexedSearchServiceStatus } from "@/types";

type Snapshot = {
  service: IndexedSearchServiceStatus | null;
  drives: IndexedDriveStatus[];
  loaded: boolean;
  error: string | null;
};

export const useIndexedSearchStatusStore = create<Snapshot>(() => ({
  service: null, drives: [], loaded: false, error: null,
}));

const ACTIVE_INTERVAL_MS = 3_000;
const IDLE_INTERVAL_MS = 15_000;
const watchers = new Map<symbol, boolean>();
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: Promise<void> | undefined;

function sameFields(left: object, right: object) {
  const values = Object.entries(left);
  return values.length === Object.keys(right).length &&
    values.every(([key, value]) => Object.is(value, (right as Record<string, unknown>)[key]));
}

function sameDrives(left: IndexedDriveStatus[], right: IndexedDriveStatus[]) {
  return left.length === right.length && left.every((drive, index) => sameFields(drive, right[index]));
}

function schedule() {
  clearTimeout(timer);
  timer = undefined;
  if (!watchers.size) return;
  const { service, drives } = useIndexedSearchStatusStore.getState();
  const active = [...watchers.values()].some(Boolean) || service?.state === "starting" ||
    service?.state === "scanning" || drives.some(drive => drive.state === "queued" || drive.state === "scanning");
  timer = setTimeout(() => { timer = undefined; void refreshIndexedSearchStatus(); }, active ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS);
}

export function refreshIndexedSearchStatus(): Promise<void> {
  if (pending) return pending;
  pending = getIndexedSearchSnapshot().then(([service, drives]) => {
    useIndexedSearchStatusStore.setState(previous => ({
      service: service.status === "fulfilled" && (!previous.service || !sameFields(previous.service, service.value))
        ? service.value : previous.service,
      drives: drives.status === "fulfilled" && !sameDrives(previous.drives, drives.value)
        ? drives.value : previous.drives,
      loaded: true,
      error: service.status === "rejected" && drives.status === "rejected"
        ? "Indexed-search status is currently unavailable." : null,
    }));
  }).catch(() => {
    useIndexedSearchStatusStore.setState({ loaded: true, error: "Indexed-search status is currently unavailable." });
  }).finally(() => { pending = undefined; schedule(); });
  return pending;
}

// Changes to the backend must not reuse a snapshot requested before the change.
export async function refreshIndexedSearchStatusAfterChange() {
  if (pending) await pending;
  await refreshIndexedSearchStatus();
}

export function watchIndexedSearchStatus(foreground = false) {
  const id = Symbol();
  watchers.set(id, foreground);
  void refreshIndexedSearchStatus();
  return () => { watchers.delete(id); schedule(); };
}
