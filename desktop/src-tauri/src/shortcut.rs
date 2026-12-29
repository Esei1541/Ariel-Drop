//! Global shortcut registration, background clipboard direct transfer, and SNS media direct save.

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ShortcutAction {
    Send,
    Save,
}

#[derive(Debug, Clone, Default)]
struct RegisteredShortcuts {
    send: Option<(String, Shortcut)>,
    save: Option<(String, Shortcut)>,
}

impl RegisteredShortcuts {
    fn is_empty(&self) -> bool {
        self.send.is_none() && self.save.is_none()
    }

    fn action_for(&self, pressed: Shortcut) -> Option<ShortcutAction> {
        if self.send.as_ref().is_some_and(|(_, s)| *s == pressed) {
            Some(ShortcutAction::Send)
        } else if self.save.as_ref().is_some_and(|(_, s)| *s == pressed) {
            Some(ShortcutAction::Save)
        } else {
            None
        }
    }
}

#[derive(Default)]
pub struct ShortcutManager {
    /// Serializes OS hotkey registration, unregistration, and sync_disabled checks.
    op_lock: Mutex<()>,
    registered: Mutex<RegisteredShortcuts>,
    /// True while the user is recording a new shortcut in Settings so OS hotkeys do not intercept it.
    suspended: Mutex<bool>,
    error: Mutex<Option<String>>,
    sending: AtomicBool,
    saving: AtomicBool,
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

fn validate_pair(send_raw: &str, save_raw: &str) -> Result<(Option<Shortcut>, Option<Shortcut>)> {
    let send = if send_raw.is_empty() { None } else { Some(parse_shortcut(send_raw)?) };
    let save = if save_raw.is_empty() { None } else { Some(parse_shortcut(save_raw)?) };
    if let (Some(a), Some(b)) = (send, save) {
        if a == b {
            return Err(ArielError::local(
                "DUPLICATE_SHORTCUT",
                "다른 기기에 전송과 지금 기기에 저장 단축키는 다르게 설정해 주세요",
            ));
        }
    }
    Ok((send, save))
}

/// Applies the saved shortcut state on startup without crashing when the OS rejects registration.
/// Registers whichever shortcut succeeds so a conflict on one does not disable the other.
pub fn apply_saved(app: &AppHandle) {
    let Some(engine) = app.try_state::<Arc<Engine>>() else { return };
    let manager = app.state::<ShortcutManager>();
    let _op = manager.op_lock.lock().unwrap();
    *manager.suspended.lock().unwrap() = false;
    apply_saved_locked(app, &engine, &manager);
}

fn apply_saved_locked(app: &AppHandle, engine: &Arc<Engine>, manager: &ShortcutManager) {
    let settings = engine.quick_send();
    unregister_current(app, manager);
    if !settings.enabled {
        manager.set_error(None);
        return;
    }

    let mut active = RegisteredShortcuts::default();
    let mut errors: Vec<String> = Vec::new();

    let send_raw = settings.shortcut.trim();
    let save_raw = settings.save_shortcut.trim();

    let send_parsed = if send_raw.is_empty() {
        errors.push("다른 기기에 전송 단축키가 설정되지 않았어요".to_owned());
        None
    } else {
        match parse_shortcut(send_raw) {
            Ok(parsed) => match register_one(app, "다른 기기에 전송", send_raw, parsed) {
                Ok(()) => {
                    active.send = Some((send_raw.to_owned(), parsed));
                    Some(parsed)
                }
                Err(error) => {
                    errors.push(error.message);
                    Some(parsed)
                }
            },
            Err(error) => {
                errors.push(format!("다른 기기에 전송: {}", error.message));
                None
            }
        }
    };

    if save_raw.is_empty() {
        errors.push("지금 기기에 저장 단축키가 설정되지 않았어요".to_owned());
    } else {
        match parse_shortcut(save_raw) {
            Ok(parsed) if send_parsed.is_some_and(|send| send == parsed) => {
                errors.push(
                    "지금 기기에 저장 단축키가 다른 기기에 전송과 겹쳐 비활성화되었어요. 설정에서 다르게 지정해 주세요"
                        .to_owned(),
                );
            }
            Ok(parsed) => match register_one(app, "지금 기기에 저장", save_raw, parsed) {
                Ok(()) => {
                    active.save = Some((save_raw.to_owned(), parsed));
                }
                Err(error) => {
                    errors.push(error.message);
                }
            },
            Err(error) => {
                errors.push(format!("지금 기기에 저장: {}", error.message));
            }
        }
    }

    *manager.registered.lock().unwrap() = active;
    manager.set_error((!errors.is_empty()).then(|| errors.join(" / ")));
}

/// Temporarily unregisters OS global shortcuts while the Settings screen records a new key combo,
/// then restores the saved shortcuts when recording stops.
pub fn set_suspended(app: &AppHandle, suspended: bool) {
    let (Some(engine), Some(manager)) = (app.try_state::<Arc<Engine>>(), app.try_state::<ShortcutManager>()) else {
        return;
    };
    let _op = manager.op_lock.lock().unwrap();
    let mut flag = manager.suspended.lock().unwrap();
    if *flag == suspended {
        return;
    }
    *flag = suspended;
    drop(flag);
    if suspended {
        unregister_current(app, &manager);
    } else {
        apply_saved_locked(app, &engine, &manager);
        window::state_changed(app);
    }
}

/// Validates, registers or unregisters the OS global shortcuts, and persists the new settings.
pub fn update(app: &AppHandle, engine: &Arc<Engine>, mut next: QuickSendSettings) -> Result<()> {
    next.shortcut = next.shortcut.trim().to_owned();
    next.save_shortcut = next.save_shortcut.trim().to_owned();
    next.target_device_id = next.target_device_id.map(|id| id.trim().to_owned()).filter(|id| !id.is_empty());
    next.target_device_name =
        next.target_device_name.map(|name| name.trim().to_owned()).filter(|name| !name.is_empty());

    let current = engine.quick_send();
    let shortcuts_changed =
        next.shortcut != current.shortcut.trim() || next.save_shortcut != current.save_shortcut.trim();
    if next.enabled || shortcuts_changed {
        let (parsed_send, parsed_save) = validate_pair(&next.shortcut, &next.save_shortcut)?;
        if next.enabled {
            if parsed_send.is_none() {
                return Err(ArielError::local(
                    "INVALID_SHORTCUT",
                    "다른 기기에 전송 단축키를 먼저 설정해 주세요",
                ));
            }
            if parsed_save.is_none() {
                return Err(ArielError::local(
                    "INVALID_SHORTCUT",
                    "지금 기기에 저장 단축키를 먼저 설정해 주세요",
                ));
            }
            if next.target_device_id.is_none() {
                return Err(ArielError::local("MISSING_TARGET", "전송할 대상 기기를 먼저 선택해 주세요"));
            }
        }
    }

    let manager = app.state::<ShortcutManager>();
    let _op = manager.op_lock.lock().unwrap();
    let was_suspended = *manager.suspended.lock().unwrap();
    *manager.suspended.lock().unwrap() = false;
    let previous = manager.registered.lock().unwrap().clone();
    unregister_current(app, &manager);

    if next.enabled {
        match register_pair(app, &next.shortcut, &next.save_shortcut) {
            Ok(pair) => {
                *manager.registered.lock().unwrap() = pair;
            }
            Err(error) => {
                let restored = if was_suspended {
                    apply_saved_locked(app, engine, &manager);
                    manager.error().is_none()
                } else if !previous.is_empty() {
                    let mut rebuilt = RegisteredShortcuts::default();
                    let mut ok = true;
                    if let Some((raw, parsed)) = &previous.send {
                        if register_one(app, "다른 기기에 전송", raw, *parsed).is_ok() {
                            rebuilt.send = Some((raw.clone(), *parsed));
                        } else {
                            ok = false;
                        }
                    }
                    if let Some((raw, parsed)) = &previous.save {
                        if register_one(app, "지금 기기에 저장", raw, *parsed).is_ok() {
                            rebuilt.save = Some((raw.clone(), *parsed));
                        } else {
                            ok = false;
                        }
                    }
                    *manager.registered.lock().unwrap() = rebuilt;
                    ok
                } else {
                    false
                };
                // When active previous shortcuts are restored cleanly, surface the error only on this call
                // rather than leaving a stale global startup error banner behind.
                manager.set_error(if restored { None } else { Some(error.message.clone()) });
                window::state_changed(app);
                return Err(error);
            }
        }
    }

    manager.set_error(None);
    engine.set_quick_send(next);
    Ok(())
}

/// Unregisters the OS shortcuts if saved settings were disabled (for example after switching servers).
pub fn sync_disabled(app: &AppHandle) {
    let (Some(engine), Some(manager)) = (app.try_state::<Arc<Engine>>(), app.try_state::<ShortcutManager>()) else {
        return;
    };
    let Ok(_op) = manager.op_lock.try_lock() else { return };
    if !engine.quick_send().enabled && !manager.registered.lock().unwrap().is_empty() {
        unregister_current(app, &manager);
        manager.set_error(None);
    }
}

fn unregister_current(app: &AppHandle, manager: &ShortcutManager) {
    let prev = std::mem::take(&mut *manager.registered.lock().unwrap());
    if let Some((_, send)) = prev.send {
        let _ = app.global_shortcut().unregister(send);
    }
    if let Some((_, save)) = prev.save {
        let _ = app.global_shortcut().unregister(save);
    }
}

fn register_pair(app: &AppHandle, send_raw: &str, save_raw: &str) -> Result<RegisteredShortcuts> {
    let (Some(send), Some(save)) = validate_pair(send_raw, save_raw)? else {
        return Err(ArielError::local("INVALID_SHORTCUT", "단축키를 먼저 설정해 주세요"));
    };
    register_one(app, "다른 기기에 전송", send_raw, send)?;
    if let Err(error) = register_one(app, "지금 기기에 저장", save_raw, save) {
        let _ = app.global_shortcut().unregister(send);
        return Err(error);
    }
    Ok(RegisteredShortcuts {
        send: Some((send_raw.to_owned(), send)),
        save: Some((save_raw.to_owned(), save)),
    })
}

fn register_one(app: &AppHandle, label: &str, raw: &str, parsed: Shortcut) -> Result<()> {
    app.global_shortcut().register(parsed).map_err(|error| {
        eprintln!("could not register global shortcut `{raw}` ({label}): {error}");
        ArielError::local(
            "SHORTCUT_CONFLICT",
            format!("{label} 단축키가 다른 앱에서 이미 사용 중이거나 이 시스템에서 등록할 수 없어요"),
        )
    })
}

struct BusyGuard<'a>(&'a AtomicBool);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Dispatches a pressed global shortcut to either clipboard direct transfer or SNS direct save.
pub fn trigger(app: AppHandle, pressed: Shortcut) {
    let action = {
        let Some(manager) = app.try_state::<ShortcutManager>() else { return };
        if *manager.suspended.lock().unwrap() {
            return;
        }
        let found = manager.registered.lock().unwrap().action_for(pressed);
        found
    };
    match action {
        Some(ShortcutAction::Send) => {
            tauri::async_runtime::spawn(async move {
                run_quick_send(&app).await;
            });
        }
        Some(ShortcutAction::Save) => {
            tauri::async_runtime::spawn(async move {
                run_quick_save(&app).await;
            });
        }
        None => {}
    }
}

pub async fn run_quick_send(app: &AppHandle) {
    let manager = app.state::<ShortcutManager>();
    if manager.sending.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return;
    }
    let _guard = BusyGuard(&manager.sending);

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

/// Extracts media from a copied SNS link and saves it directly into this computer's save folder.
pub async fn run_quick_save(app: &AppHandle) {
    let manager = app.state::<ShortcutManager>();
    if manager.saving.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return;
    }
    let _guard = BusyGuard(&manager.saving);

    let Some(engine) = app.try_state::<Arc<Engine>>() else { return };
    if !engine.is_approved() {
        host::notify(app, 0, "SNS 미디어 저장 실패", "기기 승인이 완료된 뒤 사용할 수 있어요.");
        return;
    }

    let read = tauri::async_runtime::spawn_blocking(commands::read_clipboard).await;
    let link = match read {
        Ok(ClipboardContent::Text(text)) => match find_sns_link(&text) {
            Some(link) => link,
            None => {
                host::notify(app, 0, "SNS 미디어 저장", OTHER_TEXT_SAVE);
                return;
            }
        },
        Ok(ClipboardContent::Files(_) | ClipboardContent::Image { .. } | ClipboardContent::Empty) => {
            host::notify(app, 0, "SNS 미디어 저장", NO_SNS_LINK_COPIED);
            return;
        }
        Err(_) => {
            host::notify(app, 0, "SNS 미디어 저장 실패", "클립보드를 읽지 못했습니다.");
            return;
        }
    };

    let service = link.provider.name();
    let started = format!("{service} 미디어를 불러와 저장하는 중...");
    host::notify(app, 0, "SNS 미디어 저장", &started);
    let job = format!("quick-save-{}", uuid::Uuid::new_v4());
    match engine.save_sns_link(&job, &link.url).await {
        Ok(saved) => {
            let body = format!("{service} 미디어 {}개를 저장했어요.", saved.count);
            host::notify_saved_folder(app, saved.folder, "SNS 미디어 저장 완료", &body);
        }
        Err(error) => {
            let reason = sns_error_message(&error.code, Some(link.provider)).unwrap_or(error.message);
            host::notify(app, 0, "SNS 미디어 저장 실패", &reason);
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
const NO_SNS_LINK_COPIED: &str = "저장할 SNS 게시물 링크가 클립보드에 없어요.";
const OTHER_TEXT_SAVE: &str = "복사한 글에 지원하는 SNS 게시물 링크가 없어 저장하지 않았어요.";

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
        assert!(parse_shortcut(ariel_core::DEFAULT_QUICK_SAVE_SHORTCUT).is_ok());
        assert!(parse_shortcut("Ctrl+Shift+K").is_ok());
        assert!(parse_shortcut("").is_err());
        assert!(parse_shortcut("NotARealKeyCombo").is_err());
    }

    #[test]
    fn rejects_duplicate_send_and_save_shortcuts() {
        assert!(validate_pair(
            ariel_core::DEFAULT_QUICK_SEND_SHORTCUT,
            ariel_core::DEFAULT_QUICK_SAVE_SHORTCUT,
        )
        .is_ok());
        let dup = validate_pair("CommandOrControl+Shift+Alt+D", "CmdOrCtrl+Alt+Shift+D").unwrap_err();
        assert_eq!(dup.code, "DUPLICATE_SHORTCUT");
    }

    #[test]
    fn matches_pressed_shortcut_to_send_or_save() {
        let send = parse_shortcut(ariel_core::DEFAULT_QUICK_SEND_SHORTCUT).unwrap();
        let save = parse_shortcut(ariel_core::DEFAULT_QUICK_SAVE_SHORTCUT).unwrap();
        let pair = RegisteredShortcuts {
            send: Some((ariel_core::DEFAULT_QUICK_SEND_SHORTCUT.into(), send)),
            save: Some((ariel_core::DEFAULT_QUICK_SAVE_SHORTCUT.into(), save)),
        };
        assert_eq!(pair.action_for(send), Some(ShortcutAction::Send));
        assert_eq!(pair.action_for(save), Some(ShortcutAction::Save));
        assert_eq!(pair.action_for(parse_shortcut("Ctrl+Shift+K").unwrap()), None);

        let partial = RegisteredShortcuts {
            send: Some((ariel_core::DEFAULT_QUICK_SEND_SHORTCUT.into(), send)),
            save: None,
        };
        assert_eq!(partial.action_for(send), Some(ShortcutAction::Send));
        assert_eq!(partial.action_for(save), None);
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
