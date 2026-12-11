// Webhook settings and the deliveries that failed. Tokens and URLs are kept by
// the backend; the frontend only sees whether a hook has a token.
import { invoke } from "@tauri-apps/api/core";

export type Webhook = { id: string; name: string; origin: string; enabled: boolean; events: string[]; hasToken: boolean };
export type WebhookEdit = Pick<Webhook, "name" | "enabled" | "events"> & { id?: string; url?: string; token?: string };
export type WebhookConfig = { hooks: Webhook[]; eventTypes: string[] };
export type WebhookFailure = { id: number; name: string; origin: string; kind: string; eventId: string;
  error: string; attempts: number; canRetry: boolean };
export type WebhookWork = { failures: WebhookFailure[]; total: number; missed: number; error: string | null };

export const getWebhookSettings = () => invoke<WebhookConfig>("webhook_settings");
export const saveWebhook = (edit: WebhookEdit) => invoke<void>("webhook_save", { edit });
export const removeWebhook = (id: string) => invoke<void>("webhook_remove", { id });
// The result arrives later as a "webhook-test-finished" event.
export const testWebhook = (id: string) => invoke<void>("webhook_test", { id });

export const getWebhookWork = () => invoke<WebhookWork>("webhook_work");
export const retryWebhookDelivery = (id: number) => invoke<void>("webhook_retry", { id });
// A null ID dismisses the notice about deliveries missed while the app was closed.
export const dismissWebhookDelivery = (id: number | null) => invoke<void>("webhook_dismiss", { id });
// Returns how many deliveries were queued again.
export const retryAllWebhookDeliveries = () => invoke<number>("webhook_retry_all");
export const dismissAllWebhookDeliveries = () => invoke<void>("webhook_dismiss_all");
