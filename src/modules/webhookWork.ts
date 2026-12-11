// Work reads unresolved deliveries from Rust. Coalesce notifications during a batch of failures.
import { getWebhookWork, type WebhookFailure, type WebhookWork } from "@/api/webhooks";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { toMessage } from "@/lib/fsUtils";

export type { WebhookFailure };
type Work = WebhookWork;
export const useWebhookWork = create<Work>(() => ({ failures: [], total: 0, missed: 0, error: null }));
let version = 0;
export async function refreshWebhookWork() {
  const request = ++version;
  try {
    const work = await getWebhookWork();
    if (request === version) useWebhookWork.setState(work);
  } catch (error) {
    if (request === version) useWebhookWork.setState({ error: toMessage(error, "Couldn't read webhook deliveries.") });
  }
}

export function watchWebhookWork() {
  if (!("__TAURI_INTERNALS__" in window)) return;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = listen("webhook-work-changed", () => {
    if (closed || timer !== undefined) return;
    timer = setTimeout(() => { timer = undefined; void refreshWebhookWork(); }, 100);
  });
  void stop.then(() => { if (!closed) void refreshWebhookWork(); }).catch(() => {
    if (!closed) useWebhookWork.setState({ error: "Couldn't subscribe to webhook delivery updates." });
  });
  return () => { closed = true; clearTimeout(timer); void stop.then(unlisten => unlisten()).catch(() => {}); };
}
