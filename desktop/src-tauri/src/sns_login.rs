//! The login page of X or Pixiv in a window of its own. The cookies of the login go straight from there
//! to the server. The pages of this app only learn that it worked.
//!
//! The window shows a page from the internet, so it gets nothing of this app: no capability names it,
//! `commands::handler` turns its calls down and so does `ariel://`.

use std::{sync::Arc, time::Duration};

use ariel_core::{ArielError, Engine, Result};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::window;

const POLL: Duration = Duration::from_millis(1000);

struct Provider {
    id: &'static str,
    name: &'static str,
    page: &'static str,
    /// Addresses whose cookies hold the login. WebKit on macOS only gives those of exactly this host, and
    /// Pixiv sets its cookie for the whole domain.
    hosts: &'static [&'static str],
}

const PROVIDERS: [Provider; 2] = [
    Provider {
        id: "x",
        name: "X",
        page: "https://x.com/i/flow/login",
        hosts: &["https://x.com/", "https://twitter.com/"],
    },
    Provider {
        id: "pixiv",
        name: "Pixiv",
        page: "https://accounts.pixiv.net/login",
        hosts: &["https://www.pixiv.net/", "https://pixiv.net/"],
    },
];

/// What the page of the app gets to know.
#[derive(Serialize)]
pub struct Outcome {
    cancelled: bool,
    /// State of all logins on the server.
    sessions: Option<Value>,
}

const CANCELLED: Outcome = Outcome { cancelled: true, sessions: None };

/// Opens the login page and waits until the user is logged in or closes the window.
pub async fn open(app: &AppHandle, engine: &Arc<Engine>, provider: &str) -> Result<Outcome> {
    let provider = PROVIDERS
        .iter()
        .find(|known| known.id == provider)
        .ok_or_else(|| ArielError::local("FORBIDDEN", "요청을 처리하지 못했습니다"))?;
    let label = format!("sns-login-{}", provider.id);
    if let Some(open) = app.get_webview_window(&label) {
        // The call that opened it still waits.
        let _ = open.unminimize();
        let _ = open.set_focus();
        return Ok(CANCELLED);
    }
    let (page, hosts) = addresses(provider);
    let failed = |error: tauri::Error| {
        eprintln!("could not open the login window: {error}");
        ArielError::local("SYSTEM_ERROR", "로그인 창을 열지 못했습니다")
    };
    WebviewWindowBuilder::new(app, &label, WebviewUrl::External(page))
        .title(format!("{} 로그인 - ArielDrop", provider.name))
        .inner_size(520.0, 720.0)
        .min_inner_size(400.0, 560.0)
        .center()
        // Starts without the cookies of an earlier login and leaves none on this computer.
        .incognito(true)
        .on_navigation(|url| is_web_address(url))
        .build()
        .map_err(failed)?;

    let mut before = None;
    let (window, session) = loop {
        tokio::time::sleep(POLL).await;
        let Some(window) = app.get_webview_window(&label) else { return Ok(CANCELLED) };
        let (looked_at, hosts, id) = (window.clone(), hosts.clone(), provider.id);
        let look = move || hosts.into_iter().find_map(|host| session_of(id, &cookies(&looked_at, host)));
        let found = tauri::async_runtime::spawn_blocking(look).await.ok().flatten();
        // The services replace some values while the login goes on, so they have to stay for a moment.
        if found.is_some() && found == before {
            break (window, found.expect("a session"));
        }
        before = found;
    };
    let _ = window.set_title("세션을 확인해 저장하고 있어요...");
    let path = format!("/api/v1/sns/sessions/{}", provider.id);
    let saved = engine.request("PUT", &path, Some(session.0)).await;
    let _ = window.close();
    let sessions = saved?;
    // The page that asked may be gone by now.
    let _ = app.emit_to(window::LABEL, "sns-sessions", &sessions);
    Ok(Outcome { cancelled: false, sessions: Some(sessions) })
}

fn addresses(provider: &Provider) -> (Url, Vec<Url>) {
    let parse = |address: &str| Url::parse(address).expect("a valid address");
    #[cfg(feature = "smoke")]
    if let Ok(base) = std::env::var("ARIEL_SMOKE_SNS_LOGIN") {
        return (parse(&format!("{base}/{}", provider.id)), vec![parse(&base)]);
    }
    (parse(provider.page), provider.hosts.iter().map(|host| parse(host)).collect())
}

/// Keeps the window on the web, away from the addresses of this app and of files.
fn is_web_address(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "about" | "blob" | "data")
        || (cfg!(feature = "smoke") && url.scheme() == "http")
}

fn cookies(window: &WebviewWindow, host: Url) -> Vec<(String, String)> {
    let found = window.cookies_for_url(host).unwrap_or_default();
    found.iter().map(|cookie| (cookie.name().to_owned(), cookie.value().to_owned())).collect()
}

/// Body for the server. Has no `Debug`, so that it cannot end up in a log.
#[derive(PartialEq)]
struct Session(Value);

/// The login that these cookies make up, if they already do.
fn session_of(provider: &str, cookies: &[(String, String)]) -> Option<Session> {
    let value = |name: &str| {
        cookies
            .iter()
            .find(|(found, value)| found == name && !value.is_empty())
            .map(|(_, value)| value.as_str())
    };
    let body = match provider {
        "x" => {
            // `u=123`, which is mostly escaped.
            let user = value("twid").map(|twid| twid.trim_matches('"').replace("%3D", "="));
            let user = user.as_deref().and_then(|twid| twid.strip_prefix("u=")).filter(|id| is_number(id));
            json!({
                "authToken": value("auth_token")?,
                "ct0": value("ct0")?,
                "accountHint": user.map(|id| format!("user_{id}")),
            })
        }
        "pixiv" => {
            let session = value("PHPSESSID")?;
            // Visitors have this cookie as well. Only after a login the id of the user comes first.
            let (user, _) =
                session.split_once('_').filter(|(user, rest)| is_number(user) && !rest.is_empty())?;
            json!({ "phpSessId": session, "accountHint": format!("user_{user}") })
        }
        _ => return None,
    };
    Some(Session(body))
}

fn is_number(text: &str) -> bool {
    (1..=20).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(provider: &str, cookies: &[(&str, &str)]) -> Option<Value> {
        let cookies: Vec<_> = cookies.iter().map(|(name, value)| ((*name).into(), (*value).into())).collect();
        session_of(provider, &cookies).map(|session| session.0)
    }

    #[test]
    fn waits_for_both_cookies_of_x() {
        assert_eq!(session("x", &[("ct0", "csrf")]), None);
        assert_eq!(session("x", &[("auth_token", "token"), ("ct0", "")]), None);
        assert_eq!(
            session("x", &[("auth_token", "token"), ("ct0", "csrf"), ("twid", "u%3D12")]),
            Some(json!({ "authToken": "token", "ct0": "csrf", "accountHint": "user_12" }))
        );
        let without_user =
            session("x", &[("auth_token", "token"), ("ct0", "csrf"), ("twid", "odd")]).unwrap();
        assert_eq!(without_user["accountHint"], Value::Null);
    }

    #[test]
    fn takes_no_visitor_of_pixiv_for_a_user() {
        for visitor in ["", "a1b2c3d4e5", "abc_def", "12_"] {
            assert_eq!(session("pixiv", &[("PHPSESSID", visitor)]), None, "{visitor}");
        }
        assert_eq!(
            session("pixiv", &[("PHPSESSID", "123_abc")]),
            Some(json!({ "phpSessId": "123_abc", "accountHint": "user_123" }))
        );
    }

    #[test]
    fn stays_on_the_web() {
        let allowed = |address: &str| is_web_address(&Url::parse(address).unwrap());
        assert!(allowed("https://accounts.pixiv.net/login"));
        for address in ["ariel://localhost/local/1", "tauri://localhost", "file:///etc/passwd"] {
            assert!(!allowed(address), "{address}");
        }
    }
}
