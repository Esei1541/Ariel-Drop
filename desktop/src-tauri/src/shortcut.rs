//! Global shortcut registration and background clipboard direct transfer.

use std::{
    path::PathBuf,
    str::FromStr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

use ariel_core::{ArielError, Engine, QuickSendSettings, Result, UploadFile};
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
        Ok(Ok(Some(items))) => items,
        Ok(Ok(None)) => {
            host::notify(
                app,
                0,
                "클립보드 직접 전송",
                "전송할 파일이나 캡처 이미지가 클립보드에 없어요.",
            );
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
    let sent = engine.send_direct(&job, &target_id, None, files).await;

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

fn prepare_clipboard_files(clip_dir: &std::path::Path) -> std::result::Result<Option<(Vec<UploadFile>, Vec<PathBuf>)>, String> {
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
                Ok(None)
            } else {
                Ok(Some((files, Vec::new())))
            }
        }
        ClipboardContent::Image { width, height, rgba } => {
            let now = chrono::Local::now();
            let file = clipboard::save_clipboard_image(clip_dir, width, height, &rgba, now)
                .map_err(|_| "캡처 이미지를 저장하지 못했습니다.".to_owned())?;
            let path = file.path.clone();
            Ok(Some((vec![file], vec![path])))
        }
        ClipboardContent::Empty => Ok(None),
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
}
