// Carry a gallery reveal to the owning pane and its remote listing, if needed.
import { create } from "zustand";
import { planGalleryReveal, type GalleryOrigin, type GalleryReveal } from "@/lib/galleryReveal";
import { useBottomPaneStore } from "./bottomPaneStore";
import { useBottomSessionStore, useSessionStore } from "./sessionStore";

type RemoteReveal = { tabId: string; hostId: string; tabPath: string; path: string };
type RevealState = { request: GalleryReveal | null; remote: RemoteReveal | null };
export const useGalleryReveal = create<RevealState>(() => ({ request: null, remote: null }));

export function revealGalleryItem(path: string, hostId?: string, origin?: GalleryOrigin) {
  const request = planGalleryReveal(path, hostId, origin, {
    main: useSessionStore.getState(), bottom: useBottomSessionStore.getState(),
  });
  if (!request) return;
  if (request.pane === "bottom") useBottomPaneStore.setState({ open: true, active: true, navigation: null });
  else useBottomPaneStore.setState({ active: false });
  useGalleryReveal.setState({ request, remote: null });
}

export function clearGalleryReveal(request: GalleryReveal) {
  if (useGalleryReveal.getState().request === request) useGalleryReveal.setState({ request: null });
}

export function queueRemoteGalleryReveal(remote: RemoteReveal) {
  useGalleryReveal.setState({ remote });
}

export function clearRemoteGalleryReveal(remote: RemoteReveal) {
  if (useGalleryReveal.getState().remote === remote) useGalleryReveal.setState({ remote: null });
}
