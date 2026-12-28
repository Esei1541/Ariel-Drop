use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicI32, Ordering},
        Mutex,
    },
};

use ariel_core::{EngineHost, Transfer};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::{shortcut, tray, window};

pub fn notify(app: &AppHandle, id: i32, title: &str, body: &str) {
    #[cfg(feature = "smoke")]
    crate::smoke::record_notification(title, body);
    let shown = app.notification().builder().id(id).title(title).body(body).show();
    if let Err(error) = shown {
        eprintln!("could not show a notification: {error}");
    }
}

/// Which transfer each shown notification is about.
#[derive(Default)]
pub struct Announced {
    last: AtomicI32,
    transfers: Mutex<HashMap<i32, String>>,
}

impl Announced {
    fn add(&self, transfer: &str) -> i32 {
        let id = self.last.fetch_add(1, Ordering::Relaxed) + 1;
        self.transfers.lock().unwrap().insert(id, transfer.to_owned());
        id
    }

    pub fn take(&self, id: i32) -> Option<String> {
        self.transfers.lock().unwrap().remove(&id)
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
        let id = self.0.state::<Announced>().add(&transfer.id);
        let size = format_bytes(transfer.total_size);
        let body = format!("{}에서 {}개 파일 ({size})", sender(transfer), transfer.file_count);
        self.notify(id, "직접 전송 도착", &body);
    }

    fn received(&self, transfer: &Transfer) {
        let body = format!("{}에서 보낸 파일 {}개를 저장했어요.", sender(transfer), transfer.file_count);
        self.notify(0, "직접 전송 수신 완료", &body);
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
