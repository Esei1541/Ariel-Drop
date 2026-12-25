#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod clipboard;
mod commands;
mod host;
mod images;
#[cfg(feature = "smoke")]
mod smoke;
mod system;
mod tray;
mod window;

use std::sync::Arc;

use ariel_core::{start_media_proxy, Engine, EngineConfig};
use tauri::{Manager, RunEvent};
use tauri_plugin_notification::NotificationExt;

/// Passed by the launch at system start, which opens no window.
const HIDDEN_ARG: &str = "--hidden";

fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| window::open(app, None)))
        .plugin(tauri_plugin_autostart::Builder::new().arg(HIDDEN_ARG).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(commands::PickedFiles::default())
        .manage(host::Announced::default())
        .register_asynchronous_uri_scheme_protocol("ariel", images::respond)
        .invoke_handler(commands::handler());

    let app = builder
        .setup(|app| {
            let handle = app.handle().clone();
            // Clicks on notifications shown before this point would be lost.
            app.notification().on_action(move |action| {
                let id = action.notification().map(tauri_plugin_notification::ActiveNotification::id);
                window::open(&handle, id.and_then(|id| handle.state::<host::Announced>().take(id)));
            })?;

            let paths = app.path();
            let config = EngineConfig {
                data_dir: paths.app_local_data_dir()?,
                downloads_dir: paths.download_dir()?,
                home_dir: paths.home_dir()?,
                os_name: system::os_name(),
                computer_name: system::computer_name(),
                app_version: app.package_info().version.to_string(),
                update_target: system::UPDATE_TARGET.into(),
                fallback_ports: vec![10000, 8443, 443],
                allow_local_http: cfg!(feature = "smoke"),
            };
            app.manage(commands::OpenedDocuments::new(config.data_dir.join("documents")));
            clipboard::cleanup_dir(&config.data_dir.join(clipboard::FOLDER));
            // An update started by hand comes back with its window, however the app was launched.
            let updated = std::fs::remove_file(config.data_dir.join(commands::UPDATED_MARK)).is_ok();
            let engine = Engine::new(config, Box::new(host::Host(app.handle().clone())))?;
            app.manage(Arc::clone(&engine));
            let files = app.handle().clone();
            let picked = Box::new(move |id: &str| files.state::<commands::PickedFiles>().get(id));
            let proxy = tauri::async_runtime::block_on(start_media_proxy(Arc::clone(&engine), picked));
            // Without it videos still play through `ariel://`.
            match proxy {
                Ok(base) => _ = app.manage(commands::MediaProxyBase(base)),
                Err(error) => eprintln!("could not start the media proxy: {error}"),
            }
            tray::create(app.handle())?;
            window::create(app.handle())?;
            if updated || !std::env::args().any(|arg| arg == HIDDEN_ARG) {
                window::open(app.handle(), None);
            } else {
                window::leave_dock(app.handle());
            }
            tauri::async_runtime::spawn(engine.run());
            #[cfg(feature = "smoke")]
            smoke::start(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app starts");

    app.run(|_app, event| {
        if let RunEvent::Exit = &event {
            _app.state::<commands::OpenedDocuments>().close_all();
        }
        // A click on the Dock icon or on the app in Finder while it already runs.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = &event {
            window::open(_app, None);
        }
        let _: RunEvent = event;
    });
}
