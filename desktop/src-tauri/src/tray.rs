use std::sync::Arc;

use ariel_core::Engine;
use tauri::{
    include_image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Wry,
};

use crate::window;

struct AutoReceiveItem(CheckMenuItem<Wry>);

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let engine = app.state::<Arc<Engine>>();
    let open = MenuItem::with_id(app, "open", "열기", true, None::<&str>)?;
    let auto = CheckMenuItem::with_id(
        app,
        "auto",
        "직접 전송 자동 수신",
        true,
        engine.auto_receive(),
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &auto, &separator, &quit])?;
    app.manage(AutoReceiveItem(auto));

    let tray = if cfg!(target_os = "macos") {
        TrayIconBuilder::new().icon_templated(include_image!("icons/tray-mac.png"))
    } else {
        TrayIconBuilder::new().icon(include_image!("icons/tray.png"))
    };
    tray.tooltip("ArielDrop")
        .menu(&menu)
        // The menu opens on a click on macOS. On Windows a click opens the window instead.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => window::open(app, None),
            "auto" => toggle_auto_receive(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            let left = MouseButton::Left;
            if let TrayIconEvent::Click { button, button_state: MouseButtonState::Up, .. } = event {
                if button == left && !cfg!(target_os = "macos") {
                    window::open(tray.app_handle(), None);
                }
            }
        })
        .build(app)?;
    Ok(())
}

fn toggle_auto_receive(app: &AppHandle) {
    let engine = Arc::clone(&app.state::<Arc<Engine>>());
    tauri::async_runtime::spawn(async move {
        let _ = engine.set_auto_receive(!engine.auto_receive()).await;
    });
}

/// Keeps the check mark in step with the setting, wherever it was changed.
pub fn refresh(app: &AppHandle) {
    if let (Some(item), Some(engine)) = (app.try_state::<AutoReceiveItem>(), app.try_state::<Arc<Engine>>()) {
        let enabled = engine.auto_receive();
        if item.0.is_checked().ok() != Some(enabled) {
            let _ = item.0.set_checked(enabled);
        }
    }
}
