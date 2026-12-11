// Stratum's Tauri entry point: plugins, managed state, window lifecycle and the
// command list. Startup work lives in `setup`; per-window clean-up in
// `release_webview_resources`.
use tauri::Manager;

// Stratum is Windows-only; stop other targets here with a clear message.
#[cfg(not(windows))]
compile_error!("Stratum only builds for Windows.");

mod app;
#[cfg(all(windows, debug_assertions))]
mod dev_profile;
mod domain;
mod platform;
mod services;
mod sync;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    if platform::windows::menu_host::run_if_requested() {
        return;
    }
    // Report missing DLLs, empty drives and similar failures to the caller instead of
    // showing Windows error boxes. Tools Stratum starts, such as FFmpeg, inherit this.
    #[cfg(target_os = "windows")]
    platform::windows::error_mode::suppress_error_boxes();
    let builder = tauri::Builder::default().on_window_event(handle_window_event);
    #[cfg(target_os = "windows")]
    let builder = builder
        .plugin(platform::windows::profile_instance::init())
        .plugin(platform::windows::webview_navigation::init())
        .manage(platform::windows::dragdrop::IncomingDrops::default())
        .manage(platform::windows::terminal::Terminals::default())
        .manage(services::remotes::Remotes::default())
        .manage(services::remotes::open::OpenJobs::default())
        .manage(platform::windows::menu_host::MenuHost::default())
        .on_page_load(handle_page_load);

    let builder = services::preview_protocol::register_preview_protocol(builder);
    let context = tauri::generate_context!();
    #[cfg(all(windows, debug_assertions))]
    let context = dev_profile::configure(context);

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(setup)
        .invoke_handler(tauri::generate_handler![
            app::commands::webhooks::webhook_settings,
            app::commands::webhooks::webhook_save,
            app::commands::webhooks::webhook_remove,
            app::commands::webhooks::webhook_test,
            app::commands::webhooks::webhook_work,
            app::commands::webhooks::webhook_retry,
            app::commands::webhooks::webhook_dismiss,
            app::commands::webhooks::webhook_retry_all,
            app::commands::webhooks::webhook_dismiss_all,
            app::commands::diagnostics::log_folder,
            app::commands::diagnostics::log_frontend_error,
            app::commands::updates::check_app_update,
            app::commands::updates::apply_app_update,
            app::commands::backup::open_stratum_backup,
            app::commands::backup::save_stratum_backup,
            app::commands::backup::probe_backup_folders,
            app::commands::filesystem::get_home,
            app::commands::filesystem::get_places,
            app::commands::filesystem::list_drives,
            app::commands::filesystem::ensure_dir,
            app::commands::filesystem::create_folder,
            app::commands::filesystem::create_tracked_folder,
            app::commands::filesystem::remove_created_folder_if_empty,
            app::commands::filesystem::create_file,
            app::commands::filesystem::drive_info,
            app::commands::filesystem::list_dir,
            app::commands::filesystem::list_dir_with_parent,
            app::commands::filesystem::stat_entries,
            app::commands::filesystem::stat_dir_children,
            app::commands::filesystem::list_folder_thumb_samples_batch,
            app::commands::filesystem::parent_dir,
            app::commands::transfers::plan_copy_entries,
            app::commands::transfers::inspect_overwrite_targets,
            app::commands::transfers::plain_directories,
            app::commands::transfers::equivalent_drop_names,
            app::commands::transfers::local_overwrite_recovery,
            app::commands::transfers::acknowledge_local_overwrite,
            app::commands::transfers::matching_drop_paths,
            app::commands::transfers::copy_entries,
            app::commands::transfers::transfer_entries,
            app::commands::transfers::list_transfer_jobs,
            app::commands::transfers::pause_transfer_job,
            app::commands::transfers::resume_transfer_job,
            app::commands::transfers::cancel_transfer_job,
            app::commands::transfers::begin_transfer_shutdown,
            app::commands::transfers::wait_for_transfer_shutdown,
            app::commands::transfers::reopen_transfer_queue,
            app::commands::clipboard::set_clipboard_paths,
            app::commands::clipboard::set_clipboard_text,
            app::commands::clipboard::set_remote_clipboard,
            app::commands::clipboard::get_clipboard_paths,
            app::commands::clipboard::get_file_clipboard,
            app::commands::clipboard::stage_clipboard_files,
            app::commands::clipboard::finish_file_cut,
            app::commands::transfers::delete_entries,
            app::commands::transfers::trash_entries,
            app::commands::filesystem::restore_recycle_items,
            app::commands::filesystem::validate_batch_rename,
            app::commands::filesystem::rename_entry,
            app::commands::filesystem::start_dir_watch,
            app::commands::filesystem::stop_dir_watch,
            app::commands::dragdrop::start_drag,
            app::commands::dragdrop::release_drop_stage,
            app::commands::dragdrop::file_drop_listener_ready,
            app::commands::dragdrop::cancel_drag_start,
            #[cfg(windows)]
            app::commands::devices::list_portable_devices,
            #[cfg(windows)]
            app::commands::devices::list_device_folder,
            #[cfg(windows)]
            app::commands::devices::copy_device_items,
            #[cfg(windows)]
            app::commands::devices::open_device_item,
            #[cfg(windows)]
            app::commands::devices::start_device_drag,
            app::commands::media::request_thumbnails,
            app::commands::media::open_thumbnail_scope,
            app::commands::media::close_thumbnail_scope,
            app::commands::media::set_thumb_paused,
            app::commands::open::open_path,
            app::commands::shell_menu::show_shell_context_menu,
            app::commands::shell_menu::warm_shell_context_menu,
            app::commands::open::open_path_properties,
            app::commands::open::list_open_with_handlers,
            app::commands::open::open_path_with_handler,
            app::commands::open::open_path_with_dialog,
            app::commands::indexed_search::get_indexed_search_catalog_path,
            app::commands::indexed_search::get_indexed_search_status,
            app::commands::indexed_search::set_indexed_search_enabled,
            app::commands::indexed_search::nudge_indexed_search,
            app::commands::indexed_search::list_indexed_drive_statuses,
            app::commands::indexed_search::list_indexable_drive_roots,
            app::commands::indexed_search::query_indexed_paths,
            app::commands::indexed_search::begin_indexed_query,
            app::commands::indexed_search::cancel_indexed_query,
            app::commands::indexed_search::query_indexed_path_page,
            app::commands::indexed_search::query_indexed_folder_page,
            app::commands::indexed_search::quick_move_destination_exists,
            app::commands::indexed_search::rebuild_indexed_drive,
            app::commands::media::get_thumb_cache_dir,
            app::commands::media::clear_thumb_cache,
            app::commands::media::get_thumb_cache_size,
            app::commands::media::get_image_info,
            app::commands::media::convert_media_entries,
            app::commands::media::get_file_icons,
            app::commands::media::get_executable_icons,
            #[cfg(windows)]
            app::commands::remotes::session::remote_connect,
            #[cfg(windows)]
            app::commands::remotes::session::remote_disconnect,
            #[cfg(windows)]
            app::commands::remotes::session::remote_list,
            #[cfg(windows)]
            app::commands::remotes::session::remote_begin_listing,
            #[cfg(windows)]
            app::commands::remotes::session::remote_cancel_listing,
            app::commands::remotes::session::remote_properties,
            #[cfg(windows)]
            app::commands::remotes::thumbnails::remote_begin_thumbnail,
            #[cfg(windows)]
            app::commands::remotes::thumbnails::remote_cancel_thumbnail,
            #[cfg(windows)]
            app::commands::remotes::thumbnails::remote_thumbnail,
            app::commands::remotes::session::remote_link_target,
            app::commands::remotes::session::remote_resolve_target,
            app::commands::remotes::operations::remote_create_entry,
            app::commands::remotes::operations::remote_rename_entry,
            app::commands::remotes::operations::remote_move_entry,
            app::commands::remotes::recovery::remote_move_recovery_list,
            app::commands::remotes::recovery::remote_recovery_details,
            app::commands::remotes::recovery::remote_recovery_acknowledge,
            app::commands::remotes::recovery::remote_finish_interrupted_transfers,
            app::commands::remotes::operations::remote_acknowledge_delete_recovery,
            app::commands::remotes::recovery::remote_move_recovery_delete,
            app::commands::remotes::recovery::remote_move_destination_stages,
            app::commands::remotes::recovery::remote_move_destination_cleanup,
            app::commands::remotes::recovery::remote_move_recovery_restore,
            app::commands::remotes::recovery::remote_move_recovery_forget,
            app::commands::remotes::operations::remote_delete_entries,
            app::commands::remotes::thumbnails::prepare_remote_video_thumbnail,
            app::commands::remotes::thumbnails::store_remote_video_thumbnail,
            #[cfg(windows)]
            app::commands::remotes::transfer::remote_transfer_file,
            app::commands::remotes::transfer::remote_transfer_batch,
            #[cfg(windows)]
            app::commands::remotes::transfer::remote_transfer_conflict_decision,
            app::commands::remotes::transfer::remote_transfer_preflight_ended,
            app::commands::remotes::open::remote_start_open,
            app::commands::remotes::open::remote_cancel_open,
            app::commands::remotes::open::remote_local_copies,
            app::commands::remotes::thumbnails::create_remote_preview_grant,
            app::commands::remotes::thumbnails::store_remote_gallery_thumbnail,
            app::commands::open::get_shell_availability,
            app::commands::media::get_ffmpeg_status,
            app::commands::media::install_ffmpeg,
            app::commands::open::open_shell,
            #[cfg(windows)]
            app::commands::terminal::terminal_open,
            #[cfg(windows)]
            app::commands::terminal::list_terminal_fonts,
            #[cfg(windows)]
            app::commands::terminal::terminal_link_directory,
            #[cfg(windows)]
            app::commands::terminal::terminal_read,
            #[cfg(windows)]
            app::commands::terminal::terminal_write,
            #[cfg(windows)]
            app::commands::terminal::terminal_resize,
            #[cfg(windows)]
            app::commands::terminal::terminal_close,
            app::commands::system::is_windows_11,
            app::commands::system::get_indexing_launch_preferences,
            app::commands::media::create_preview_grant,
            app::commands::media::release_preview_grant,
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(handle_run_event);
}

// Starts logging, background services and the state that commands share.
fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app::log::init(app.path().app_log_dir()?);
    #[cfg(target_os = "windows")]
    let windows_build = app::commands::system::query_windows_build_number();
    app::log::record_startup(&app.package_info().version.to_string(), windows_build);
    // Keep a failed or stalled WebView startup from leaving an invisible process.
    if let Some(window) = app.get_webview_window("main") {
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(8)).await;
            if matches!(window.is_visible(), Ok(false)) {
                let _ = window.show();
            }
        });
    }
    #[cfg(target_os = "windows")]
    if let Err(error) = platform::windows::profile_instance::register_window(app.handle()) {
        crate::app_log!("Failed to register the profile window: {error}");
    }
    #[cfg(target_os = "windows")]
    if let Err(error) =
        platform::windows::console::install_console_exit_handler(&app.handle().clone())
    {
        crate::app_log!("Failed to install console exit handler: {error}");
    }

    #[cfg(target_os = "windows")]
    {
        let handle = app.handle().clone();
        tauri::async_runtime::spawn_blocking(move || services::remotes::open::cleanup(&handle));
    }
    let thumbnails = domain::media::thumbs::init(app.handle().clone());
    app.manage(thumbnails);
    app.manage(services::watch::DirWatchHandle::default());
    let events = services::operation_events::OperationEvents::default();
    app.manage(services::webhooks::Webhooks::init(
        app.handle(),
        events.clone(),
    ));
    let journal = domain::filesystem::transfer::recovery::OverwriteJournal::new(
        app.path().app_local_data_dir()?.join("overwrite-recovery"),
    );
    app.manage(
        services::transfer_manager::TransferManagerHandle::with_recovery(
            events.clone(),
            journal.clone(),
        ),
    );
    app.manage(journal.clone());
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = journal.recover() {
            crate::app_log!("Could not recover local overwrites: {error}");
        }
    });
    app.manage(events);
    app.manage(services::indexed_search::IndexedSearchHandle::init(
        app.handle().clone(),
    ));
    Ok(())
}

// A window that closes or a page that reloads gives up its remote sessions,
// terminals, open jobs and drop listeners.
#[cfg(target_os = "windows")]
fn release_webview_resources<M: Manager<tauri::Wry>>(manager: &M, label: &str) {
    manager
        .state::<services::remotes::open::OpenJobs>()
        .cancel_all();
    manager.state::<services::remotes::Remotes>().clear(label);
    manager
        .state::<platform::windows::terminal::Terminals>()
        .clear(label);
    manager
        .state::<platform::windows::dragdrop::IncomingDrops>()
        .unsubscribe(label);
}

#[cfg_attr(not(target_os = "windows"), allow(unused_variables))]
fn handle_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    #[cfg(target_os = "windows")]
    match event {
        tauri::WindowEvent::Focused(true) => {
            platform::dragdrop::schedule_registration(window, false)
        }
        tauri::WindowEvent::Destroyed => {
            release_webview_resources(window, window.label());
            platform::windows::dragdrop::unregister_drop_target(window.label());
        }
        _ => {}
    }
}

#[cfg(target_os = "windows")]
fn handle_page_load(webview: &tauri::Webview, payload: &tauri::webview::PageLoadPayload<'_>) {
    match payload.event() {
        tauri::webview::PageLoadEvent::Started => {
            release_webview_resources(webview, webview.label())
        }
        tauri::webview::PageLoadEvent::Finished => {
            platform::dragdrop::schedule_registration(&webview.window(), true)
        }
    }
}

// Exit waits for running transfers when the user asked it to, then stops the
// webhook and indexing workers.
fn handle_run_event(app: &tauri::AppHandle, event: tauri::RunEvent) {
    if let tauri::RunEvent::ExitRequested { code, ref api, .. } = event {
        if let Some(jobs) = app.try_state::<services::transfer_manager::TransferManagerHandle>() {
            if jobs.defer_process_exit(app, code, api) {
                return;
            }
        }
    }
    if matches!(
        event,
        tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
    ) {
        if let Some(webhooks) = app.try_state::<services::webhooks::Webhooks>() {
            webhooks.shutdown();
        }
        if let Some(indexed_search) =
            app.try_state::<services::indexed_search::IndexedSearchHandle>()
        {
            indexed_search.shutdown();
        }
    }
}
