//! Global shortcut registration and background clipboard direct transfer.

use std::{
    path::PathBuf,
    str::FromStr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

use ariel_core::{
    find_sns_link, sns_error_message, ArielError, Engine, QuickSendSettings, Result, SnsLink, UploadFile,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::{
    clipboard::{self, ClipboardContent},
    commands, host, window,
};

#[derive(Default)]
pub struct ShortcutManager {
    /// Serializes OS hotkey registration, unregistration, and sync_disabled checks.
    op_lock: Mutex<()>,
    registered: Mutex<Option<String>>,
    error: Mutex<Option<String>>,
    sending: AtomicBool,
}

impl ShortcutManager {
    pub fn error(&self) -> Option<String> {
        self.error.lock().unwrap().clone()
    }

    fn set_error(&self, value: Option<String>) {
        *self.error.lock().unwrap() = value;
    }
}

pub fn parse_shortcut(raw: &str) -> Result<Shortcut> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ArielError::local("INVALID_SHORTCUT", "단축키를 입력해 주세요"));
    }
    Shortcut::from_str(trimmed).map_err(|_| {
        ArielError::local(
            "INVALID_SHORTCUT",
            "사용할 수 없는 단축키 형식이에요. 조합 키와 일반 키를 함께 눌러 주세요",
        )
    })
}

/// Applies the saved shortcut state on startup without crashing when the OS rejects registration.
pub fn apply_saved(app: &AppHandle) {
    let Some(engine) = app.try_state::<Arc<Engine>>() else { return };
    let manager = app.state::<ShortcutManager>();
    let _op = manager.op_lock.lock().unwrap();
    let settings = engine.quick_send();
    unregister_current(app, &manager);
    if !settings.enabled {
        manager.set_error(None);
        return;
    }
    match register_shortcut(app, &settings.shortcut) {
        Ok(()) => {
            *manager.registered.lock().unwrap() = Some(settings.shortcut);
            manager.set_error(None);
        }
        Err(error) => {
            manager.set_error(Some(error.message));
        }
    }
}

/// Validates, registers or unregisters the OS global shortcut, and persists the new settings.
pub fn update(app: &AppHandle, engine: &Arc<Engine>, mut next: QuickSendSettings) -> Result<()> {
    next.shortcut = next.shortcut.trim().to_owned();
    next.target_device_id = next.target_device_id.map(|id| id.trim().to_owned()).filter(|id| !id.is_empty());
    next.target_device_name =
        next.target_device_name.map(|name| name.trim().to_owned()).filter(|name| !name.is_empty());

    if !next.shortcut.is_empty() {
        parse_shortcut(&next.shortcut)?;
    }
    if next.enabled {
        if next.shortcut.is_empty() {
            return Err(ArielError::local("INVALID_SHORTCUT", "단축키를 먼저 설정해 주세요"));
        }
        if next.target_device_id.is_none() {
            return Err(ArielError::local("MISSING_TARGET", "전송할 대상 기기를 먼저 선택해 주세요"));
        }
    }

    let manager = app.state::<ShortcutManager>();
    let _op = manager.op_lock.lock().unwrap();
    let previous = manager.registered.lock().unwrap().clone();
    unregister_current(app, &manager);

    if next.enabled {
        if let Err(error) = register_shortcut(app, &next.shortcut) {
            let restored = previous.as_ref().is_some_and(|prev| {
                if register_shortcut(app, prev).is_ok() {
                    *manager.registered.lock().unwrap() = Some(prev.clone());
                    true
                } else {
                    false
                }
            });
            // When an active previous shortcut is restored cleanly, surface the error only on this call
            // rather than leaving a stale global startup error banner behind.
            manager.set_error(if restored { None } else { Some(error.message.clone()) });
            window::state_changed(app);
            return Err(error);
        }
        *manager.registered.lock().unwrap() = Some(next.shortcut.clone());
    }

    manager.set_error(None);
    engine.set_quick_send(next);
    Ok(())
}

/// Unregisters the OS shortcut if saved settings were disabled (for example after switching servers).
pub fn sync_disabled(app: &AppHandle) {
    let (Some(engine), Some(manager)) = (app.try_state::<Arc<Engine>>(), app.try_state::<ShortcutManager>()) else {
        return;
    };
    let Ok(_op) = manager.op_lock.try_lock() else { return };
    if !engine.quick_send().enabled && manager.registered.lock().unwrap().is_some() {
        unregister_current(app, &manager);
        manager.set_error(None);
    }
}

fn unregister_current(app: &AppHandle, manager: &ShortcutManager) {
    if let Some(prev) = manager.registered.lock().unwrap().take() {
        if let Ok(parsed) = Shortcut::from_str(&prev) {
            let _ = app.global_shortcut().unregister(parsed);
        }
    }
}

fn register_shortcut(app: &AppHandle, raw: &str) -> Result<()> {
    let parsed = parse_shortcut(raw)?;
    app.global_shortcut().register(parsed).map_err(|error| {
        eprintln!("could not register global shortcut `{raw}`: {error}");
        ArielError::local(
            "SHORTCUT_CONFLICT",
            "다른 앱에서 이미 사용 중이거나 이 시스템에서 등록할 수 없는 단축키예요",
        )
    })
}

struct SendingGuard<'a>(&'a AtomicBool);

impl Drop for SendingGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Triggers an immediate background clipboard direct transfer without opening the window.
pub fn trigger(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        run_quick_send(&app).await;
    });
}

pub async fn run_quick_send(app: &AppHandle) {
    let manager = app.state::<ShortcutManager>();
    if manager.sending.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return;
    }
    let _guard = SendingGuard(&manager.sending);

    let Some(engine) = app.try_state::<Arc<Engine>>() else { return };
    if !engine.is_approved() {
        host::notify(app, 0, "클립보드 직접 전송 실패", "기기 승인이 완료된 뒤 사용할 수 있어요.");
        return;
    }

    let settings = engine.quick_send();
    let Some(target_id) = settings.target_device_id.filter(|id| !id.is_empty()) else {
        host::notify(app, 0, "클립보드 직접 전송 실패", "설정에서 전송할 대상 기기를 선택해 주세요.");
        return;
    };
    let target_name = settings.target_device_name.filter(|name| !name.is_empty()).unwrap_or_else(|| "지정 기기".to_owned());

    let clip_dir = match app.path().app_local_data_dir() {
        Ok(dir) => dir.join(clipboard::FOLDER),
        Err(_) => {
            host::notify(app, 0, "클립보드 직접 전송 실패", "임시 폴더 경로를 확인하지 못했습니다.");
            return;
        }
    };

    let prepared = tauri::async_runtime::spawn_blocking(move || prepare_clipboard_files(&clip_dir)).await;
    let (files, ephemeral_paths) = match prepared {
        Ok(Ok(Prepared::Files(files, ephemeral_paths))) => (files, ephemeral_paths),
        Ok(Ok(Prepared::Link(link))) => {
            send_link(app, &engine, &target_id, &target_name, &link).await;
            return;
        }
        Ok(Ok(Prepared::Nothing(reason))) => {
            host::notify(app, 0, "클립보드 직접 전송", reason);
            return;
        }
        Ok(Err(reason)) => {
            host::notify(app, 0, "클립보드 직접 전송 실패", &reason);
            return;
        }
        Err(_) => {
            host::notify(app, 0, "클립보드 직접 전송 실패", "클립보드를 읽지 못했습니다.");
            return;
        }
    };

    let count = files.len();
    let job = format!("quick-send-{}", uuid::Uuid::new_v4());
    let sent = engine.send_direct(&job, &target_id, None, files, None, None).await;

    for path in ephemeral_paths {
        let _ = std::fs::remove_file(path);
    }

    match sent {
        Ok(_) => {
            let body = format!("{target_name}에 {count}개 항목을 보냈어요.");
            host::notify(app, 0, "클립보드 직접 전송 완료", &body);
        }
        Err(error) => {
            host::notify(app, 0, "클립보드 직접 전송 실패", &error.message);
        }
    }
}

/// Sends the media of a copied post. The server fetches them, which may take a while.
async fn send_link(app: &AppHandle, engine: &Arc<Engine>, target_id: &str, target_name: &str, link: &SnsLink) {
    let (service, target) = (link.provider.name(), with_ro(target_name));
    let started = format!("{service} 미디어를 불러와 {target} 보내는 중...");
    host::notify(app, 0, "클립보드 직접 전송", &started);
    let job = format!("quick-send-{}", uuid::Uuid::new_v4());
    match engine.send_sns_link(&job, target_id, &link.url).await {
        Ok(count) => {
            let body = format!("{service} 미디어 {count}개를 {target} 보냈어요");
            host::notify(app, 0, "클립보드 직접 전송 완료", &body);
        }
        Err(error) => {
            let reason = sns_error_message(&error.code, Some(link.provider)).unwrap_or(error.message);
            host::notify(app, 0, "클립보드 직접 전송 실패", &reason);
        }
    }
}

/// `내 갤럭시로`, `태블릿으로`: the particle follows the last sound, like in the pages.
fn with_ro(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let closed = match name.chars().last() {
        // ㄹ at the end counts as open.
        Some(last @ '가'..='힣') => !matches!((last as u32 - '가' as u32) % 28, 0 | 8),
        Some('0' | '3' | '6' | 'm' | 'n' | 'M' | 'N') => true,
        _ => ["phone", "tab", "book", "mac"].iter().any(|ending| lower.ends_with(ending)),
    };
    format!("{name}{}", if closed { "으로" } else { "로" })
}

/// What the shortcut found on the clipboard.
enum Prepared {
    /// The files, and those of them that the app wrote itself.
    Files(Vec<UploadFile>, Vec<PathBuf>),
    Link(SnsLink),
    /// Nothing to send, and what to tell the user about it.
    Nothing(&'static str),
}

const NOTHING_COPIED: &str = "전송할 파일이나 캡처 이미지가 클립보드에 없어요.";
/// A plain text is not sent.
const OTHER_TEXT: &str = "복사한 글에 지원하는 SNS 게시물 링크가 없어 보내지 않았어요.";

fn prepare_clipboard_files(clip_dir: &std::path::Path) -> std::result::Result<Prepared, String> {
    match commands::read_clipboard() {
        ClipboardContent::Files(paths) => {
            let mut files = Vec::new();
            for path in paths {
                let Ok(meta) = std::fs::metadata(&path) else { continue };
                if !meta.is_file() {
                    continue;
                }
                let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
                let mime_type = mime_guess::from_path(&path).first_or_octet_stream().essence_str().to_owned();
                files.push(UploadFile { path, name, mime_type, size: meta.len() });
            }
            if files.is_empty() {
                Ok(Prepared::Nothing(NOTHING_COPIED))
            } else {
                Ok(Prepared::Files(files, Vec::new()))
            }
        }
        ClipboardContent::Image { width, height, rgba } => {
            let now = chrono::Local::now();
            let file = clipboard::save_clipboard_image(clip_dir, width, height, &rgba, now)
                .map_err(|_| "캡처 이미지를 저장하지 못했습니다.".to_owned())?;
            let path = file.path.clone();
            Ok(Prepared::Files(vec![file], vec![path]))
        }
        ClipboardContent::Text(text) => {
            Ok(find_sns_link(&text).map_or(Prepared::Nothing(OTHER_TEXT), Prepared::Link))
        }
        ClipboardContent::Empty => Ok(Prepared::Nothing(NOTHING_COPIED)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_and_rejects_invalid_shortcuts() {
        assert!(parse_shortcut(ariel_core::DEFAULT_QUICK_SEND_SHORTCUT).is_ok());
        assert!(parse_shortcut("Ctrl+Shift+K").is_ok());
        assert!(parse_shortcut("").is_err());
        assert!(parse_shortcut("NotARealKeyCombo").is_err());
    }

    #[test]
    fn picks_the_particle_of_a_device_name() {
        for name in ["내 갤럭시", "구글 픽셀", "Galaxy S24", "iPad", "Pixel 7"] {
            assert_eq!(with_ro(name), format!("{name}로"));
        }
        for name in ["태블릿", "iPhone", "MacBook", "Galaxy S23"] {
            assert_eq!(with_ro(name), format!("{name}으로"));
        }
    }
}
