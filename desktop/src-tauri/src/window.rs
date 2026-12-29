use std::sync::Arc;

use ariel_core::Engine;
use serde_json::json;
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use crate::commands;

/// The one window that shows the pages of this app.
pub const LABEL: &str = "main";

pub fn create(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::default())
        .title("ArielDrop")
        .inner_size(1440.0, 940.0)
        // Portrait and narrow windows switch to the mobile layout down to phone width.
        .min_inner_size(400.0, 600.0)
        .center()
        .visible(false);
    // Runs before the page, which may show a video right away.
    if let Some(proxy) = app.try_state::<commands::MediaProxyBase>() {
        let base = json!(proxy.inner().0);
        builder = builder.initialization_script(format!("window.__ARIEL_MEDIA_BASE__ = {base};"));
    }
    let window = builder.build()?;
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if let Some(window) = handle.get_webview_window(LABEL) {
                let _ = window.hide();
            }
            leave_dock(&handle);
        }
        // Also when it comes back from the task bar, which nothing else reports.
        WindowEvent::Focused(true) => {
            emit(&handle, "window-focused", json!(null));
            let engine = handle.try_state::<Arc<Engine>>().filter(|engine| !engine.is_online());
            if let Some(engine) = engine {
                let engine = Arc::clone(&engine);
                tauri::async_runtime::spawn(async move { engine.nudge() });
            }
        }
        WindowEvent::DragDrop(drag) => match drag {
            DragDropEvent::Enter { .. } => emit(&handle, "file-drag", json!(true)),
            DragDropEvent::Leave => emit(&handle, "file-drag", json!(false)),
            DragDropEvent::Drop { paths, .. } => {
                emit(&handle, "file-drag", json!(false));
                emit(&handle, "files-dropped", json!(commands::register_files(&handle, paths.clone())));
            }
            _ => {}
        },
        _ => {}
    });
    Ok(window)
}

fn emit(app: &AppHandle, event: &str, payload: serde_json::Value) {
    let _ = app.emit_to(LABEL, event, payload);
}

pub fn state_changed(app: &AppHandle) {
    emit(app, "state", commands::state(app));
}

pub fn job_progress(app: &AppHandle, job: &str, moved: u64, total: u64) {
    emit(app, "job-progress", json!({ "job": job, "moved": moved, "total": total }));
}

/// Shows the window. `transfer` is the waiting transfer to answer, if a notification named one.
pub fn open(app: &AppHandle, transfer: Option<String>) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    emit(app, "window-opened", json!(transfer));
    if let Some(engine) = app.try_state::<Arc<Engine>>() {
        let engine = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            engine.nudge();
            let _ = engine.check_update().await;
        });
    }
}

/// Shows the window for external file intake without switching to the incoming-receive screen.
pub fn open_for_intake(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    if let Some(engine) = app.try_state::<Arc<Engine>>() {
        let engine = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            engine.nudge();
        });
    }
}

/// On macOS a hidden app lives in the menu bar only.
pub fn leave_dock(_app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = _app.set_activation_policy(tauri::ActivationPolicy::Accessory);
}
