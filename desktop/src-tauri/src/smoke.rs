//! Drives the real app from the workflow: runs each script put into the `ariel-smoke` folder of the
//! temporary files in the page and writes its result next to it. Only compiled with `smoke`.

use std::{path::PathBuf, sync::Mutex, time::Duration};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::{
    clipboard::{self, ClipboardContent},
    commands::register_files,
};

/// A fixed place: an update starts the new version without the environment of the old one.
fn folder() -> PathBuf {
    std::env::temp_dir().join("ariel-smoke")
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(100));
        let scripts = std::fs::read_dir(folder()).into_iter().flatten().flatten().map(|entry| entry.path());
        for path in scripts.filter(|path| path.extension().is_some_and(|ext| ext == "js")) {
            let Ok(body) = std::fs::read_to_string(&path) else { continue };
            let _ = std::fs::remove_file(&path);
            let id = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            let script = format!(
                "(async () => {{ {body} }})()
                  .then((v) => ({{ ok: true, value: v ?? null }}), (e) => ({{ ok: false, value: String(e?.message ?? e) }}))
                  .then((value) => window.__TAURI_INTERNALS__.invoke('smoke_report', {{ id: '{id}', value }}))"
            );
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.eval(script);
            }
        }
    });
}

#[tauri::command]
pub fn smoke_report(id: String, value: Value) {
    let part = folder().join(format!("{id}.part"));
    if std::fs::write(&part, value.to_string()).is_ok() {
        let _ = std::fs::rename(part, folder().join(format!("{id}.out")));
    }
}

/// Hands files to the page like a drop onto the window, which a script cannot do.
#[tauri::command]
pub fn smoke_drop(app: AppHandle, paths: Vec<PathBuf>) {
    let files = register_files(&app, paths);
    let _ = app.emit_to("main", "files-dropped", json!(files));
}

/// What the next paste finds. A virtual screen has no program that could fill the real clipboard.
static CLIPBOARD: Mutex<Option<ClipboardContent>> = Mutex::new(None);

pub fn take_clipboard() -> Option<ClipboardContent> {
    CLIPBOARD.lock().unwrap().take()
}

#[derive(Deserialize)]
pub struct Picture {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

/// `image` is a captured picture, `paths` are copied files and folders and `text` is a copied text.
#[tauri::command]
pub fn smoke_clipboard(image: Option<Picture>, paths: Option<Vec<PathBuf>>, text: Option<String>) {
    let content = match (image, text) {
        (Some(Picture { width, height, rgba }), _) => ClipboardContent::Image { width, height, rgba },
        (None, Some(text)) => clipboard::text(&text),
        (None, None) => clipboard::regular_files(paths.unwrap_or_default()),
    };
    *CLIPBOARD.lock().unwrap() = Some(content);
}

/// Address the browser in front shows for the next shortcut. The inner nothing stands for no browser.
static BROWSER_URL: Mutex<Option<Option<String>>> = Mutex::new(None);

pub fn take_browser_url() -> Option<Option<String>> {
    BROWSER_URL.lock().unwrap().take()
}

#[tauri::command]
pub fn smoke_browser_url(url: Option<String>) {
    *BROWSER_URL.lock().unwrap() = Some(url);
}

/// Answer to the next question for a place to save, on systems that do not let a script press its buttons.
static ANSWER: Mutex<Option<Option<PathBuf>>> = Mutex::new(None);

pub fn next_answer() -> Option<Option<PathBuf>> {
    ANSWER.lock().unwrap().take()
}

/// `folder` is the chosen folder, or nothing to close the dialog.
#[tauri::command]
pub fn smoke_answer(folder: Option<PathBuf>) {
    *ANSWER.lock().unwrap() = Some(folder);
}

/// Closes the main window, or the named one, the way its close button does.
#[tauri::command]
pub fn smoke_close(app: AppHandle, label: Option<String>) {
    if let Some(window) = app.get_webview_window(label.as_deref().unwrap_or("main")) {
        let _ = window.close();
    }
}

#[tauri::command]
pub fn smoke_window(app: AppHandle) -> Value {
    let window = app.get_webview_window("main").expect("the window exists");
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window.inner_size().unwrap_or_default().to_logical::<f64>(scale);
    let monitor = window.primary_monitor().ok().flatten();
    let screen = monitor.map(|monitor| monitor.size().to_logical::<f64>(scale)).unwrap_or(size);
    json!({
        "visible": window.is_visible().unwrap_or(false),
        "width": size.width,
        "height": size.height,
        "screenWidth": screen.width,
        "screenHeight": screen.height,
    })
}

/// Resizes the main window in smoke tests to verify layout switching across aspect ratios.
#[tauri::command]
pub fn smoke_resize(app: AppHandle, width: f64, height: f64) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_size(tauri::LogicalSize::new(width, height));
    }
}

static NOTIFICATIONS: Mutex<Vec<Value>> = Mutex::new(Vec::new());

pub fn record_notification(id: i32, title: &str, body: &str) {
    NOTIFICATIONS.lock().unwrap().push(json!({ "id": id, "title": title, "body": body }));
}

#[tauri::command]
pub fn smoke_notifications() -> Vec<Value> {
    std::mem::take(&mut *NOTIFICATIONS.lock().unwrap())
}

static OPENED_FOLDERS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn record_opened_folder(path: PathBuf) {
    OPENED_FOLDERS.lock().unwrap().push(path.to_string_lossy().into_owned());
}

#[tauri::command]
pub fn smoke_opened_folders() -> Vec<String> {
    std::mem::take(&mut *OPENED_FOLDERS.lock().unwrap())
}

/// Simulates OS context menu / Quick Action file intake.
#[tauri::command]
pub fn smoke_intake(app: AppHandle, mode: String, paths: Vec<PathBuf>) -> bool {
    let mode = if mode == "direct" { crate::intake::IntakeMode::Direct } else { crate::intake::IntakeMode::Upload };
    crate::intake::submit_paths(&app, mode, paths)
}

/// Triggers the global shortcut background clipboard direct transfer path.
#[tauri::command]
pub async fn smoke_quick_send(app: AppHandle) {
    crate::shortcut::run_quick_send(&app).await;
}

/// Triggers the global shortcut background SNS media direct save path.
#[tauri::command]
pub async fn smoke_quick_save(app: AppHandle) {
    crate::shortcut::run_quick_save(&app).await;
}

/// Triggers the global shortcut that sends the media of the page in the browser.
#[tauri::command]
pub async fn smoke_quick_browser_send(app: AppHandle) {
    crate::shortcut::run_browser_send(&app).await;
}

/// Triggers the global shortcut that saves the media of the page in the browser.
#[tauri::command]
pub async fn smoke_quick_browser_save(app: AppHandle) {
    crate::shortcut::run_browser_save(&app).await;
}

/// Simulates clicking an OS notification banner by its recorded id.
#[tauri::command]
pub fn smoke_click_notification(app: AppHandle, id: Option<i32>) {
    crate::host::handle_notification_action(&app, id);
}
