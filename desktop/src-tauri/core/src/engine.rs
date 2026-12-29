use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, Weak,
    },
    time::{Duration, Instant, SystemTime},
};

use futures_util::StreamExt;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::{
    client::{disk_error, Api, OnProgress, Session, UploadFile, SNS_EXTRACT_PATH},
    identity::DeviceKey,
    media::{MediaInfo, MediaResponse},
    media_cache::{MediaCache, Source},
    names,
    receive::{self, Ledger, Receipts, Transfer},
    server_url,
    store::{DeviceStatus, QuickSendSettings, Registration, Saved, SavedReceipt},
    update::{is_newer, DesktopRelease},
    ArielError, Result,
};

const PENDING_POLL: Duration = Duration::from_secs(5);
const RECONNECT_DELAYS: [u64; 4] = [1, 2, 3, 5];
/// Waits before asking the server again while the app looks offline.
const RECOVERY_DELAYS: [u64; 3] = [2, 3, 5];
/// Waits between attempts at one automatic receive. After the last one the user is told.
const RECEIVE_RETRY_DELAYS: [u64; 3] = [10, 30, 60];

pub struct EngineConfig {
    pub data_dir: PathBuf,
    pub downloads_dir: PathBuf,
    pub home_dir: PathBuf,
    /// Shown under the device name, such as `macOS 26`.
    pub os_name: String,
    pub computer_name: String,
    pub app_version: String,
    /// `{os}-{arch}` of the builds this computer can install.
    pub update_target: String,
    /// Ports to look for the server on when the given one does not answer.
    pub fallback_ports: Vec<u16>,
    /// Accepts `http://127.0.0.1` servers. For tests only.
    pub allow_local_http: bool,
}

/// What the engine asks of the app around it. Calls come from any thread and must not block.
pub trait EngineHost: Send + Sync + 'static {
    fn state_changed(&self);
    fn job_progress(&self, job: &str, moved: u64, total: u64);
    /// A transfer waits for the user's answer.
    fn incoming(&self, transfer: &Transfer);
    fn received(&self, transfer: &Transfer, folder: &Path);
    fn receive_failed(&self, reason: &str);
}

/// A shared file, or a whole bundle as ZIP, to download.
#[derive(Debug, Clone, Deserialize)]
pub struct DownloadItem {
    pub path: String,
    pub name: String,
    /// None when only the server finds out while it sends, like for a ZIP.
    pub size: Option<u64>,
}

/// Where the user wants a download.
#[derive(Debug, Clone)]
pub enum DownloadTarget {
    /// One item under exactly this name.
    File { path: PathBuf, replaced: Option<names::Stamp> },
    /// Every item under its own name.
    Folder(PathBuf),
}

impl DownloadTarget {
    /// The answer to a dialog that opened at `asked` and asks before it takes the name of a file.
    pub fn file(path: PathBuf, asked: SystemTime) -> Self {
        let replaced = names::agreed(&path, asked);
        Self::File { path, replaced }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum DownloadKind {
    File,
    Zip,
    All,
}

/// A download the user started.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Download {
    id: String,
    bundle_id: String,
    kind: DownloadKind,
    /// Path of the first item on the server.
    source: String,
    name: String,
    file_count: usize,
    running: bool,
    moved: u64,
    /// 0 while unknown.
    total: u64,
    saved_count: usize,
    failed_count: usize,
    error: Option<String>,
    #[serde(skip)]
    token: CancellationToken,
}

pub struct ImageData {
    pub media_type: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SavedSnsMedia {
    pub folder: PathBuf,
    pub count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum UpdatePhase {
    Idle,
    Checking,
    Downloading,
    Ready,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateState {
    phase: UpdatePhase,
    release: Option<DesktopRelease>,
    moved: u64,
    total: u64,
    error: Option<String>,
}

impl UpdateState {
    const NONE: Self = Self { phase: UpdatePhase::Idle, release: None, moved: 0, total: 0, error: None };
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Receiving {
    transfer_id: String,
    moved: u64,
    total: u64,
}

struct Inner {
    saved: Saved,
    online: bool,
    pending: Vec<Transfer>,
    /// Whether `pending` was asked of the server yet.
    pending_known: bool,
    announced: BTreeSet<String>,
    /// Transfers answered here. A list requested earlier may still name them.
    finished: BTreeSet<String>,
    receiving: Option<Receiving>,
    receive_attempts: BTreeMap<String, usize>,
    /// When the next automatic attempt at a transfer that failed may start.
    receive_retry_after: BTreeMap<String, Instant>,
    settings_error: Option<String>,
    syncing_auto_receive: bool,
    update: UpdateState,
    jobs: BTreeMap<String, CancellationToken>,
    downloads: Vec<Download>,
}

pub struct Engine {
    this: Weak<Self>,
    config: EngineConfig,
    api: Api,
    key: Arc<DeviceKey>,
    host: Box<dyn EngineHost>,
    inner: Mutex<Inner>,
    media_cache: MediaCache,
    /// Wakes the background loop: the server, the registration or the settings changed.
    wake: Notify,
    /// Ends the current event stream so that the loop looks at the new registration.
    disconnect: Notify,
    /// Wakes the recovery loop: the app just went offline, or the user is back at it.
    offline_wake: Notify,
    receive_lock: tokio::sync::Mutex<()>,
    /// Keeps an older list of waiting transfers from replacing a newer one.
    list_lock: tokio::sync::Mutex<()>,
    port_lock: tokio::sync::Mutex<()>,
    update_lock: tokio::sync::Mutex<()>,
}

impl Engine {
    pub fn new(config: EngineConfig, host: Box<dyn EngineHost>) -> std::io::Result<Arc<Self>> {
        let key = DeviceKey::load_or_create(&config.data_dir.join("device.key"))?;
        let mut saved = Saved::load(&config.data_dir.join("state.json"));
        let fingerprint = key.fingerprint();
        // A registration made with a key that is gone cannot sign in any more.
        saved.registrations.retain(|_, registration| registration.fingerprint == fingerprint);
        let _ = std::fs::remove_dir_all(config.data_dir.join("updates"));
        Ok(Arc::new_cyclic(|this| Self {
            this: this.clone(),
            api: Api::new(&format!("ArielDrop-Desktop/{}", config.app_version)),
            key: Arc::new(key),
            host,
            inner: Mutex::new(Inner {
                saved,
                online: true,
                pending: Vec::new(),
                pending_known: false,
                announced: BTreeSet::new(),
                finished: BTreeSet::new(),
                receiving: None,
                receive_attempts: BTreeMap::new(),
                receive_retry_after: BTreeMap::new(),
                settings_error: None,
                syncing_auto_receive: false,
                update: UpdateState::NONE,
                jobs: BTreeMap::new(),
                downloads: Vec::new(),
            }),
            media_cache: MediaCache::new(),
            wake: Notify::new(),
            disconnect: Notify::new(),
            offline_wake: Notify::new(),
            receive_lock: Default::default(),
            list_lock: Default::default(),
            port_lock: Default::default(),
            update_lock: Default::default(),
            config,
        }))
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Changes the state, writes the part that survives a restart and tells the screens.
    fn change<T>(&self, edit: impl FnOnce(&mut Inner) -> T) -> T {
        let result = {
            let mut inner = self.lock();
            let result = edit(&mut inner);
            if let Err(error) = inner.saved.save(&self.config.data_dir.join("state.json")) {
                eprintln!("could not save the settings: {error}");
            }
            result
        };
        self.host.state_changed();
        result
    }

    /// Changes only what lives in memory.
    fn show(&self, edit: impl FnOnce(&mut Inner)) {
        edit(&mut self.lock());
        self.host.state_changed();
    }

    /// Everything the screens draw from.
    pub fn snapshot(&self) -> Value {
        let inner = self.lock();
        let registration = inner.saved.registration();
        let status = registration.map_or(DeviceStatus::Unregistered, |r| r.status);
        json!({
            "appVersion": self.config.app_version,
            "serverUrl": inner.saved.server_url,
            "status": status,
            "online": inner.online,
            "deviceName": registration.map(|r| r.name.as_str())
                .or(inner.saved.device_name.as_deref())
                .unwrap_or(&self.config.computer_name),
            "osName": self.config.os_name,
            "fingerprint": registration.map(|r| r.fingerprint.as_str()),
            "autoReceive": inner.saved.auto_receive,
            "syncingAutoReceive": inner.syncing_auto_receive,
            "saveFolder": self.folder_label(inner.saved.save_folder.as_deref()),
            "settingsError": inner.settings_error,
            "pending": inner.pending,
            "pendingKnown": inner.pending_known,
            "receiving": inner.receiving,
            "update": inner.update,
            "downloads": inner.downloads,
            "quickSend": inner.saved.quick_send,
        })
    }

    pub fn is_approved(&self) -> bool {
        self.status() == Some(DeviceStatus::Approved)
    }

    pub fn quick_send(&self) -> QuickSendSettings {
        self.lock().saved.quick_send.clone()
    }

    pub fn set_quick_send(&self, settings: QuickSendSettings) {
        self.change(|inner| inner.saved.quick_send = settings);
    }

    fn status(&self) -> Option<DeviceStatus> {
        self.lock().saved.registration().map(|r| r.status)
    }

    /// Whether the last request got an answer.
    pub fn is_online(&self) -> bool {
        self.lock().online
    }

    pub fn auto_receive(&self) -> bool {
        self.lock().saved.auto_receive
    }

    fn default_folder(&self) -> PathBuf {
        self.config.downloads_dir.join("ArielDrop")
    }

    fn folder_label(&self, chosen: Option<&Path>) -> String {
        chosen.map_or_else(|| self.path_label(&self.default_folder()), |folder| self.path_label(folder))
    }

    /// `Downloads / ArielDrop`, leaving out the home folder.
    fn path_label(&self, folder: &Path) -> String {
        let shown = folder.strip_prefix(&self.config.home_dir).unwrap_or(folder);
        let parts: Vec<_> = shown
            .components()
            .map(|part| part.as_os_str().to_string_lossy().trim_matches(['/', '\\']).to_owned())
            .filter(|part| !part.is_empty())
            .collect();
        if parts.is_empty() {
            folder.to_string_lossy().into_owned()
        } else {
            parts.join(" / ")
        }
    }

    // ---- talking to the server ----

    fn session(&self) -> Result<Session> {
        let inner = self.lock();
        let registration = inner
            .saved
            .registration()
            .ok_or_else(|| ArielError::local("UNREGISTERED", "등록된 기기가 없습니다"))?;
        Ok(Session {
            api: self.api.clone(),
            base: inner.saved.server_url.clone(),
            device_id: registration.device_id.clone(),
            key: self.key.clone(),
        })
    }

    fn is_current(&self, session: &Session) -> bool {
        let inner = self.lock();
        inner.saved.server_url == session.base
            && inner.saved.registration().is_some_and(|r| r.device_id == session.device_id)
    }

    /// Runs a signed request, moving to another published port when this one does not answer, and
    /// keeps the shown connection state in step with the answer.
    async fn call<T, F, Fut>(&self, request: F) -> Result<T>
    where
        F: Fn(Session) -> Fut,
        Fut: Future<Output = Result<T>>,
    {
        self.call_while(|| true, request).await
    }

    /// Like [`Self::call`], but only starts over on another port while `repeatable` says so.
    async fn call_while<T, F, Fut>(&self, repeatable: impl Fn() -> bool, request: F) -> Result<T>
    where
        F: Fn(Session) -> Fut,
        Fut: Future<Output = Result<T>>,
    {
        let mut session = self.session()?;
        let mut result = request(session.clone()).await;
        if result.as_ref().is_err_and(ArielError::may_be_wrong_port) && repeatable() {
            if let Some(base) = self.find_other_port(&session.base).await {
                session.base = base;
                result = request(session.clone()).await;
            }
        }
        if self.is_current(&session) {
            self.observe(result.as_ref().err());
        }
        result
    }

    fn observe(&self, error: Option<&ArielError>) {
        let status = match error {
            Some(error) if (error.status, error.code.as_str()) == (403, "DEVICE_REVOKED") => {
                Some(DeviceStatus::Revoked)
            }
            Some(error) if (error.status, error.code.as_str()) == (403, "DEVICE_PENDING") => {
                Some(DeviceStatus::Pending)
            }
            // The server gives this answer for a device it no longer knows.
            Some(error) if (error.status, error.code.as_str()) == (401, "AUTHENTICATION_FAILED") => {
                Some(DeviceStatus::Unregistered)
            }
            _ => None,
        };
        let online = !error.is_some_and(ArielError::is_network);
        let (same_status, same_online) = {
            let inner = self.lock();
            let now = inner.saved.registration().map(|r| r.status);
            (status.is_none() || status == now, inner.online == online)
        };
        if !same_status {
            self.set_status(status.expect("a changed status"));
        }
        if !same_online {
            self.set_online(online);
        }
    }

    /// Only a change wakes the recovery loop. Its own failed requests must not cut its waits short.
    fn set_online(&self, online: bool) {
        self.show(|inner| inner.online = online);
        if !online {
            self.offline_wake.notify_one();
        }
    }

    fn set_status(&self, status: DeviceStatus) {
        self.change(|inner| {
            if status == DeviceStatus::Unregistered {
                let url = inner.saved.server_url.clone();
                inner.saved.registrations.remove(&url);
            } else if let Some(registration) = inner.saved.registration_mut() {
                registration.status = status;
            }
            if status != DeviceStatus::Approved {
                forget_session(inner);
            }
        });
        self.reconnect();
    }

    fn reconnect(&self) {
        self.disconnect.notify_waiters();
        self.wake.notify_one();
    }

    async fn find_other_port(&self, failed: &str) -> Option<String> {
        let _guard = self.port_lock.lock().await;
        let current = self.lock().saved.server_url.clone();
        let candidates = server_url::fallback_candidates(failed, &self.config.fallback_ports);
        if current != failed {
            // Another request already moved to the port that answers.
            return candidates.contains(&current).then_some(current);
        }
        for candidate in candidates {
            if self.api.probe(&candidate).await {
                if self.lock().saved.server_url != failed {
                    return None;
                }
                self.change(|inner| {
                    if let Some(registration) = inner.saved.registration().cloned() {
                        inner.saved.registrations.insert(candidate.clone(), registration);
                    }
                    inner.saved.server_url = candidate.clone();
                });
                return Some(candidate);
            }
        }
        None
    }

    // ---- registration ----

    /// Switches to another server and whatever this computer knows about it.
    fn use_server(&self, url: &str) {
        if self.lock().saved.server_url == url {
            return;
        }
        self.change(|inner| {
            inner.saved.server_url = url.to_owned();
            inner.online = true;
            inner.saved.quick_send.enabled = false;
            inner.saved.quick_send.target_device_id = None;
            inner.saved.quick_send.target_device_name = None;
            forget_session(inner);
        });
        self.reconnect();
    }

    fn parse_server(&self, input: &str) -> Result<String> {
        server_url::normalize(input, self.config.allow_local_http)
            .ok_or_else(|| ArielError::local("INVALID_URL", "https:// 주소를 입력하세요"))
    }

    pub async fn register(&self, server: Option<&str>, name: &str) -> Result<()> {
        let name = valid_name(name)?;
        if let Some(server) = server {
            self.use_server(&self.parse_server(server)?);
        }
        let mut base = self.lock().saved.server_url.clone();
        if base.is_empty() {
            return Err(ArielError::local("INVALID_URL", "https:// 주소를 입력하세요"));
        }
        let public_key = self.key.public_key_base64();
        let mut result = self.api.register(&base, name, &self.config.os_name, &public_key).await;
        if result.as_ref().is_err_and(ArielError::may_be_wrong_port) {
            if let Some(other) = self.find_other_port(&base).await {
                base = other;
                result = self.api.register(&base, name, &self.config.os_name, &public_key).await;
            }
        }
        self.set_online(!result.as_ref().is_err_and(ArielError::is_network));
        let body = result?;
        self.apply_device(&base, &body["device"])
    }

    /// Stores what the server says about this device.
    fn apply_device(&self, base: &str, device: &Value) -> Result<()> {
        let invalid = || ArielError::http(200, "INVALID_RESPONSE");
        let status: DeviceStatus = serde_json::from_value(device["status"].clone()).map_err(|_| invalid())?;
        let text = |field: &str| device[field].as_str().map(str::to_owned).ok_or_else(invalid);
        let (device_id, name) = (text("id")?, text("name")?);
        let synced = device["directReceiveEnabled"].as_bool();
        let changed = self.change(|inner| {
            if inner.saved.server_url != base {
                return false;
            }
            let before = inner.saved.registration().map(|r| (r.device_id.clone(), r.status));
            inner.saved.device_name = Some(name.clone());
            let registration = Registration {
                device_id: device_id.clone(),
                name,
                fingerprint: self.key.fingerprint(),
                status,
                synced_auto_receive: synced,
            };
            inner.saved.registrations.insert(base.to_owned(), registration);
            before != Some((device_id, status))
        });
        if changed {
            self.reconnect();
        }
        Ok(())
    }

    pub async fn refresh(&self) -> Result<()> {
        let device =
            self.call(|s| async move { s.json(Method::GET, "/api/v1/devices/me", None).await }).await?;
        let base = self.lock().saved.server_url.clone();
        self.apply_device(&base, &device["device"])
    }

    pub async fn save_server(&self, input: &str) -> Result<()> {
        self.use_server(&self.parse_server(input)?);
        if self.session().is_ok() {
            self.refresh().await
        } else {
            Ok(())
        }
    }

    pub async fn rename(&self, name: &str) -> Result<()> {
        let name = valid_name(name)?;
        let device = self.patch_me(json!({ "name": name })).await?;
        let base = self.lock().saved.server_url.clone();
        self.apply_device(&base, &device["device"])
    }

    async fn patch_me(&self, body: Value) -> Result<Value> {
        self.call(|s| {
            let body = body.clone();
            async move { s.json(Method::PATCH, "/api/v1/devices/me", Some(body)).await }
        })
        .await
    }

    // ---- what the shared screens use ----

    /// Forwards one of the requests the web screens make. Anything else is refused, so a page can
    /// never sign an arbitrary request with the device key.
    pub async fn request(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value> {
        let route = path.split('?').next().unwrap_or_default();
        let method = match (method, route) {
            (
                "GET",
                "/api/v1/storage"
                | "/api/v1/storages"
                | "/api/v1/bundles"
                | "/api/v1/tags"
                | "/api/v1/direct-transfers/inbox"
                | "/api/v1/direct-transfers/targets"
                | "/api/v1/direct-transfers/storage"
                | "/api/v1/shares"
                | "/api/v1/share-address"
                | "/api/v1/sns/sessions",
            ) => Method::GET,
            ("GET", route)
                if matches!(
                    segments(route).as_slice(),
                    ["files", _, "video", "manifest"]
                        | ["direct-transfers", _, "files", _, "video", "manifest"]
                        | ["storages", _, "evictions"]
                ) =>
            {
                Method::GET
            }
            ("PATCH", "/api/v1/share-address") => Method::PATCH,
            ("PATCH", route)
                if matches!(
                    segments(route).as_slice(),
                    ["bundles", _, "bookmark"] | ["storages" | "shares", _]
                ) =>
            {
                Method::PATCH
            }
            (
                "POST",
                "/api/v1/bundles/batch-delete"
                | "/api/v1/storages"
                | "/api/v1/share-address/check"
                | SNS_EXTRACT_PATH,
            ) => Method::POST,
            ("PUT", route)
                if matches!(segments(route).as_slice(), ["sns", "sessions", "x" | "pixiv"]) =>
            {
                Method::PUT
            }
            ("POST", route)
                if matches!(
                    segments(route).as_slice(),
                    ["storages", _, "seen"] | ["bundles", _, "shares"]
                ) =>
            {
                Method::POST
            }
            ("DELETE", route)
                if matches!(
                    segments(route).as_slice(),
                    ["bundles" | "storages" | "shares", _]
                        | ["sns", "jobs", _]
                        | ["sns", "sessions", "x" | "pixiv"]
                ) =>
            {
                Method::DELETE
            }
            _ => return Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다")),
        };
        let body = body.filter(|_| matches!(method, Method::PATCH | Method::POST | Method::PUT));
        self.call(|s| {
            let (method, body) = (method.clone(), body.clone());
            async move { s.json(method, path, body).await }
        })
        .await
    }

    pub async fn image(&self, path: &str) -> Result<ImageData> {
        let allowed = match segments(path).as_slice() {
            ["files", _, kind] | ["direct-transfers", _, "files", _, kind] => {
                matches!(*kind, "thumb" | "preview" | "download")
            }
            _ => false,
        };
        if !allowed {
            return Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다"));
        }
        let (media_type, bytes) = self.call(|s| async move { s.bytes(path).await }).await?;
        Ok(ImageData { media_type, bytes: bytes.into() })
    }

    /// Like [`Self::image`], for pictures and players: answers a `Range` and hands out large videos in
    /// pieces. Videos come from the cache where it has them.
    pub async fn media(&self, path: &str, range: Option<&str>) -> Result<MediaResponse> {
        match self.media_source(path)? {
            Some((remote, server)) => self.media_cache.media(&remote, &server, path, range).await,
            None => self.fetch_media(path, range).await,
        }
    }

    /// What a `HEAD` request for [`Self::media`] asks for.
    pub async fn media_info(&self, path: &str) -> Result<MediaInfo> {
        match self.media_source(path)? {
            Some((remote, server)) => self.media_cache.info(&remote, &server, path).await,
            None => Ok(MediaInfo::of(&self.fetch_media(path, None).await?)),
        }
    }

    /// Where the cache gets a file from, and on which server that is. None when this computer may not see
    /// files at the moment, which is for the server to say.
    fn media_source(&self, path: &str) -> Result<Option<(Remote, String)>> {
        if !is_media_path(path) {
            return Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다"));
        }
        if self.status() != Some(DeviceStatus::Approved) {
            return Ok(None);
        }
        Ok(self.this.upgrade().map(|engine| (Remote(engine), self.lock().saved.server_url.clone())))
    }

    async fn fetch_media(&self, path: &str, range: Option<&str>) -> Result<MediaResponse> {
        self.call(|s| async move { s.media(path, range).await }).await
    }

    /// A part of what the document viewer shows of a stored file.
    pub async fn document(&self, path: &str, range: Option<&str>) -> Result<MediaResponse> {
        if !is_document_path(path) {
            return Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다"));
        }
        self.call(|s| async move { s.document(path, range).await }).await
    }

    /// Opens a stored document with its password and saves the PDF, which is for the caller to delete.
    pub async fn unlock_document(&self, job: &str, path: &str, password: &str, target: &Path) -> Result<()> {
        if !is_document_path(path) {
            return Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다"));
        }
        self.cancelable(job, self.call(|s| async move { s.unlock_document(path, password, target).await })).await
    }

    /// Makes a PDF of a file that was not sent yet and saves it, which is for the caller to delete.
    pub async fn convert_document(
        &self,
        job: &str,
        file: &UploadFile,
        password: Option<&str>,
        target: &Path,
    ) -> Result<()> {
        self.cancelable(job, self.call(|s| async move { s.convert_document(file, password, target).await })).await
    }

    fn progress(self: &Arc<Self>, job: &str) -> OnProgress {
        let (engine, job) = (self.clone(), job.to_owned());
        Arc::new(move |moved, total| engine.host.job_progress(&job, moved, total))
    }

    /// Runs a job the user can cancel by its id.
    async fn cancelable<T>(&self, job: &str, work: impl Future<Output = Result<T>>) -> Result<T> {
        let token = CancellationToken::new();
        self.lock().jobs.insert(job.to_owned(), token.clone());
        let result = tokio::select! {
            biased;
            () = token.cancelled() => Err(ArielError::canceled()),
            result = work => result,
        };
        self.lock().jobs.remove(job);
        result
    }

    pub fn cancel(&self, job: &str) {
        if let Some(token) = self.lock().jobs.get(job) {
            token.cancel();
        }
    }

    /// Has the server fetch the media of a post, which waits there until it is uploaded, sent or
    /// deleted. Canceling the job also ends the work of the server.
    pub async fn extract_sns(&self, job: &str, url: &str) -> Result<Value> {
        self.cancelable(job, self.request("POST", SNS_EXTRACT_PATH, Some(json!({ "url": url })))).await
    }

    /// Sends all the media of a post to a device and returns how many files that were.
    pub async fn send_sns_link(self: &Arc<Self>, job: &str, target: &str, url: &str) -> Result<usize> {
        let extracted = self.extract_sns(job, url).await?;
        let invalid = || ArielError::http(200, "INVALID_RESPONSE");
        let job_id = extracted["jobId"].as_str().ok_or_else(invalid)?;
        let files = extracted["files"].as_array().ok_or_else(invalid)?;
        let ids: Vec<&Value> = files.iter().map(|file| &file["id"]).collect();
        let sources = json!([{ "jobId": job_id, "fileIds": ids }]).to_string();
        let sent = self.send_direct(job, target, None, Vec::new(), Some(sources), None).await;
        // The server keeps the media for another try, which nobody makes here.
        let _ = self.request("DELETE", &format!("/api/v1/sns/jobs/{job_id}"), None).await;
        sent.map(|_| ids.len())
    }

    /// Extracts all media of a post and saves them directly into the direct-transfer save folder.
    pub async fn save_sns_link(self: &Arc<Self>, job: &str, url: &str) -> Result<SavedSnsMedia> {
        let chosen = self.lock().saved.save_folder.clone();
        let folder = receive::ready_folder(chosen, self.default_folder()).await?;
        let extracted = self.extract_sns(job, url).await?;
        let session = self.session()?;
        let invalid = || ArielError::http(200, "INVALID_RESPONSE");
        let job_id = extracted["jobId"].as_str().ok_or_else(invalid)?.to_owned();
        let result = self.save_extracted_sns_files(&session, &job_id, &extracted, &folder).await;
        let _ = session.json(Method::DELETE, &format!("/api/v1/sns/jobs/{job_id}"), None).await;
        result.map(|count| SavedSnsMedia { folder, count })
    }

    async fn save_extracted_sns_files(
        &self,
        session: &Session,
        job_id: &str,
        extracted: &Value,
        folder: &Path,
    ) -> Result<usize> {
        let invalid = || ArielError::http(200, "INVALID_RESPONSE");
        let files = extracted["files"].as_array().ok_or_else(invalid)?;
        if files.is_empty() {
            return Err(ArielError::http(422, "SNS_NO_MEDIA"));
        }
        let mut ordered: Vec<(i64, usize, &str, &str, &str)> = Vec::with_capacity(files.len());
        for (index, file) in files.iter().enumerate() {
            let id = file["id"].as_str().ok_or_else(invalid)?;
            let name = file["originalName"].as_str().ok_or_else(invalid)?;
            let sha256 = file["sha256"].as_str().ok_or_else(invalid)?;
            let sort_order = file["sortOrder"].as_i64().unwrap_or(index as i64);
            ordered.push((sort_order, index, id, name, sha256));
        }
        ordered.sort_by_key(|(sort_order, index, ..)| (*sort_order, *index));

        let mut downloaded: Vec<(PathBuf, String)> = Vec::with_capacity(ordered.len());
        for (_, _, file_id, original_name, expected_sha256) in ordered {
            let partial = folder.join(format!(".arieldrop-sns-{}.part", uuid::Uuid::new_v4()));
            let path = format!("/api/v1/sns/jobs/{job_id}/files/{file_id}/download");
            let fetched = session.download(&path, &partial, Arc::new(|_, _| {})).await;
            let (sha256, _) = match fetched {
                Ok(pair) => pair,
                Err(error) => {
                    let _ = tokio::fs::remove_file(&partial).await;
                    for (prev, _) in &downloaded {
                        let _ = tokio::fs::remove_file(prev).await;
                    }
                    return Err(error);
                }
            };
            if !sha256.eq_ignore_ascii_case(expected_sha256) {
                let _ = tokio::fs::remove_file(&partial).await;
                for (prev, _) in &downloaded {
                    let _ = tokio::fs::remove_file(prev).await;
                }
                return Err(ArielError::local(
                    "HASH_MISMATCH",
                    format!("파일 무결성 검증(SHA-256)에 실패했습니다: {original_name}"),
                ));
            }
            downloaded.push((partial, original_name.to_owned()));
        }

        let count = downloaded.len();
        for (index, (partial, original_name)) in downloaded.iter().enumerate() {
            if let Err(error) = names::place(partial, folder, original_name, |_| Ok(())) {
                for (remaining, _) in &downloaded[index..] {
                    let _ = tokio::fs::remove_file(remaining).await;
                }
                return Err(error);
            }
        }
        Ok(count)
    }

    /// Without a storage the server takes its first one. `sns_sources` names extracted media to take
    /// along and `item_order` the order of all files, both as the JSON that the server reads.
    #[allow(clippy::too_many_arguments)]
    pub async fn upload_bundle(
        self: &Arc<Self>,
        job: &str,
        storage: Option<&str>,
        title: &str,
        memo: &str,
        tags: &[String],
        files: Vec<UploadFile>,
        sns_sources: Option<String>,
        item_order: Option<String>,
    ) -> Result<Value> {
        let fields = [("title", title.trim()), ("memo", memo.trim())];
        let mut fields: Vec<_> =
            fields.into_iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k, v.to_owned())).collect();
        if !tags.is_empty() {
            fields.push(("tags", json!(tags).to_string()));
        }
        fields.extend(sns_fields(sns_sources, item_order));
        let path = in_storage("/api/v1/bundles", storage)?;
        self.upload(job, Method::POST, &path, fields, files).await
    }

    /// Changes a shared bundle. Every field goes out even when it is empty, because leaving one out
    /// would not clear it. The bundle moves to the given storage, or stays where it is without one.
    #[allow(clippy::too_many_arguments)]
    pub async fn update_bundle(
        self: &Arc<Self>,
        job: &str,
        bundle_id: &str,
        storage: Option<&str>,
        title: &str,
        memo: &str,
        tags: &[String],
        keep_file_ids: &[String],
        files: Vec<UploadFile>,
    ) -> Result<Value> {
        let path = format!("/api/v1/bundles/{bundle_id}");
        if !matches!(segments(&path).as_slice(), ["bundles", _]) {
            return Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다"));
        }
        let fields = vec![
            ("title", title.trim().to_owned()),
            ("memo", memo.trim().to_owned()),
            ("tags", json!(tags).to_string()),
            ("keepFileIds", json!(keep_file_ids).to_string()),
        ];
        let path = in_storage(&path, storage)?;
        self.upload(job, Method::PATCH, &path, fields, files).await
    }

    /// Takes extracted media along like [`Self::upload_bundle`].
    pub async fn send_direct(
        self: &Arc<Self>,
        job: &str,
        target: &str,
        source: Option<(&str, &[String])>,
        files: Vec<UploadFile>,
        sns_sources: Option<String>,
        item_order: Option<String>,
    ) -> Result<Value> {
        let mut fields = vec![("targetDeviceId", target.to_owned())];
        if let Some((bundle_id, file_ids)) = source {
            if !file_ids.is_empty() {
                fields.push(("sourceBundleId", bundle_id.to_owned()));
                fields.push(("sourceFileIds", json!(file_ids).to_string()));
            }
        }
        fields.extend(sns_fields(sns_sources, item_order));
        self.upload(job, Method::POST, "/api/v1/direct-transfers", fields, files).await
    }

    async fn upload(
        self: &Arc<Self>,
        job: &str,
        method: Method,
        path: &str,
        fields: Vec<(&'static str, String)>,
        files: Vec<UploadFile>,
    ) -> Result<Value> {
        // Once content went out, the server may have kept it although its answer got lost. Sending it
        // again would share the same files twice.
        // Without files there is no telling whether the request went out. The media was extracted on this
        // port a moment ago, so there is no need to look for another one.
        let only_extracted = files.is_empty() && fields.iter().any(|(name, _)| *name == SNS_SOURCES);
        let sent = Arc::new(AtomicBool::new(only_extracted));
        let progress: OnProgress = {
            let (report, sent) = (self.progress(job), sent.clone());
            Arc::new(move |moved, total| {
                sent.store(true, Ordering::Relaxed);
                report(moved, total);
            })
        };
        let work = self.call_while(
            || !sent.load(Ordering::Relaxed),
            |s| {
                let (method, fields, files, progress) = (method.clone(), &fields, &files, progress.clone());
                async move { s.upload_with_method(method, path, fields, files, progress).await }
            },
        );
        self.cancelable(job, work).await
    }

    // ---- downloads ----

    /// The folder to offer for a download: the last one, or the ArielDrop folder in Downloads.
    pub fn download_folder(&self) -> PathBuf {
        let last = self.lock().saved.download_folder.clone();
        last.filter(|folder| folder.is_dir()).unwrap_or_else(|| {
            let default = self.default_folder();
            // Without it the dialog still opens, just somewhere else.
            let _ = std::fs::create_dir_all(&default);
            default
        })
    }

    /// Downloads into the place the user chose, in the background and whatever screen is open.
    /// The state tells how it goes.
    pub fn start_download(
        self: &Arc<Self>,
        bundle_id: &str,
        items: Vec<DownloadItem>,
        target: DownloadTarget,
    ) -> Result<String> {
        let is_zip =
            |item: &DownloadItem| matches!(segments(&item.path).as_slice(), ["bundles", _, "archive"]);
        let is_file =
            |item: &DownloadItem| matches!(segments(&item.path).as_slice(), ["files", _, "download"]);
        let refused = || ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다");
        let first = items.first().ok_or_else(refused)?;
        let (kind, folder, name) = match &target {
            DownloadTarget::File { path, .. } if items.len() == 1 => {
                let name = path.file_name().ok_or_else(refused)?.to_string_lossy().into_owned();
                let kind = if is_zip(first) { DownloadKind::Zip } else { DownloadKind::File };
                (kind, path.parent().ok_or_else(refused)?.to_owned(), name)
            }
            DownloadTarget::File { .. } => return Err(refused()),
            DownloadTarget::Folder(folder) => (DownloadKind::All, folder.clone(), first.name.clone()),
        };
        if !items.iter().all(|item| is_file(item) || is_zip(item)) {
            return Err(refused());
        }
        let download = Download {
            id: uuid::Uuid::new_v4().to_string(),
            bundle_id: bundle_id.to_owned(),
            kind,
            source: first.path.clone(),
            name,
            file_count: items.len(),
            running: true,
            moved: 0,
            total: items.iter().map(|item| item.size).sum::<Option<u64>>().unwrap_or(0),
            saved_count: 0,
            failed_count: 0,
            error: None,
            token: CancellationToken::new(),
        };
        let (id, token) = (download.id.clone(), download.token.clone());
        self.change(|inner| {
            inner.saved.download_folder = Some(folder.clone());
            inner.downloads.retain(|other| other.running || other.bundle_id != bundle_id);
            inner.downloads.push(download);
        });
        let (engine, started) = (self.clone(), id.clone());
        tokio::spawn(async move { engine.run_download(&started, items, &folder, target, token).await });
        Ok(id)
    }

    async fn run_download(
        self: &Arc<Self>,
        id: &str,
        items: Vec<DownloadItem>,
        folder: &Path,
        target: DownloadTarget,
        token: CancellationToken,
    ) {
        let mut before = 0;
        for item in &items {
            let partial = folder.join(format!(".arieldrop-{}.part", uuid::Uuid::new_v4()));
            self.change(|inner| inner.saved.partial_downloads.insert(partial.clone()));
            let report: OnProgress = {
                let (engine, id) = (self.clone(), id.to_owned());
                Arc::new(move |moved, _| engine.show_download(&id, |shown| shown.moved = before + moved))
            };
            let work = async {
                let (_, size) = self
                    .call(|s| {
                        let (partial, report) = (&partial, report.clone());
                        async move { s.download(&item.path, partial, report).await }
                    })
                    .await?;
                let path = match &target {
                    DownloadTarget::File { path, replaced } => names::place_at(&partial, path, *replaced)?,
                    DownloadTarget::Folder(_) => {
                        names::place_new(&partial, folder, &names::sanitize(&item.name))?
                    }
                };
                Ok::<_, ArielError>((path, size))
            };
            let result = tokio::select! {
                biased;
                () = token.cancelled() => None,
                result = work => Some(result),
            };
            if matches!(result, Some(Ok(_))) || is_cleared(&partial) {
                self.change(|inner| inner.saved.partial_downloads.remove(&partial));
            }
            let Some(result) = result else { break };
            before += item.size.unwrap_or_else(|| result.as_ref().map_or(0, |(_, size)| *size));
            self.show_download(id, |shown| shown.moved = before);
            match result {
                Ok((path, _)) => self.show_download(id, |shown| {
                    shown.saved_count += 1;
                    if matches!(shown.kind, DownloadKind::File | DownloadKind::Zip) {
                        // It got a number when the name was taken meanwhile.
                        shown.name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                    }
                }),
                // The other files may still arrive.
                Err(error) => self.show_download(id, |shown| {
                    shown.failed_count += 1;
                    shown.error = Some(error.message);
                }),
            }
        }
        self.show(|inner| {
            // A canceled download without any file leaves nothing to tell.
            inner.downloads.retain(|shown| shown.id != id || shown.saved_count + shown.failed_count > 0);
            if let Some(shown) = inner.downloads.iter_mut().find(|shown| shown.id == id) {
                shown.running = false;
            }
        });
    }

    fn show_download(&self, id: &str, edit: impl FnOnce(&mut Download)) {
        self.show(|inner| {
            if let Some(shown) = inner.downloads.iter_mut().find(|shown| shown.id == id) {
                edit(shown);
            }
        });
    }

    /// Files that a download of several already saved stay.
    pub fn cancel_download(&self, id: &str) {
        if let Some(download) = self.lock().downloads.iter().find(|download| download.id == id) {
            download.token.cancel();
        }
    }

    // ---- receiving ----

    pub async fn set_auto_receive(self: &Arc<Self>, enabled: bool) -> Result<()> {
        self.change(|inner| {
            inner.saved.auto_receive = enabled;
            inner.receive_retry_after.clear();
            inner.settings_error = None;
            if let Some(registration) = inner.saved.registration_mut() {
                registration.synced_auto_receive = None;
            }
        });
        if self.status() != Some(DeviceStatus::Approved) {
            return Ok(());
        }
        self.show(|inner| inner.syncing_auto_receive = true);
        let result = self.sync_auto_receive().await;
        self.show(|inner| {
            inner.syncing_auto_receive = false;
            inner.settings_error = result.as_ref().err().map(|error| error.message.clone());
        });
        self.wake.notify_one();
        self.check_pending();
        result
    }

    /// Tells the server the current setting unless it already confirmed it.
    async fn sync_auto_receive(&self) -> Result<()> {
        let (enabled, synced) = {
            let inner = self.lock();
            (inner.saved.auto_receive, inner.saved.registration().and_then(|r| r.synced_auto_receive))
        };
        if synced == Some(enabled) {
            return Ok(());
        }
        self.patch_me(json!({ "directReceiveEnabled": enabled })).await?;
        self.change(|inner| {
            if inner.saved.auto_receive == enabled {
                if let Some(registration) = inner.saved.registration_mut() {
                    registration.synced_auto_receive = Some(enabled);
                }
            }
        });
        Ok(())
    }

    pub fn save_folder_path(&self) -> PathBuf {
        self.lock().saved.save_folder.clone().unwrap_or_else(|| self.default_folder())
    }

    pub fn set_save_folder(&self, folder: PathBuf) {
        self.change(|inner| {
            inner.saved.save_folder = (folder != self.default_folder()).then_some(folder);
            // What failed in the old folder is worth a try in the new one right away.
            inner.receive_retry_after.clear();
            inner.settings_error = None;
        });
    }

    /// Looks at the waiting transfers in the background, again and again until the server answers.
    pub fn check_pending(self: &Arc<Self>) {
        let engine = self.clone();
        tokio::spawn(async move {
            for delay in RECONNECT_DELAYS {
                if engine.sync_pending().await.is_ok() || engine.status() != Some(DeviceStatus::Approved) {
                    return;
                }
                tokio::time::sleep(Duration::from_secs(delay)).await;
            }
        });
    }

    async fn refresh_pending_only(&self) -> Result<(bool, Vec<Transfer>)> {
        let guard = self.list_lock.lock().await;
        let mut pending = self.call(|s| async move { receive::pending(&s).await }).await?;
        let (auto, fresh) = {
            let mut inner = self.lock();
            pending.retain(|t| !inner.finished.contains(&t.id));
            let waiting: BTreeSet<String> = pending.iter().map(|t| t.id.clone()).collect();
            inner.announced.retain(|id| waiting.contains(id));
            inner.receive_attempts.retain(|id, _| waiting.contains(id));
            inner.receive_retry_after.retain(|id, _| waiting.contains(id));
            let auto = inner.saved.auto_receive;
            let fresh: Vec<Transfer> = if auto {
                Vec::new()
            } else {
                pending.iter().filter(|t| inner.announced.insert(t.id.clone())).cloned().collect()
            };
            (auto, fresh)
        };
        self.change(|inner| {
            // The server forgets a transfer once it is confirmed, so its receipts have served.
            inner.saved.receipts.retain(|id, _| pending.iter().any(|t| &t.id == id));
            inner.pending = pending;
            inner.pending_known = true;
        });
        drop(guard);
        Ok((auto, fresh))
    }

    async fn sync_pending(self: &Arc<Self>) -> Result<()> {
        let (auto, fresh) = self.refresh_pending_only().await?;
        for transfer in &fresh {
            self.host.incoming(transfer);
        }
        if auto {
            self.receive_all().await;
        }
        Ok(())
    }

    async fn receive_all(self: &Arc<Self>) {
        let mut tried = BTreeSet::new();
        loop {
            let next = {
                let inner = self.lock();
                let due = |t: &&Transfer| !tried.contains(&t.id) && is_due(&inner, &t.id);
                inner.pending.iter().find(|t| inner.saved.auto_receive && due(t)).cloned()
            };
            let Some(transfer) = next else { return };
            tried.insert(transfer.id.clone());
            let guard = self.receive_lock.lock().await;
            // Another run may have failed at it while this one waited for its turn.
            let due = is_due(&self.lock(), &transfer.id);
            if !due {
                continue;
            }
            let result = self.receive(&transfer).await;
            if let Err(error) = &result {
                if !error.is_final_for_transfer() {
                    self.retry_later(&transfer, error);
                }
            }
            drop(guard);
            if let Ok(Some(folder)) = result {
                self.host.received(&transfer, &folder);
            }
        }
    }

    /// Plans the next automatic attempt, or tells the user after the last one. Whatever else looks
    /// for waiting transfers meanwhile, such as a new connection, leaves this one alone.
    fn retry_later(self: &Arc<Self>, transfer: &Transfer, error: &ArielError) {
        let planned = RECEIVE_RETRY_DELAYS.len();
        let (attempt, delay) = {
            let mut inner = self.lock();
            let attempts = inner.receive_attempts.entry(transfer.id.clone()).or_default();
            *attempts += 1;
            let attempt = *attempts;
            // The longest wait also follows the last attempt. A failed download makes the app look
            // offline, and coming back from that would start it over again and again.
            let delay = Duration::from_secs(RECEIVE_RETRY_DELAYS[attempt.min(planned) - 1]);
            inner.receive_retry_after.insert(transfer.id.clone(), Instant::now() + delay);
            (attempt, delay)
        };
        if attempt <= planned {
            let engine = self.clone();
            tokio::spawn(async move {
                tokio::time::sleep(delay).await;
                engine.check_pending();
            });
        } else if attempt == planned + 1 {
            self.show(|inner| inner.settings_error = Some(error.message.clone()));
            self.host.receive_failed(&error.message);
        }
    }

    /// Saves one transfer. None when another run already finished it. The caller holds
    /// `receive_lock`.
    async fn receive(&self, transfer: &Transfer) -> Result<Option<PathBuf>> {
        if !self.lock().pending.iter().any(|t| t.id == transfer.id) {
            return Ok(None);
        }
        self.show(|inner| {
            inner.receiving =
                Some(Receiving { transfer_id: transfer.id.clone(), moved: 0, total: transfer.total_size });
        });
        let result = self.receive_locked(transfer).await;
        self.show(|inner| {
            inner.receiving = None;
            if result.is_ok() {
                inner.settings_error = None;
            }
            if result.as_ref().map_or_else(ArielError::is_final_for_transfer, |_| true) {
                finish(inner, &transfer.id);
            }
        });
        result.map(Some)
    }

    async fn receive_locked(&self, transfer: &Transfer) -> Result<PathBuf> {
        let chosen = self.lock().saved.save_folder.clone();
        let folder = receive::ready_folder(chosen, self.default_folder()).await?;
        self.call(|s| {
            let folder = &folder;
            async move { receive::receive(&s, transfer, folder, self, self.receive_progress()).await }
        })
        .await?;
        Ok(folder)
    }

    fn receive_progress(&self) -> OnProgress {
        let engine = self.this.clone();
        Arc::new(move |moved, _| {
            if let Some(engine) = engine.upgrade() {
                engine.show(|inner| {
                    if let Some(receiving) = &mut inner.receiving {
                        receiving.moved = moved;
                    }
                });
            }
        })
    }

    pub async fn accept(&self, id: &str) -> Result<u32> {
        let transfer = self.waiting_or_synced(id).await?;
        let _guard = self.receive_lock.lock().await;
        self.receive(&transfer).await?;
        Ok(transfer.file_count)
    }

    pub async fn reject(&self, id: &str) -> Result<()> {
        let transfer = self.waiting_or_synced(id).await?;
        let result = self.call(|s| async move { receive::reject(&s, id).await }).await;
        if result.as_ref().map_or_else(ArielError::is_final_for_transfer, |()| true) {
            self.show(|inner| finish(inner, &transfer.id));
        }
        result
    }

    /// Like [`Self::waiting`], but asks the server once for a transfer the inbox may have listed
    /// before the event stream told of it without triggering auto-receive. The caller must not
    /// hold `receive_lock`.
    async fn waiting_or_synced(&self, id: &str) -> Result<Transfer> {
        if let Ok(transfer) = self.waiting(id) {
            return Ok(transfer);
        }
        let _ = self.refresh_pending_only().await;
        self.waiting(id)
    }

    fn waiting(&self, id: &str) -> Result<Transfer> {
        let found = self.lock().pending.iter().find(|t| t.id == id).cloned();
        found.ok_or_else(|| {
            ArielError::local("DIRECT_TRANSFER_NOT_FOUND", "이미 처리되었거나 만료된 전송입니다.")
        })
    }

    // ---- updates ----

    pub async fn check_update(&self) -> Result<()> {
        let Ok(_guard) = self.update_lock.try_lock() else { return Ok(()) };
        if self.lock().update.phase == UpdatePhase::Ready {
            return Ok(());
        }
        self.show(|inner| {
            inner.update.phase = UpdatePhase::Checking;
            inner.update.error = None;
        });
        let path = format!("/api/v1/app/update/desktop/{}", self.config.update_target);
        let result = self
            .call(|s| {
                let path = &path;
                async move { s.json(Method::GET, path, None).await }
            })
            .await;
        self.show(|inner| {
            inner.update.phase = UpdatePhase::Idle;
            if let Ok(body) = &result {
                let release: Option<DesktopRelease> = serde_json::from_value(body["release"].clone()).ok();
                inner.update.release = release.filter(|r| is_newer(&r.version, &self.config.app_version));
            }
        });
        result.map(drop)
    }

    /// Downloads the offered build and leaves it ready to install.
    pub async fn download_update(self: &Arc<Self>) -> Result<()> {
        let _guard = self.update_lock.lock().await;
        let Some(release) = self.lock().update.release.clone() else { return Ok(()) };
        self.show(|inner| {
            inner.update = UpdateState {
                phase: UpdatePhase::Downloading,
                total: release.size,
                release: Some(release.clone()),
                ..UpdateState::NONE
            };
        });
        let result = self.cancelable("update", self.fetch_update(&release)).await;
        let canceled = result.as_ref().is_err_and(|error| *error == ArielError::canceled());
        self.show(|inner| {
            inner.update.phase = if result.is_ok() { UpdatePhase::Ready } else { UpdatePhase::Idle };
            inner.update.error =
                (result.is_err() && !canceled).then(|| "업데이트 파일을 내려받지 못했습니다".to_owned());
        });
        if canceled {
            Ok(())
        } else {
            result
        }
    }

    async fn fetch_update(self: &Arc<Self>, release: &DesktopRelease) -> Result<()> {
        let target = self.update_file();
        tokio::fs::create_dir_all(target.parent().expect("a folder")).await.map_err(disk_error)?;
        let path = format!("/api/v1/app/update/desktop/{}/file", self.config.update_target);
        let (sha256, _) = self
            .call(|s| {
                let (path, target, engine) = (&path, &target, self.clone());
                let report: OnProgress =
                    Arc::new(move |moved, _| engine.show(|inner| inner.update.moved = moved));
                async move { s.download(path, target, report).await }
            })
            .await?;
        if sha256 != release.sha256 {
            return Err(ArielError::local("HASH_MISMATCH", "업데이트 파일을 내려받지 못했습니다"));
        }
        Ok(())
    }

    fn update_file(&self) -> PathBuf {
        self.config.data_dir.join("updates").join("update.bin")
    }

    /// Hands the downloaded build to `install`, not before a running receive is done: installing
    /// ends the app.
    pub async fn install_update(
        &self,
        install: impl FnOnce(&DesktopRelease, Vec<u8>) -> std::result::Result<(), String>,
    ) -> Result<()> {
        let failed = || ArielError::local("UPDATE_FAILED", "업데이트 처리 중 오류가 발생했습니다");
        let release = {
            let inner = self.lock();
            let ready = inner.update.phase == UpdatePhase::Ready;
            inner.update.release.clone().filter(|_| ready).ok_or_else(failed)?
        };
        let _guard = self.receive_lock.lock().await;
        let result = match tokio::fs::read(self.update_file()).await {
            Ok(bytes) => install(&release, bytes),
            Err(error) => Err(error.to_string()),
        };
        result.map_err(|reason| {
            eprintln!("could not install the update: {reason}");
            self.show(|inner| {
                inner.update.phase = UpdatePhase::Idle;
                inner.update.error = Some(failed().message);
            });
            failed()
        })
    }

    // ---- background ----

    /// Reconnects at once and looks for waiting transfers, for example when the window opens again.
    pub fn nudge(self: &Arc<Self>) {
        self.wake.notify_one();
        self.offline_wake.notify_one();
        if self.status() == Some(DeviceStatus::Approved) {
            self.check_pending();
        }
    }

    /// Keeps this computer reachable for as long as the app runs.
    pub async fn run(self: Arc<Self>) {
        self.remove_partial_files();
        tokio::join!(self.run_events(), self.run_recovery());
    }

    /// Asks the server again while the app looks offline, for which one lost request is enough. The
    /// event stream does not notice: it may be fine, or still hang on a network that is gone.
    async fn run_recovery(self: &Arc<Self>) {
        let mut failures = 0usize;
        loop {
            if self.is_online() || self.status() != Some(DeviceStatus::Approved) {
                failures = 0;
                self.offline_wake.notified().await;
                continue;
            }
            let delay = RECOVERY_DELAYS[failures.min(RECOVERY_DELAYS.len() - 1)];
            self.sleep_or_offline_wake(Duration::from_secs(delay)).await;
            if self.status() != Some(DeviceStatus::Approved) {
                continue;
            }
            // Another request (such as the event stream reopening) may have reached the server meanwhile.
            if self.is_online() {
                failures = 0;
                continue;
            }
            let _ = self.refresh().await;
            if self.is_online() {
                failures = 0;
                self.reconnect();
                self.check_pending();
            } else {
                failures += 1;
            }
        }
    }

    /// Follows the approval, then the event stream.
    async fn run_events(self: &Arc<Self>) {
        let mut failures = 0usize;
        loop {
            match self.status() {
                Some(DeviceStatus::Approved) => {
                    let heard = self.listen().await;
                    if self.status() != Some(DeviceStatus::Approved) {
                        continue;
                    }
                    failures = if heard { 0 } else { failures + 1 };
                    let delay = RECONNECT_DELAYS[failures.min(RECONNECT_DELAYS.len() - 1)];
                    self.sleep_or_wake(Duration::from_secs(delay)).await;
                    // The server closes the stream without a reason when it revokes the device.
                    if heard {
                        let _ = self.refresh().await;
                    }
                }
                Some(DeviceStatus::Pending) => {
                    let _ = self.refresh().await;
                    if self.status() == Some(DeviceStatus::Pending) {
                        self.sleep_or_wake(PENDING_POLL).await;
                    }
                }
                _ => self.wake.notified().await,
            }
        }
    }

    /// Clears downloads that a crash cut off. Files waiting for their final name stay.
    fn remove_partial_files(&self) {
        let cut_off = self.lock().saved.partial_downloads.clone();
        if !cut_off.is_empty() {
            let gone: Vec<_> = cut_off.into_iter().filter(|path| is_cleared(path)).collect();
            self.change(|inner| inner.saved.partial_downloads.retain(|path| !gone.contains(path)));
        }
        let (chosen, kept) = {
            let inner = self.lock();
            let receipts = inner.saved.receipts.values().flat_map(BTreeMap::values);
            (inner.saved.save_folder.clone(), receipts.map(|r| r.partial.clone()).collect::<BTreeSet<_>>())
        };
        for folder in [Some(self.default_folder()), chosen].into_iter().flatten() {
            for path in std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()) {
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                if name.starts_with(".arieldrop-") && name.ends_with(".part") && !kept.contains(&path) {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }

    async fn sleep_or_wake(&self, delay: Duration) {
        tokio::select! {
            () = tokio::time::sleep(delay) => {}
            () = self.wake.notified() => {}
        }
    }

    async fn sleep_or_offline_wake(&self, delay: Duration) {
        tokio::select! {
            () = tokio::time::sleep(delay) => {}
            () = self.offline_wake.notified() => {}
        }
    }

    /// Follows the event stream until it ends. True when it had been open.
    async fn listen(self: &Arc<Self>) -> bool {
        let disconnected = self.disconnect.notified();
        tokio::pin!(disconnected);
        disconnected.as_mut().enable();
        let mut events = tokio::select! {
            () = &mut disconnected => return false,
            opened = self.call(|s| async move { s.events().await }) => match opened {
                Ok(events) => events,
                Err(_) => return false,
            },
        };
        let _ = self.sync_auto_receive().await;
        // Whatever arrived while this computer was off or offline.
        self.check_pending();
        loop {
            tokio::select! {
                () = &mut disconnected => return true,
                event = events.next() => match event {
                    Some(Ok(())) => self.check_pending(),
                    Some(Err(_)) | None => return true,
                },
            }
        }
    }
}

impl Ledger for Engine {
    fn receipts(&self, transfer_id: &str) -> Receipts {
        self.lock().saved.receipts.get(transfer_id).cloned().unwrap_or_default()
    }

    fn record(&self, transfer_id: &str, file_id: &str, receipt: SavedReceipt) -> Result<()> {
        let mut inner = self.lock();
        inner.saved.receipts.entry(transfer_id.to_owned()).or_default().insert(file_id.to_owned(), receipt);
        inner.saved.save(&self.config.data_dir.join("state.json")).map_err(disk_error)
    }

    fn clear(&self, transfer_id: &str) {
        self.change(|inner| inner.saved.receipts.remove(transfer_id));
    }
}

/// Removes an unfinished download. False while its drive is out, so that it has to be tried again.
fn is_cleared(partial: &Path) -> bool {
    match std::fs::remove_file(partial) {
        Ok(()) => true,
        Err(error) => {
            error.kind() == std::io::ErrorKind::NotFound && partial.parent().is_some_and(Path::is_dir)
        }
    }
}

/// Whether an automatic attempt at this transfer may start now.
fn is_due(inner: &Inner, transfer_id: &str) -> bool {
    inner.receive_retry_after.get(transfer_id).is_none_or(|until| *until <= Instant::now())
}

fn finish(inner: &mut Inner, transfer_id: &str) {
    inner.pending.retain(|t| t.id != transfer_id);
    inner.receive_retry_after.remove(transfer_id);
    inner.finished.insert(transfer_id.to_owned());
}

/// Lets the media cache ask the server, so that only real answers move the shown connection state.
#[derive(Clone)]
struct Remote(Arc<Engine>);

impl Source for Remote {
    async fn fetch(&self, path: &str, range: Option<&str>) -> Result<MediaResponse> {
        self.0.fetch_media(path, range).await
    }
}

/// Drops what belongs to the server connection that just ended.
fn forget_session(inner: &mut Inner) {
    inner.pending.clear();
    inner.pending_known = false;
    inner.announced.clear();
    inner.finished.clear();
    inner.receive_attempts.clear();
    inner.receive_retry_after.clear();
    inner.settings_error = None;
    inner.update = UpdateState::NONE;
    for token in inner.jobs.values() {
        token.cancel();
    }
}

/// An id or a fixed word of an API address.
pub(crate) fn is_plain(part: &str) -> bool {
    !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// `seg_0000.ts`, with up to 6 digits.
fn is_segment_name(name: &str) -> bool {
    name.strip_prefix("seg_")
        .and_then(|rest| rest.strip_suffix(".ts"))
        .is_some_and(|number| (4..=6).contains(&number.len()) && number.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether a page may load this through `ariel://` or the local proxy: the pictures, the content and the
/// video streams of a file. Every part is matched as a whole, so nothing can lead elsewhere, and no query
/// is accepted.
pub(crate) fn is_media_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/v1/") else { return false };
    let parts: Vec<&str> = rest.split('/').collect();
    let file = match parts.as_slice() {
        ["files", id, file @ ..] if is_plain(id) => file,
        ["direct-transfers", transfer, "files", id, file @ ..] if is_plain(transfer) && is_plain(id) => file,
        // Extracted media of a post. It has no streams, a player gets the video as the preview.
        ["sns", "jobs", job, "files", id, kind] => {
            return is_plain(job) && is_plain(id) && matches!(*kind, "thumbnail" | "preview" | "download");
        }
        _ => return false,
    };
    match file {
        ["thumb" | "preview" | "download"] | ["video", "stream"] => true,
        ["video", "hls", "1080p" | "720p" | "480p" | "360p", name] => {
            *name == "index.m3u8" || is_segment_name(name)
        }
        _ => false,
    }
}

/// Whether this is what the document viewer shows of a file.
pub(crate) fn is_document_path(path: &str) -> bool {
    matches!(
        segments(path).as_slice(),
        ["files", _, "document"] | ["direct-transfers", _, "files", _, "document"]
    )
}

const SNS_SOURCES: &str = "snsSources";

/// The server reads these before the files, as all fields come first.
fn sns_fields(
    sources: Option<String>,
    order: Option<String>,
) -> impl Iterator<Item = (&'static str, String)> {
    [(SNS_SOURCES, sources), ("itemOrder", order)]
        .into_iter()
        .filter_map(|(name, value)| value.map(|value| (name, value)))
}

/// Names the storage a request is about.
fn in_storage(path: &str, storage: Option<&str>) -> Result<String> {
    match storage {
        None => Ok(path.to_owned()),
        Some(id) if is_plain(id) => Ok(format!("{path}?storageId={id}")),
        Some(_) => Err(ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다")),
    }
}

/// `["files", id, "thumb"]` of `/api/v1/files/{id}/thumb`. Empty for anything unusual.
fn segments(path: &str) -> Vec<&str> {
    let Some(rest) = path.strip_prefix("/api/v1/") else { return Vec::new() };
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.iter().all(|part| is_plain(part)) {
        parts
    } else {
        Vec::new()
    }
}

fn valid_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if (1..=100).contains(&name.encode_utf16().count()) {
        Ok(name)
    } else {
        Err(ArielError::local("INVALID_NAME", "기기 이름은 1자 이상 100자 이하입니다"))
    }
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;
    use crate::MEDIA_CHUNK_BYTES;

    struct Silent;

    impl EngineHost for Silent {
        fn state_changed(&self) {}
        fn job_progress(&self, _: &str, _: u64, _: u64) {}
        fn incoming(&self, _: &Transfer) {}
        fn received(&self, _: &Transfer, _: &Path) {}
        fn receive_failed(&self, _: &str) {}
    }

    /// An engine without a registration: an allowed request gets as far as asking who it is from.
    fn engine(dir: &Path) -> Arc<Engine> {
        let config = EngineConfig {
            data_dir: dir.to_owned(),
            downloads_dir: dir.to_owned(),
            home_dir: dir.to_owned(),
            os_name: "test".into(),
            computer_name: "test".into(),
            app_version: "1.0.0".into(),
            update_target: "test".into(),
            fallback_ports: Vec::new(),
            allow_local_http: true,
        };
        Engine::new(config, Box::new(Silent)).unwrap()
    }

    const OWNERS: [&str; 2] = ["/api/v1/files/f-1_a", "/api/v1/direct-transfers/t-1/files/f-2"];

    #[tokio::test]
    async fn loads_only_pictures_and_videos_of_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path());
        let code = |path: String| {
            let engine = engine.clone();
            async move { engine.media(&path, None).await.unwrap_err().code }
        };
        for owner in OWNERS {
            for allowed in [
                "thumb",
                "preview",
                "download",
                "video/stream",
                "video/hls/1080p/index.m3u8",
                "video/hls/720p/seg_0000.ts",
                "video/hls/480p/seg_12345.ts",
                "video/hls/360p/seg_123456.ts",
            ] {
                assert_eq!(code(format!("{owner}/{allowed}")).await, "UNREGISTERED", "{allowed}");
            }
            for refused in [
                "",
                "video",
                "video/manifest",
                "video/stream/x",
                "video/stream?x=1",
                "video/hls/144p/index.m3u8",
                "video/hls/original/index.m3u8",
                "video/hls/720p/other.m3u8",
                "video/hls/720p/seg_000.ts",
                "video/hls/720p/seg_1234567.ts",
                "video/hls/720p/seg_00a0.ts",
                "video/hls/720p/seg_0000.mp4",
                "video/hls/720p/seg_0000.ts/x",
                "video/hls/720p/..",
                "video/hls/../../download",
                "video/hls/720p\\seg_0000.ts",
                "video/hls/720p/seg_0000.ts\0",
                "../f/download",
            ] {
                assert_eq!(code(format!("{owner}/{refused}")).await, "FORBIDDEN", "{refused}");
            }
        }
        for refused in [
            "/api/v1/files/../download",
            "/api/v1/files/a%2Fb/download",
            "/api/v1/files//download",
            "/api/v1/files/a\\b/download",
            "/api/v1/direct-transfers/../files/f/video/stream",
            "/api/v1/bundles/b/archive",
            "/api/v1/devices/me",
            "/api/v2/files/f/download",
        ] {
            assert_eq!(code(refused.into()).await, "FORBIDDEN", "{refused}");
        }
    }

    #[tokio::test]
    async fn opens_only_documents_as_documents() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path());
        let target = dir.path().join("out.pdf");
        for owner in OWNERS {
            let document = format!("{owner}/document");
            assert_eq!(engine.document(&document, None).await.unwrap_err().code, "UNREGISTERED");
            let unlocked = engine.unlock_document("job", &document, "pw", &target).await;
            assert_eq!(unlocked.unwrap_err().code, "UNREGISTERED");
            assert_eq!(engine.media(&document, None).await.unwrap_err().code, "FORBIDDEN");
            for refused in ["", "download", "document/unlock", "document?x=1", "document/..", "../document"] {
                let path = format!("{owner}/{refused}");
                assert_eq!(engine.document(&path, None).await.unwrap_err().code, "FORBIDDEN", "{path}");
                let unlocked = engine.unlock_document("job", &path, "pw", &target).await;
                assert_eq!(unlocked.unwrap_err().code, "FORBIDDEN", "{path}");
            }
        }
    }

    #[tokio::test]
    async fn takes_documents_in_pieces_and_saves_unlocked_ones() {
        let pdf = |status: &str| format!("{status}\r\nContent-Type: application/pdf");
        let (session, ranges) = serve(vec![
            (format!("{}\r\nContent-Range: bytes 0-3/9", pdf("206 Partial Content")), b"%PDF".to_vec()),
            ("200 OK\r\nContent-Type: text/html".into(), b"<p>".to_vec()),
            (
                "423 Locked\r\nContent-Type: application/json".into(),
                br#"{"error":{"code":"DOCUMENT_PASSWORD_REQUIRED"}}"#.to_vec(),
            ),
        ])
        .await;
        let path = "/api/v1/files/f/document";
        let part = session.document(path, Some("bytes=0-3")).await.unwrap();
        assert_eq!((part.status, part.bytes.as_slice()), (206, b"%PDF".as_slice()));
        assert_eq!(session.document(path, None).await.unwrap_err().code, "UNSUPPORTED_MEDIA");
        let locked = session.document(path, None).await.unwrap_err();
        assert_eq!((locked.status, locked.code.as_str()), (423, "DOCUMENT_PASSWORD_REQUIRED"));
        let whole = Some(format!("bytes=0-{}", MEDIA_CHUNK_BYTES - 1));
        assert_eq!(*ranges.lock().unwrap(), [Some("bytes=0-3".into()), whole.clone(), whole]);
    }

    #[tokio::test]
    async fn lets_pages_ask_for_the_manifest_of_a_video() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path());
        for owner in OWNERS {
            let manifest = format!("{owner}/video/manifest");
            for path in [manifest.clone(), format!("{manifest}?prefer=720p")] {
                let error = engine.request("GET", &path, None).await.unwrap_err();
                assert_eq!(error.code, "UNREGISTERED", "{path}");
                let error = engine.request("POST", &path, None).await.unwrap_err();
                assert_eq!(error.code, "FORBIDDEN", "{path}");
            }
            for refused in ["video/stream", "video/manifest/x", "video/hls/720p/index.m3u8", "download"] {
                let error = engine.request("GET", &format!("{owner}/{refused}"), None).await.unwrap_err();
                assert_eq!(error.code, "FORBIDDEN", "{refused}");
            }
        }
    }

    #[tokio::test]
    async fn lets_pages_use_the_media_of_posts() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path());
        for (method, path) in [
            ("POST", "/api/v1/sns/extract"),
            ("DELETE", "/api/v1/sns/jobs/j-1"),
            ("GET", "/api/v1/sns/sessions"),
            ("PUT", "/api/v1/sns/sessions/x"),
            ("DELETE", "/api/v1/sns/sessions/pixiv"),
        ] {
            let error = engine.request(method, path, None).await.unwrap_err();
            assert_eq!(error.code, "UNREGISTERED", "{method} {path}");
        }
        for (method, path) in [
            ("GET", "/api/v1/sns/extract"),
            ("GET", "/api/v1/sns/jobs/j-1"),
            ("DELETE", "/api/v1/sns/jobs"),
            ("DELETE", "/api/v1/sns/jobs/.."),
            ("DELETE", "/api/v1/sns/jobs/j-1/files/f"),
            ("PUT", "/api/v1/sns/sessions"),
            ("PUT", "/api/v1/sns/sessions/reddit"),
            ("PUT", "/api/v1/sns/jobs/j-1"),
            ("PUT", "/api/v1/storages/s"),
        ] {
            let error = engine.request(method, path, None).await.unwrap_err();
            assert_eq!(error.code, "FORBIDDEN", "{method} {path}");
        }
        let owner = "/api/v1/sns/jobs/j-1/files/f-1";
        for kind in ["thumbnail", "preview", "download"] {
            let error = engine.media(&format!("{owner}/{kind}"), None).await.unwrap_err();
            assert_eq!(error.code, "UNREGISTERED", "{kind}");
        }
        for refused in ["", "thumb", "video/stream", "preview/x", "preview?x=1", "../f/preview"] {
            let error = engine.media(&format!("{owner}/{refused}"), None).await.unwrap_err();
            assert_eq!(error.code, "FORBIDDEN", "{refused}");
        }
        for refused in ["/api/v1/sns/jobs/../files/f/preview", "/api/v1/sns/jobs/j/files/a%2Fb/preview"] {
            assert_eq!(engine.media(refused, None).await.unwrap_err().code, "FORBIDDEN", "{refused}");
        }
    }

    #[tokio::test]
    async fn trouble_with_a_post_is_not_trouble_with_the_server() {
        let answer = |status: &str, code: &str, details: &str| {
            let head = format!("{status}\r\nContent-Type: application/json");
            (head, format!(r#"{{"error":{{"code":"{code}","message":"x"{details}}}}}"#).into_bytes())
        };
        let (session, _) = serve(vec![
            answer("401 Unauthorized", "SNS_AUTH_REQUIRED", r#","details":{"provider":"x"}"#),
            answer("401 Unauthorized", "SNS_AUTH_EXPIRED", r#","details":{"provider":"pixiv"}"#),
            answer("502 Bad Gateway", "SNS_IP_BLOCKED", ""),
            answer("503 Service Unavailable", "SNS_EXTRACTOR_UNAVAILABLE", ""),
        ])
        .await;
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path());
        engine.change(|inner| {
            inner.saved.server_url = session.base.clone();
            let registration = Registration {
                device_id: "d".into(),
                name: "test".into(),
                fingerprint: engine.key.fingerprint(),
                status: DeviceStatus::Approved,
                synced_auto_receive: None,
            };
            inner.saved.registrations.insert(session.base.clone(), registration);
        });
        for (status, code, text) in [
            (401, "SNS_AUTH_REQUIRED", "X 로그인을 연결"),
            (401, "SNS_AUTH_EXPIRED", "Pixiv 로그인 세션이 만료"),
            (502, "SNS_IP_BLOCKED", "요청이 차단"),
            (503, "SNS_EXTRACTOR_UNAVAILABLE", "프로그램이 없어"),
        ] {
            let error = engine.extract_sns("job", "https://x.com/a/status/1").await.unwrap_err();
            assert_eq!((error.status, error.code.as_str()), (status, code));
            assert!(error.message.contains(text), "{}", error.message);
            assert!(!error.may_be_wrong_port());
            assert_eq!((engine.status(), engine.is_online()), (Some(DeviceStatus::Approved), true));
        }
    }

    #[tokio::test]
    async fn lets_pages_manage_shares() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path());
        let code = |method: &'static str, path: &'static str| {
            let engine = engine.clone();
            async move { engine.request(method, path, None).await.unwrap_err().code }
        };
        for (method, path) in [
            ("GET", "/api/v1/shares"),
            ("POST", "/api/v1/bundles/b-1/shares"),
            ("PATCH", "/api/v1/shares/s-1"),
            ("DELETE", "/api/v1/shares/s-1"),
            ("GET", "/api/v1/share-address"),
            ("PATCH", "/api/v1/share-address"),
            ("POST", "/api/v1/share-address/check"),
        ] {
            assert_eq!(code(method, path).await, "UNREGISTERED", "{method} {path}");
        }
        for (method, path) in [
            ("POST", "/api/v1/shares"),
            ("GET", "/api/v1/shares/s-1"),
            ("PATCH", "/api/v1/shares/../devices"),
            ("DELETE", "/api/v1/shares/s-1/x"),
            ("DELETE", "/api/v1/share-address"),
            ("GET", "/api/v1/share-address/check"),
            ("POST", "/api/v1/bundles/b-1/shares/x"),
        ] {
            assert_eq!(code(method, path).await, "FORBIDDEN", "{method} {path}");
        }
    }

    /// A server that answers the next requests with these and records the `Range` of each.
    async fn serve(answers: Vec<(String, Vec<u8>)>) -> (Session, Arc<Mutex<Vec<Option<String>>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let ranges: Arc<Mutex<Vec<Option<String>>>> = Arc::default();
        let seen = ranges.clone();
        tokio::spawn(async move {
            for (head, body) in answers {
                let (mut client, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(client.read_u8().await.unwrap());
                }
                let request = String::from_utf8(request).unwrap();
                let range = request.lines().find_map(|line| line.strip_prefix("range: "));
                seen.lock().unwrap().push(range.map(str::to_owned));
                let head =
                    format!("HTTP/1.1 {head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                // The app may leave a body unread and ask again, so this does not wait for it.
                tokio::spawn(async move {
                    client.write_all(head.as_bytes()).await.unwrap();
                    let _ = client.write_all(&body).await;
                });
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let key = DeviceKey::load_or_create(&dir.path().join("key")).unwrap();
        let session = Session { api: Api::new("test"), base, device_id: "d".into(), key: Arc::new(key) };
        (session, ranges)
    }

    #[tokio::test]
    async fn keeps_range_answers_of_the_server() {
        let video = |status: &str, extra: &str| {
            format!("{status}\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes{extra}")
        };
        let (session, ranges) = serve(vec![
            (
                video("206 Partial Content", "\r\nContent-Range: bytes 0-4/99\r\nCache-Control: no-cache"),
                b"01234".to_vec(),
            ),
            // The whole of a small video, which nobody asked a part of.
            (video("206 Partial Content", "\r\nContent-Range: bytes 0-4/5"), b"01234".to_vec()),
            (video("206 Partial Content", "\r\nContent-Range: bytes 0-4/5"), b"01234".to_vec()),
            (
                "416 Range Not Satisfiable\r\nContent-Type: application/json\r\nContent-Range: bytes */5"
                    .into(),
                b"{}".to_vec(),
            ),
        ])
        .await;
        let path = "/api/v1/files/f/video/stream";

        let part = session.media(path, Some("bytes=0-")).await.unwrap();
        assert_eq!((part.status, part.media_type.as_str()), (206, "video/mp4"));
        assert_eq!(part.content_range.as_deref(), Some("bytes 0-4/99"));
        assert_eq!(part.accept_ranges.as_deref(), Some("bytes"));
        assert_eq!(part.cache_control.as_deref(), Some("no-cache"));
        assert_eq!(part.bytes, b"01234");

        let whole = session.media(path, None).await.unwrap();
        assert_eq!((whole.status, whole.content_range), (200, None));
        assert_eq!(session.media(path, Some("bytes=0-")).await.unwrap().status, 206);

        let beyond = session.media(path, Some("bytes=9-")).await.unwrap();
        assert_eq!((beyond.status, beyond.bytes.len()), (416, 0));
        assert_eq!(beyond.content_range.as_deref(), Some("bytes */5"));

        let chunk = format!("bytes=0-{}", MEDIA_CHUNK_BYTES - 1);
        let ninth = format!("bytes=9-{}", MEDIA_CHUNK_BYTES + 8);
        let sent = [Some(chunk.clone()), Some(chunk.clone()), Some(chunk), Some(ninth)];
        assert_eq!(*ranges.lock().unwrap(), sent);
    }

    #[tokio::test]
    async fn never_takes_a_large_video_as_a_whole() {
        let large = vec![7; MEDIA_CHUNK_BYTES as usize + 1];
        let ok = |media_type: &str| format!("200 OK\r\nContent-Type: {media_type}");
        let (session, ranges) = serve(vec![
            (ok("video/mp4"), large.clone()),
            ("206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-0/9".into(), vec![7]),
            // A server that ignores the range.
            (ok("video/mp4"), large.clone()),
            (ok("image/png"), large.clone()),
            (ok("video/mp2t"), large.clone()),
            (ok("application/zip"), large.clone()),
        ])
        .await;
        let download = "/api/v1/files/f/download";

        let first = session.media(download, None).await.unwrap();
        assert_eq!((first.status, first.bytes.len()), (206, 1));
        let ignored = session.media("/api/v1/files/f/video/stream", None).await.unwrap_err();
        assert_eq!(ignored.code, "MEDIA_TOO_LARGE");
        // Pictures and parts of a stream have to arrive as a whole.
        assert_eq!(session.media(download, None).await.unwrap().bytes.len(), large.len());
        let segment = "/api/v1/files/f/video/hls/720p/seg_0000.ts";
        assert_eq!(session.media(segment, None).await.unwrap().bytes.len(), large.len());
        assert_eq!(session.media(download, None).await.unwrap_err().code, "UNSUPPORTED_MEDIA");

        let chunk = format!("bytes=0-{}", MEDIA_CHUNK_BYTES - 1);
        let sent = [None, Some(chunk.clone()), Some(chunk), None, None, None];
        assert_eq!(*ranges.lock().unwrap(), sent);
    }
}
