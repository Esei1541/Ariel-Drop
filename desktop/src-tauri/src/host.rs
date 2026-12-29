use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicI32, Ordering},
        Mutex,
    },
};

use ariel_core::{ArielError, EngineHost, Result, Transfer};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;
#[cfg(not(feature = "smoke"))]
use tauri_plugin_opener::OpenerExt;

use crate::{shortcut, tray, window};

pub fn notify(app: &AppHandle, id: i32, title: &str, body: &str) {
    #[cfg(feature = "smoke")]
    crate::smoke::record_notification(id, title, body);
    let shown = app.notification().builder().id(id).title(title).body(body).show();
    if let Err(error) = shown {
        eprintln!("could not show a notification: {error}");
    }
}

pub fn notify_saved_folder(app: &AppHandle, folder: PathBuf, title: &str, body: &str) {
    let id = app.state::<Announced>().add_folder(folder);
    notify(app, id, title, body);
}

pub fn open_folder(app: &AppHandle, folder: &Path) -> Result<()> {
    let failed = |error: std::fmt::Arguments<'_>| {
        eprintln!("{error}");
        ArielError::local("SYSTEM_ERROR", "요청을 처리하지 못했습니다")
    };
    std::fs::create_dir_all(folder).map_err(|error| failed(format_args!("{error}")))?;
    #[cfg(feature = "smoke")]
    {
        let _ = app;
        crate::smoke::record_opened_folder(folder.to_path_buf());
        return Ok(());
    }
    #[cfg(not(feature = "smoke"))]
    app.opener()
        .open_path(folder.to_string_lossy(), None::<&str>)
        .map_err(|error| failed(format_args!("{error}")))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotificationAction {
    Receive(String),
    OpenFolder(PathBuf),
}

const MAX_ANNOUNCED_ACTIONS: usize = 100;

/// What clicking each shown notification banner should do.
#[derive(Default)]
pub struct Announced {
    last: AtomicI32,
    actions: Mutex<HashMap<i32, NotificationAction>>,
}

impl Announced {
    fn insert(&self, action: NotificationAction) -> i32 {
        let id = self.last.fetch_add(1, Ordering::Relaxed) + 1;
        let mut actions = self.actions.lock().unwrap();
        if actions.len() >= MAX_ANNOUNCED_ACTIONS {
            if let Some(&oldest) = actions.keys().min() {
                actions.remove(&oldest);
            }
        }
        actions.insert(id, action);
        id
    }

    pub fn add_transfer(&self, transfer: &str) -> i32 {
        self.insert(NotificationAction::Receive(transfer.to_owned()))
    }

    pub fn add_folder(&self, folder: PathBuf) -> i32 {
        self.insert(NotificationAction::OpenFolder(folder))
    }

    pub fn take(&self, id: i32) -> Option<NotificationAction> {
        self.actions.lock().unwrap().remove(&id)
    }
}

pub fn handle_notification_action(app: &AppHandle, id: Option<i32>) {
    match id.and_then(|id| app.state::<Announced>().take(id)) {
        Some(NotificationAction::Receive(transfer_id)) => window::open(app, Some(transfer_id)),
        Some(NotificationAction::OpenFolder(folder)) => {
            if let Err(error) = open_folder(app, &folder) {
                eprintln!("could not open save folder from notification: {}", error.message);
            }
        }
        None => window::open(app, None),
    }
}

pub struct Host(pub AppHandle);

impl Host {
    fn notify(&self, id: i32, title: &str, body: &str) {
        notify(&self.0, id, title, body);
    }
}

fn format_bytes(bytes: u64) -> String {
    let mut value = bytes as f64;
    let mut unit = 0;
    let units = ["B", "KB", "MB", "GB", "TB"];
    while value >= 1024.0 && unit + 1 < units.len() {
        value /= 1024.0;
        unit += 1;
    }
    let digits = usize::from(unit > 0 && value < 100.0);
    format!("{value:.digits$} {}", units[unit])
}

fn sender(transfer: &Transfer) -> &str {
    Some(transfer.sender_name.trim()).filter(|name| !name.is_empty()).unwrap_or("다른 기기")
}

impl EngineHost for Host {
    fn state_changed(&self) {
        shortcut::sync_disabled(&self.0);
        tray::refresh(&self.0);
        window::state_changed(&self.0);
    }

    fn job_progress(&self, job: &str, moved: u64, total: u64) {
        window::job_progress(&self.0, job, moved, total);
    }

    fn incoming(&self, transfer: &Transfer) {
        let id = self.0.state::<Announced>().add_transfer(&transfer.id);
        let size = format_bytes(transfer.total_size);
        let body = format!("{}에서 {}개 파일 ({size})", sender(transfer), transfer.file_count);
        self.notify(id, "직접 전송 도착", &body);
    }

    fn received(&self, transfer: &Transfer, folder: &Path) {
        let body = format!("{}에서 보낸 파일 {}개를 저장했어요.", sender(transfer), transfer.file_count);
        notify_saved_folder(&self.0, folder.to_path_buf(), "직접 전송 수신 완료", &body);
    }

    fn receive_failed(&self, reason: &str) {
        self.notify(0, "직접 전송 수신 실패", reason);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn formats_sizes_like_the_screens() {
        let cases = [
            (0, "0 B"),
            (1023, "1023 B"),
            (1536, "1.5 KB"),
            (66_899_149, "63.8 MB"),
            (157_286_400, "150 MB"),
        ];
        for (bytes, text) in cases {
            assert_eq!(super::format_bytes(bytes), text);
        }
    }
}
