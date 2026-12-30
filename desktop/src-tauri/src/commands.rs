use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::SystemTime,
};

use ariel_core::{
    sanitize_name, ArielError, DownloadItem, DownloadTarget, Engine, QuickSendSettings, Result, UploadFile,
};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{ipc::Invoke, AppHandle, Manager, State, WebviewWindow, Wry};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

use crate::{
    clipboard::{self, ClipboardContent},
    host, intake, os_menu, shortcut, sns_login, system, window,
};

/// Left behind by an update so that the new version opens its window.
pub const UPDATED_MARK: &str = "updated";

/// Where the local media proxy listens, with its secret. Not managed when it could not start.
pub struct MediaProxyBase(pub String);

type App<'a> = State<'a, Arc<Engine>>;

/// Files the user picked, dropped or pasted. Pages only learn an id, a name and a size, never a path,
/// and can only send what is listed here.
#[derive(Default)]
pub struct PickedFiles {
    last: AtomicU64,
    files: Mutex<HashMap<String, Entry>>,
}

struct Entry {
    file: UploadFile,
    /// A pasted picture that the app wrote itself, to be deleted once the page lets go of it.
    ephemeral: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    id: String,
    name: String,
    mime_type: String,
    size: u64,
}

impl PickedFiles {
    pub fn get(&self, id: &str) -> Option<UploadFile> {
        self.files.lock().unwrap().get(id).map(|entry| entry.file.clone())
    }

    fn list(&self, files: &mut HashMap<String, Entry>, file: UploadFile, ephemeral: bool) -> PickedFile {
        let id = (self.last.fetch_add(1, Ordering::Relaxed) + 1).to_string();
        let listed = PickedFile {
            id: id.clone(),
            name: file.name.clone(),
            mime_type: file.mime_type.clone(),
            size: file.size,
        };
        files.insert(id, Entry { file, ephemeral });
        listed
    }

    fn take(&self, ids: &[String]) -> Result<Vec<UploadFile>> {
        ids.iter()
            .map(|id| {
                self.get(id)
                    .ok_or_else(|| ArielError::local("INVALID_FILE", "선택한 파일을 읽을 수 없습니다"))
            })
            .collect()
    }
}

/// PDFs the server made for a page of this app, until the page closes them.
pub struct OpenedDocuments {
    folder: PathBuf,
    files: Mutex<HashMap<String, PathBuf>>,
}

impl OpenedDocuments {
    /// Starts with an empty folder: what a crash left there may have been behind a password.
    pub fn new(folder: PathBuf) -> Self {
        let _ = std::fs::remove_dir_all(&folder);
        Self { folder, files: Mutex::default() }
    }

    pub fn get(&self, id: &str) -> Option<PathBuf> {
        self.files.lock().unwrap().get(id).cloned()
    }

    pub fn close_all(&self) {
        self.files.lock().unwrap().clear();
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

/// Lists regular files. Folders and whatever cannot be read are left out.
pub fn register_files(app: &AppHandle, paths: Vec<PathBuf>) -> Vec<PickedFile> {
    let picked = app.state::<PickedFiles>();
    let mut files = picked.files.lock().unwrap();
    let readable = |path: PathBuf| {
        let size = std::fs::metadata(&path).ok().filter(std::fs::Metadata::is_file)?.len();
        let name = path.file_name()?.to_string_lossy().into_owned();
        let mime_type = mime_guess::from_path(&path).first_or_octet_stream().essence_str().to_owned();
        Some(UploadFile { path, name, mime_type, size })
    };
    paths.into_iter().filter_map(readable).map(|file| picked.list(&mut files, file, false)).collect()
}

/// Lists a pasted picture, numbered when another file of the same name is listed.
fn register_ephemeral_file(app: &AppHandle, mut file: UploadFile) -> PickedFile {
    let picked = app.state::<PickedFiles>();
    let mut files = picked.files.lock().unwrap();
    file.name = clipboard::free_name(&file.name, |name| files.values().any(|entry| entry.file.name == name));
    picked.list(&mut files, file, true)
}

pub fn state(app: &AppHandle) -> Value {
    let mut state = app.try_state::<Arc<Engine>>().map_or(Value::Null, |engine| engine.snapshot());
    state["launchAtStartup"] = json!(app.autolaunch().is_enabled().unwrap_or(false));
    state["osMenu"] = json!(os_menu::status());
    state["quickSendError"] = json!(app.try_state::<shortcut::ShortcutManager>().and_then(|m| m.error()));
    if let Some(proxy) = app.try_state::<MediaProxyBase>() {
        state["mediaProxyUrl"] = json!(proxy.inner().0);
    }
    state
}

fn failed(error: impl std::fmt::Display) -> ArielError {
    eprintln!("{error}");
    ArielError::local("SYSTEM_ERROR", "요청을 처리하지 못했습니다")
}

#[tauri::command]
fn get_state(app: AppHandle) -> Value {
    state(&app)
}

#[tauri::command]
async fn register(engine: App<'_>, server: Option<String>, name: String) -> Result<()> {
    engine.register(server.as_deref(), &name).await
}

#[tauri::command]
async fn save_server(engine: App<'_>, server: String) -> Result<()> {
    engine.save_server(&server).await
}

#[tauri::command]
async fn refresh(engine: App<'_>) -> Result<()> {
    engine.refresh().await
}

#[tauri::command]
async fn rename(engine: App<'_>, name: String) -> Result<()> {
    engine.rename(&name).await
}

#[tauri::command]
async fn request(engine: App<'_>, method: String, path: String, body: Option<Value>) -> Result<Value> {
    engine.request(&method, &path, body).await
}

#[tauri::command]
async fn pick_files(app: AppHandle) -> Result<Vec<PickedFile>> {
    let dialog = app.dialog().file();
    let picked =
        tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_files()).await.map_err(failed)?;
    let paths = picked.into_iter().flatten().filter_map(|file| file.into_path().ok()).collect();
    Ok(register_files(&app, paths))
}

pub fn read_clipboard() -> ClipboardContent {
    #[cfg(feature = "smoke")]
    if let Some(content) = crate::smoke::take_clipboard() {
        return content;
    }
    clipboard::read_system_clipboard()
}

#[derive(Default, Serialize)]
struct Pasted {
    files: Vec<PickedFile>,
    /// Copied text, only when there are no files and no picture.
    text: Option<String>,
}

/// Lists the copied files or the captured picture of the clipboard, or hands over its text.
#[tauri::command]
async fn paste_clipboard(app: AppHandle) -> Result<Pasted> {
    let paste = move || -> Result<Pasted> {
        match read_clipboard() {
            ClipboardContent::Files(paths) => {
                Ok(Pasted { files: register_files(&app, paths), ..Pasted::default() })
            }
            ClipboardContent::Image { width, height, rgba } => {
                let dir = app.path().app_local_data_dir().map_err(failed)?.join(clipboard::FOLDER);
                let now = chrono::Local::now();
                let file = clipboard::save_clipboard_image(&dir, width, height, &rgba, now).map_err(failed)?;
                Ok(Pasted { files: vec![register_ephemeral_file(&app, file)], ..Pasted::default() })
            }
            ClipboardContent::Text(text) => Ok(Pasted { text: Some(text), ..Pasted::default() }),
            ClipboardContent::Empty => Ok(Pasted::default()),
        }
    };
    tauri::async_runtime::spawn_blocking(paste).await.map_err(failed)?
}

/// Like [`paste_clipboard`], for files alone.
#[tauri::command]
async fn paste_files(app: AppHandle) -> Result<Vec<PickedFile>> {
    Ok(paste_clipboard(app).await?.files)
}

/// Has the server fetch the media of a post. Canceling the job ends that.
#[tauri::command]
async fn extract_sns(engine: App<'_>, job: String, url: String) -> Result<Value> {
    engine.extract_sns(&job, &url).await
}

#[tauri::command]
async fn open_sns_login(app: AppHandle, engine: App<'_>, provider: String) -> Result<sns_login::Outcome> {
    sns_login::open(&app, &engine, &provider).await
}

/// Has the server make a PDF of a locked document, or of a picked file, and returns its id.
#[tauri::command]
async fn open_document(
    engine: App<'_>,
    picked: State<'_, PickedFiles>,
    opened: State<'_, OpenedDocuments>,
    job: String,
    path: Option<String>,
    file: Option<String>,
    password: Option<String>,
) -> Result<String> {
    std::fs::create_dir_all(&opened.folder).map_err(failed)?;
    let id = uuid::Uuid::new_v4().to_string();
    let target = opened.folder.join(format!("{id}.pdf"));
    let made = match (path, file) {
        (Some(path), None) => {
            engine.unlock_document(&job, &path, password.as_deref().unwrap_or_default(), &target).await
        }
        (None, Some(file)) => {
            let files = picked.take(&[file])?;
            engine.convert_document(&job, &files[0], password.as_deref(), &target).await
        }
        _ => Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다")),
    };
    if let Err(error) = made {
        // Closing the viewer may have ended this halfway through the file.
        let _ = std::fs::remove_file(&target);
        return Err(error);
    }
    opened.files.lock().unwrap().insert(id.clone(), target);
    Ok(id)
}

#[tauri::command]
fn close_document(opened: State<'_, OpenedDocuments>, id: String) {
    if let Some(path) = opened.files.lock().unwrap().remove(&id) {
        let _ = std::fs::remove_file(path);
    }
}

/// Opens a link of a document in the browser or mail program of the system.
#[tauri::command]
fn open_link(app: AppHandle, url: String) -> Result<()> {
    let scheme = url.split(':').next().unwrap_or_default().to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https" | "mailto") {
        return Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다"));
    }
    app.opener().open_url(url, None::<&str>).map_err(failed)
}

#[tauri::command]
fn forget_files(picked: State<'_, PickedFiles>, ids: Vec<String>) {
    let mut files = picked.files.lock().unwrap();
    for id in ids {
        if let Some(entry) = files.remove(&id).filter(|entry| entry.ephemeral) {
            let _ = std::fs::remove_file(&entry.file.path);
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn upload_bundle(
    engine: App<'_>,
    picked: State<'_, PickedFiles>,
    job: String,
    storage: Option<String>,
    title: String,
    memo: String,
    tags: Option<Vec<String>>,
    files: Vec<String>,
    sns_sources: Option<String>,
    item_order: Option<String>,
) -> Result<Value> {
    let files = picked.take(&files)?;
    let tags = tags.unwrap_or_default();
    engine
        .upload_bundle(&job, storage.as_deref(), &title, &memo, &tags, files, sns_sources, item_order)
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn update_bundle(
    engine: App<'_>,
    picked: State<'_, PickedFiles>,
    job: String,
    bundle_id: String,
    storage: Option<String>,
    title: String,
    memo: String,
    tags: Vec<String>,
    keep_file_ids: Vec<String>,
    files: Vec<String>,
) -> Result<Value> {
    let files = picked.take(&files)?;
    engine
        .update_bundle(&job, &bundle_id, storage.as_deref(), &title, &memo, &tags, &keep_file_ids, files)
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn send_direct(
    engine: App<'_>,
    picked: State<'_, PickedFiles>,
    job: String,
    target: String,
    source_bundle_id: Option<String>,
    source_file_ids: Option<Vec<String>>,
    files: Vec<String>,
    sns_sources: Option<String>,
    item_order: Option<String>,
) -> Result<Value> {
    let files = picked.take(&files)?;
    let source = match (source_bundle_id.as_deref(), source_file_ids.as_deref()) {
        (Some(bundle_id), Some(file_ids)) if !file_ids.is_empty() => Some((bundle_id, file_ids)),
        _ => None,
    };
    engine.send_direct(&job, &target, source, files, sns_sources, item_order).await
}

#[tauri::command]
fn cancel_job(engine: App<'_>, job: String) {
    engine.cancel(&job);
}

/// Asks where to save, for several files for one folder, and starts the download. Returns its id, or
/// None when the user closed the dialog.
#[tauri::command]
async fn download(
    window: WebviewWindow,
    engine: App<'_>,
    bundle: String,
    files: Vec<DownloadItem>,
    all: bool,
) -> Result<Option<String>> {
    let Some(first) = files.first() else { return Ok(None) };
    let name = sanitize_name(&first.name);
    let folder = engine.download_folder();
    let dialog = window.dialog().file().set_parent(&window).set_directory(&folder);
    let ask = move || {
        #[cfg(feature = "smoke")]
        if let Some(answer) = crate::smoke::next_answer() {
            return answer.map(|chosen| if all { chosen } else { chosen.join(&name) });
        }
        let chosen =
            if all { dialog.blocking_pick_folder() } else { dialog.set_file_name(name).blocking_save_file() };
        chosen.and_then(|path| path.into_path().ok())
    };
    let asked = SystemTime::now();
    let Some(path) = tauri::async_runtime::spawn_blocking(ask).await.map_err(failed)? else {
        return Ok(None);
    };
    let target = if all { DownloadTarget::Folder(path) } else { DownloadTarget::file(path, asked) };
    engine.start_download(&bundle, files, target).map(Some)
}

#[tauri::command]
fn cancel_download(engine: App<'_>, id: String) {
    engine.cancel_download(&id);
}

#[tauri::command]
async fn set_auto_receive(engine: App<'_>, enabled: bool) -> Result<()> {
    engine.set_auto_receive(enabled).await
}

#[tauri::command]
fn set_launch_at_startup(app: AppHandle, enabled: bool) -> Result<()> {
    let launch = app.autolaunch();
    let result = if enabled { launch.enable() } else { launch.disable() };
    window::state_changed(&app);
    result.map_err(failed)
}

#[tauri::command]
fn set_os_menu(app: AppHandle, enabled: bool) -> Result<()> {
    let result = os_menu::set_enabled(enabled).map_err(|message| ArielError::local("SYSTEM_ERROR", message));
    window::state_changed(&app);
    result
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn set_quick_send(
    app: AppHandle,
    engine: App<'_>,
    enabled: bool,
    shortcut: String,
    save_shortcut: Option<String>,
    browser_send_shortcut: Option<String>,
    browser_save_shortcut: Option<String>,
    target_device_id: Option<String>,
    target_device_name: Option<String>,
) -> Result<()> {
    let current = engine.quick_send();
    shortcut::update(
        &app,
        &engine,
        QuickSendSettings {
            enabled,
            shortcut,
            save_shortcut: save_shortcut.unwrap_or(current.save_shortcut),
            browser_send_shortcut: browser_send_shortcut.unwrap_or(current.browser_send_shortcut),
            browser_save_shortcut: browser_save_shortcut.unwrap_or(current.browser_save_shortcut),
            target_device_id,
            target_device_name,
        },
    )
}

#[tauri::command]
async fn suspend_quick_send(app: AppHandle, suspended: bool) {
    shortcut::set_suspended(&app, suspended);
}

#[tauri::command]
fn take_external_intake(app: AppHandle) -> Vec<intake::ExternalIntake> {
    intake::take_queued(&app)
}

/// True when the user chose a folder.
#[tauri::command]
async fn pick_save_folder(app: AppHandle, engine: App<'_>) -> Result<bool> {
    let dialog = app.dialog().file();
    let picked =
        tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder()).await.map_err(failed)?;
    let Some(folder) = picked.and_then(|folder| folder.into_path().ok()) else { return Ok(false) };
    engine.set_save_folder(folder);
    engine.check_pending();
    Ok(true)
}

#[tauri::command]
fn open_save_folder(app: AppHandle, engine: App<'_>) -> Result<()> {
    host::open_folder(&app, &engine.save_folder_path())
}

#[tauri::command]
async fn accept_transfer(engine: App<'_>, id: String) -> Result<u32> {
    engine.accept(&id).await
}

#[tauri::command]
async fn reject_transfer(engine: App<'_>, id: String) -> Result<()> {
    engine.reject(&id).await
}

#[tauri::command]
async fn check_update(engine: App<'_>) -> Result<()> {
    engine.check_update().await
}

#[tauri::command]
async fn download_update(engine: App<'_>) -> Result<()> {
    engine.download_update().await
}

#[tauri::command]
async fn install_update(app: AppHandle, engine: App<'_>) -> Result<()> {
    let handle = app.clone();
    engine
        .install_update(move |release, bytes| {
            // The updater only checks the signature and swaps the app. The address is never used.
            let manifest = json!({
                "version": release.version,
                "platforms": {
                    system::UPDATE_TARGET: { "url": "https://localhost/", "signature": release.signature },
                },
            });
            let text = |error: tauri_plugin_updater::Error| error.to_string();
            let updater = handle.updater_builder().target(system::UPDATE_TARGET).build().map_err(text)?;
            let update = updater.restore_update(manifest).map_err(text)?.ok_or("not a newer version")?;
            let mark =
                handle.path().app_local_data_dir().map_err(|error| error.to_string())?.join(UPDATED_MARK);
            std::fs::write(&mark, []).map_err(|error| error.to_string())?;
            // On Windows this starts the installer and ends the app.
            let installed = update.install(bytes).map_err(text);
            if installed.is_err() {
                let _ = std::fs::remove_file(mark);
            }
            installed
        })
        .await?;
    app.restart()
}

/// Runs the commands for the pages of this app alone. Tauri refuses pages from elsewhere as well.
pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    let run = commands();
    move |invoke| {
        if invoke.message.webview_ref().label() != window::LABEL {
            invoke.resolver.reject("forbidden");
            return true;
        }
        run(invoke)
    }
}

fn commands() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        get_state,
        register,
        save_server,
        refresh,
        rename,
        request,
        pick_files,
        paste_clipboard,
        paste_files,
        extract_sns,
        open_sns_login,
        forget_files,
        open_document,
        close_document,
        open_link,
        upload_bundle,
        update_bundle,
        send_direct,
        cancel_job,
        download,
        cancel_download,
        set_auto_receive,
        set_launch_at_startup,
        set_os_menu,
        set_quick_send,
        suspend_quick_send,
        take_external_intake,
        pick_save_folder,
        open_save_folder,
        accept_transfer,
        reject_transfer,
        check_update,
        download_update,
        install_update,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_report,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_drop,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_clipboard,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_answer,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_close,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_window,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_resize,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_intake,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_quick_send,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_quick_save,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_browser_url,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_quick_browser_send,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_quick_browser_save,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_click_notification,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_notifications,
        #[cfg(feature = "smoke")]
        crate::smoke::smoke_opened_folders,
    ]
}
