//! Global shortcut registration, and what the shortcuts do in the background: sending or saving what was
//! copied, or the media of the page open in the browser.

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
    browser,
    clipboard::{self, ClipboardContent},
    commands, host, window,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ShortcutAction {
    Send,
    Save,
    BrowserSend,
    BrowserSave,
}

impl ShortcutAction {
    /// In the order of the slots below.
    const ALL: [Self; 4] = [Self::Send, Self::Save, Self::BrowserSend, Self::BrowserSave];

    fn label(self) -> &'static str {
        match self {
            Self::Send => "다른 기기에 전송",
            Self::Save => "지금 기기에 저장",
            Self::BrowserSend => "현재 페이지 전송",
            Self::BrowserSave => "현재 페이지 저장",
        }
    }

    fn raw(self, settings: &QuickSendSettings) -> &str {
        match self {
            Self::Send => &settings.shortcut,
            Self::Save => &settings.save_shortcut,
            Self::BrowserSend => &settings.browser_send_shortcut,
            Self::BrowserSave => &settings.browser_save_shortcut,
        }
        .trim()
    }
}

/// The shortcuts the system knows, one slot per action.
#[derive(Debug, Clone, Default)]
struct RegisteredShortcuts([Option<(String, Shortcut)>; 4]);

impl RegisteredShortcuts {
    fn is_empty(&self) -> bool {
        self.0.iter().all(Option::is_none)
    }

    fn set(&mut self, action: ShortcutAction, raw: &str, parsed: Shortcut) {
        self.0[action as usize] = Some((raw.to_owned(), parsed));
    }

    fn iter(&self) -> impl Iterator<Item = (ShortcutAction, &str, Shortcut)> {
        ShortcutAction::ALL
            .into_iter()
            .zip(&self.0)
            .filter_map(|(action, slot)| slot.as_ref().map(|(raw, parsed)| (action, raw.as_str(), *parsed)))
    }

    fn action_for(&self, pressed: Shortcut) -> Option<ShortcutAction> {
        self.iter().find(|(_, _, parsed)| *parsed == pressed).map(|(action, ..)| action)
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
    browser_reading: AtomicBool,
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

/// Parses the shortcuts, where an empty one stays none, and refuses any two that are the same.
fn validate_all(settings: &QuickSendSettings) -> Result<[Option<Shortcut>; 4]> {
    let mut parsed = [None; 4];
    for (index, action) in ShortcutAction::ALL.into_iter().enumerate() {
        let raw = action.raw(settings);
        if raw.is_empty() {
            continue;
        }
        let shortcut = parse_shortcut(raw)?;
        if let Some(same) = parsed[..index].iter().position(|other| *other == Some(shortcut)) {
            return Err(ArielError::local(
                "DUPLICATE_SHORTCUT",
                format!(
                    "{}, {} 단축키는 서로 다르게 설정해 주세요",
                    ShortcutAction::ALL[same].label(),
                    action.label()
                ),
            ));
        }
        parsed[index] = Some(shortcut);
    }
    Ok(parsed)
}

/// Applies the saved shortcut state on startup without crashing when the OS rejects registration.
/// Registers whichever shortcuts succeed so a conflict on one does not disable the others.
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
    let mut seen: Vec<(ShortcutAction, Shortcut)> = Vec::new();
    for action in ShortcutAction::ALL {
        let (label, raw) = (action.label(), action.raw(&settings));
        if raw.is_empty() {
            errors.push(format!("{label} 단축키가 설정되지 않았어요"));
            continue;
        }
        let parsed = match parse_shortcut(raw) {
            Ok(parsed) => parsed,
            Err(error) => {
                errors.push(format!("{label}: {}", error.message));
                continue;
            }
        };
        if let Some((first, _)) = seen.iter().find(|(_, other)| *other == parsed) {
            errors.push(format!(
                "{label} 단축키가 {} 단축키와 겹쳐 비활성화되었어요. 설정에서 다르게 지정해 주세요",
                first.label()
            ));
            continue;
        }
        seen.push((action, parsed));
        match register_one(app, action, raw, parsed) {
            Ok(()) => active.set(action, raw, parsed),
            Err(error) => errors.push(error.message),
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
    for shortcut in [
        &mut next.shortcut,
        &mut next.save_shortcut,
        &mut next.browser_send_shortcut,
        &mut next.browser_save_shortcut,
    ] {
        *shortcut = shortcut.trim().to_owned();
    }
    next.target_device_id = next.target_device_id.map(|id| id.trim().to_owned()).filter(|id| !id.is_empty());
    next.target_device_name =
        next.target_device_name.map(|name| name.trim().to_owned()).filter(|name| !name.is_empty());

    let current = engine.quick_send();
    let shortcuts_changed =
        ShortcutAction::ALL.into_iter().any(|action| action.raw(&next) != action.raw(&current));
    if next.enabled || shortcuts_changed {
        let parsed = validate_all(&next)?;
        if next.enabled {
            let missing =
                ShortcutAction::ALL.into_iter().zip(parsed).find(|(_, shortcut)| shortcut.is_none());
            if let Some((action, _)) = missing {
                return Err(ArielError::local(
                    "INVALID_SHORTCUT",
                    format!("{} 단축키를 먼저 설정해 주세요", action.label()),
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
        match register_all(app, &next) {
            Ok(registered) => {
                *manager.registered.lock().unwrap() = registered;
            }
            Err(error) => {
                let restored = if was_suspended {
                    apply_saved_locked(app, engine, &manager);
                    manager.error().is_none()
                } else if !previous.is_empty() {
                    let mut rebuilt = RegisteredShortcuts::default();
                    let mut ok = true;
                    for (action, raw, parsed) in previous.iter() {
                        if register_one(app, action, raw, parsed).is_ok() {
                            rebuilt.set(action, raw, parsed);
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
    unregister(app, &prev);
}

fn unregister(app: &AppHandle, shortcuts: &RegisteredShortcuts) {
    for (_, _, parsed) in shortcuts.iter() {
        let _ = app.global_shortcut().unregister(parsed);
    }
}

/// Registers all of the shortcuts or none of them.
fn register_all(app: &AppHandle, settings: &QuickSendSettings) -> Result<RegisteredShortcuts> {
    let mut registered = RegisteredShortcuts::default();
    for (action, parsed) in ShortcutAction::ALL.into_iter().zip(validate_all(settings)?) {
        let raw = action.raw(settings);
        let result = parsed
            .ok_or_else(|| ArielError::local("INVALID_SHORTCUT", "단축키를 먼저 설정해 주세요"))
            .and_then(|parsed| register_one(app, action, raw, parsed).map(|()| parsed));
        match result {
            Ok(parsed) => registered.set(action, raw, parsed),
            Err(error) => {
                unregister(app, &registered);
                return Err(error);
            }
        }
    }
    Ok(registered)
}

fn register_one(app: &AppHandle, action: ShortcutAction, raw: &str, parsed: Shortcut) -> Result<()> {
    let label = action.label();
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

/// Runs what a pressed global shortcut stands for.
pub fn trigger(app: AppHandle, pressed: Shortcut) {
    let action = {
        let Some(manager) = app.try_state::<ShortcutManager>() else { return };
        if *manager.suspended.lock().unwrap() {
            return;
        }
        let found = manager.registered.lock().unwrap().action_for(pressed);
        found
    };
    let Some(action) = action else { return };
    tauri::async_runtime::spawn(async move {
        match action {
            ShortcutAction::Send => run_quick_send(&app).await,
            ShortcutAction::Save => run_quick_save(&app).await,
            ShortcutAction::BrowserSend => run_browser_send(&app).await,
            ShortcutAction::BrowserSave => run_browser_save(&app).await,
        }
    });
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

    let Some((target_id, target_name)) = target_device(&engine) else {
        host::notify(app, 0, "클립보드 직접 전송 실패", NO_TARGET);
        return;
    };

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
            send_link(app, &engine, CLIPBOARD_SEND, (&target_id, &target_name), &link).await;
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

    save_link(app, &engine, &link).await;
}

/// Sends the media of the page open in the browser. Stays silent when that page is not a post.
pub async fn run_browser_send(app: &AppHandle) {
    let Some(engine) = app.try_state::<Arc<Engine>>() else { return };
    if !engine.is_approved() {
        return;
    }
    let manager = app.state::<ShortcutManager>();
    if manager.sending.load(Ordering::Acquire) {
        return;
    }
    let Some(link) = browser_link(&manager).await else { return };
    if manager.sending.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return;
    }
    let _guard = BusyGuard(&manager.sending);

    let Some((target_id, target_name)) = target_device(&engine) else {
        host::notify(app, 0, &format!("{BROWSER_SEND} 실패"), NO_TARGET);
        return;
    };
    send_link(app, &engine, BROWSER_SEND, (&target_id, &target_name), &link).await;
}

/// Saves the media of the page open in the browser. Stays silent when that page is not a post.
pub async fn run_browser_save(app: &AppHandle) {
    let Some(engine) = app.try_state::<Arc<Engine>>() else { return };
    if !engine.is_approved() {
        return;
    }
    let manager = app.state::<ShortcutManager>();
    if manager.saving.load(Ordering::Acquire) {
        return;
    }
    let Some(link) = browser_link(&manager).await else { return };
    if manager.saving.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return;
    }
    let _guard = BusyGuard(&manager.saving);

    save_link(app, &engine, &link).await;
}

/// The post open in the browser in front. Serialized apart from sending and saving so a slow
/// browser or permission prompt never blocks clipboard shortcuts.
async fn browser_link(manager: &ShortcutManager) -> Option<SnsLink> {
    if manager.browser_reading.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return None;
    }
    let _guard = BusyGuard(&manager.browser_reading);
    let read = tauri::async_runtime::spawn_blocking(browser::read_active_browser_url).await;
    find_sns_link(&read.ok()??)
}

/// Id and name of the device the shortcuts send to.
fn target_device(engine: &Engine) -> Option<(String, String)> {
    let settings = engine.quick_send();
    let id = settings.target_device_id.filter(|id| !id.is_empty())?;
    let name = settings.target_device_name.filter(|name| !name.is_empty());
    Some((id, name.unwrap_or_else(|| "지정 기기".to_owned())))
}

/// Saves the media of a post into the save folder, which a click on the last notification opens.
async fn save_link(app: &AppHandle, engine: &Arc<Engine>, link: &SnsLink) {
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

/// Sends the media of a post to a device, given as its id and name. The server fetches them, which may
/// take a while. `title` names the shortcut in the notifications.
async fn send_link(
    app: &AppHandle,
    engine: &Arc<Engine>,
    title: &str,
    (target_id, target_name): (&str, &str),
    link: &SnsLink,
) {
    let (service, target) = (link.provider.name(), with_ro(target_name));
    let started = format!("{service} 미디어를 불러와 {target} 보내는 중...");
    host::notify(app, 0, title, &started);
    let job = format!("quick-send-{}", uuid::Uuid::new_v4());
    match engine.send_sns_link(&job, target_id, &link.url).await {
        Ok(count) => {
            let body = format!("{service} 미디어 {count}개를 {target} 보냈어요");
            host::notify(app, 0, &format!("{title} 완료"), &body);
        }
        Err(error) => {
            let reason = sns_error_message(&error.code, Some(link.provider)).unwrap_or(error.message);
            host::notify(app, 0, &format!("{title} 실패"), &reason);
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

const CLIPBOARD_SEND: &str = "클립보드 직접 전송";
const BROWSER_SEND: &str = "현재 페이지 직접 전송";
const NO_TARGET: &str = "설정에서 전송할 대상 기기를 선택해 주세요.";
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

    fn settings(shortcuts: [&str; 4]) -> QuickSendSettings {
        let [shortcut, save_shortcut, browser_send_shortcut, browser_save_shortcut] =
            shortcuts.map(str::to_owned);
        QuickSendSettings {
            shortcut,
            save_shortcut,
            browser_send_shortcut,
            browser_save_shortcut,
            ..QuickSendSettings::default()
        }
    }

    #[test]
    fn parses_valid_and_rejects_invalid_shortcuts() {
        for shortcut in [
            ariel_core::DEFAULT_QUICK_SEND_SHORTCUT,
            ariel_core::DEFAULT_QUICK_SAVE_SHORTCUT,
            ariel_core::DEFAULT_QUICK_BROWSER_SEND_SHORTCUT,
            ariel_core::DEFAULT_QUICK_BROWSER_SAVE_SHORTCUT,
            "Ctrl+Shift+K",
        ] {
            assert!(parse_shortcut(shortcut).is_ok(), "{shortcut}");
        }
        assert!(parse_shortcut("").is_err());
        assert!(parse_shortcut("NotARealKeyCombo").is_err());
    }

    #[test]
    fn accepts_the_defaults_and_leaves_empty_shortcuts_out() {
        assert!(validate_all(&QuickSendSettings::default()).unwrap().iter().all(Option::is_some));
        // Two empty ones are not the same shortcut.
        let parsed = validate_all(&settings(["Ctrl+Alt+A", "", " ", "Ctrl+Alt+B"])).unwrap();
        assert_eq!(parsed.map(|shortcut| shortcut.is_some()), [true, false, false, true]);
        let invalid = validate_all(&settings(["Ctrl+Alt+A", "Ctrl+Alt+B", "Ctrl+Alt+C", "Nope"]));
        assert_eq!(invalid.unwrap_err().code, "INVALID_SHORTCUT");
    }

    #[test]
    fn rejects_the_same_shortcut_for_any_two_actions() {
        for first in 0..4 {
            for second in first + 1..4 {
                let mut shortcuts = ["Ctrl+Alt+A", "Ctrl+Alt+B", "Ctrl+Alt+C", "Ctrl+Alt+D"];
                shortcuts[first] = "CommandOrControl+Shift+Alt+K";
                shortcuts[second] = "CmdOrCtrl+Alt+Shift+K";
                let error = validate_all(&settings(shortcuts)).unwrap_err();
                assert_eq!(error.code, "DUPLICATE_SHORTCUT", "{first} and {second}");
                for index in [first, second] {
                    assert!(error.message.contains(ShortcutAction::ALL[index].label()));
                }
            }
        }
    }

    #[test]
    fn matches_a_pressed_shortcut_to_its_action() {
        let defaults = QuickSendSettings::default();
        let mut registered = RegisteredShortcuts::default();
        assert!(registered.is_empty());
        for action in ShortcutAction::ALL {
            let raw = action.raw(&defaults);
            let parsed = parse_shortcut(raw).unwrap();
            assert_eq!(registered.action_for(parsed), None);
            registered.set(action, raw, parsed);
            assert_eq!(registered.action_for(parsed), Some(action));
        }
        for (raw, action) in [
            ("Ctrl+Alt+O", ShortcutAction::Send),
            ("Ctrl+Alt+P", ShortcutAction::Save),
            ("Ctrl+Alt+G", ShortcutAction::BrowserSend),
            ("Ctrl+Alt+Y", ShortcutAction::BrowserSave),
        ] {
            // `CommandOrControl` is another key on macOS.
            let raw = if cfg!(target_os = "macos") { raw.replace("Ctrl", "Cmd") } else { raw.to_owned() };
            assert_eq!(registered.action_for(parse_shortcut(&raw).unwrap()), Some(action));
        }
        assert_eq!(registered.action_for(parse_shortcut("Ctrl+Shift+K").unwrap()), None);

        // The others keep working without one that the system refused.
        registered.0[ShortcutAction::Send as usize] = None;
        assert_eq!(registered.iter().count(), 3);
        assert!(!registered.is_empty());
        assert_eq!(registered.action_for(parse_shortcut(defaults.shortcut.as_str()).unwrap()), None);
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
