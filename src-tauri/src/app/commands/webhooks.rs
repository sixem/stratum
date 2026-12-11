// Webhook settings commands. Only the main application webview may configure
// delivery or inspect unresolved work. The operations live in services::webhooks.
use crate::services::webhooks::{Edit, Settings, Webhooks, Work};
use tauri::{Manager, Webview};

use super::workers::run_blocking;

async fn with_webhooks<T: Send + 'static>(
    webview: Webview,
    f: impl FnOnce(&Webhooks) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if webview.label() != "main" {
        return Err("Webhooks are available in the main window.".into());
    }
    run_blocking(move || f(&webview.state::<Webhooks>())).await
}

#[tauri::command]
pub(crate) async fn webhook_settings(webview: Webview) -> Result<Settings, String> {
    with_webhooks(webview, Webhooks::settings).await
}

#[tauri::command]
pub(crate) async fn webhook_save(webview: Webview, edit: Edit) -> Result<(), String> {
    with_webhooks(webview, move |hooks| hooks.save(edit)).await
}

#[tauri::command]
pub(crate) async fn webhook_remove(webview: Webview, id: String) -> Result<(), String> {
    with_webhooks(webview, move |hooks| hooks.remove(&id)).await
}

#[tauri::command]
pub(crate) async fn webhook_test(webview: Webview, id: String) -> Result<(), String> {
    with_webhooks(webview, move |hooks| hooks.send_test(&id)).await
}

#[tauri::command]
pub(crate) async fn webhook_work(webview: Webview) -> Result<Work, String> {
    with_webhooks(webview, Webhooks::work).await
}

#[tauri::command]
pub(crate) async fn webhook_retry(webview: Webview, id: i64) -> Result<(), String> {
    with_webhooks(webview, move |hooks| hooks.retry(id)).await
}

#[tauri::command]
pub(crate) async fn webhook_retry_all(webview: Webview) -> Result<usize, String> {
    with_webhooks(webview, Webhooks::retry_all).await
}

#[tauri::command]
pub(crate) async fn webhook_dismiss_all(webview: Webview) -> Result<(), String> {
    with_webhooks(webview, Webhooks::dismiss_failed).await
}

#[tauri::command]
pub(crate) async fn webhook_dismiss(webview: Webview, id: Option<i64>) -> Result<(), String> {
    with_webhooks(webview, move |hooks| hooks.dismiss(id)).await
}
