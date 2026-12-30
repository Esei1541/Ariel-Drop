//! Reads the address of the page open in the browser in front, for the shortcuts that send or save its media.

/// Address of the current tab of the browser in front. None without a browser in front, without the
/// permission to look at it, or when it shows no web page.
pub fn read_active_browser_url() -> Option<String> {
    #[cfg(feature = "smoke")]
    if let Some(url) = crate::smoke::take_browser_url() {
        return url.as_deref().and_then(normalize_url);
    }
    normalize_url(&platform::read_address()?)
}

/// Browsers leave out `https://` in their address bar. None for anything that is not a web address.
fn normalize_url(raw: &str) -> Option<String> {
    let address = raw.trim();
    if address.is_empty() || address.chars().any(char::is_whitespace) {
        return None;
    }
    let has_scheme =
        |scheme: &str| address.get(..scheme.len()).is_some_and(|start| start.eq_ignore_ascii_case(scheme));
    if has_scheme("http://") || has_scheme("https://") {
        return Some(address.to_owned());
    }
    // What stands before a colon is a scheme such as `about`, unless a port follows a domain.
    let authority = address.split(['/', '?', '#']).next().unwrap_or_default();
    let (host, port) = authority.split_once(':').map_or((authority, None), |(host, port)| (host, Some(port)));
    let is_domain = host.contains('.')
        && host.split('.').all(|label| {
            !label.is_empty() && label.chars().all(|letter| letter.is_alphanumeric() || letter == '-')
        });
    let is_port =
        port.is_none_or(|port| !port.is_empty() && port.bytes().all(|letter| letter.is_ascii_digit()));
    (is_domain && is_port).then(|| format!("https://{address}"))
}

/// Whether the program at this path is a browser whose address bar can be read.
#[cfg(any(windows, test))]
fn is_browser_program(path: &str) -> bool {
    const BROWSERS: [&str; 11] = [
        "chrome.exe",
        "msedge.exe",
        "brave.exe",
        "whale.exe",
        "vivaldi.exe",
        "opera.exe",
        "arc.exe",
        "firefox.exe",
        "zen.exe",
        "floorp.exe",
        "waterfox.exe",
    ];
    let name = path.rsplit(['\\', '/']).next().unwrap_or_default();
    BROWSERS.iter().any(|browser| name.eq_ignore_ascii_case(browser))
}

/// The value in `"CFBundleIdentifier"="com.example.app"`, as `lsappinfo` prints it.
#[cfg(any(target_os = "macos", test))]
fn bundle_id(answer: &str) -> Option<&str> {
    let (_, value) = answer.trim().split_once('=')?;
    let id = value.trim().trim_matches('"');
    (!id.is_empty()).then_some(id)
}

/// Asks a known browser for the address of its current tab. None for any other app.
#[cfg(any(target_os = "macos", test))]
fn address_script(bundle: &str) -> Option<String> {
    let tab = match bundle {
        "com.google.Chrome"
        | "com.google.Chrome.canary"
        | "com.microsoft.edgemac"
        | "com.brave.Browser"
        | "com.naver.Whale"
        | "com.vivaldi.Vivaldi"
        | "com.operasoftware.Opera"
        | "company.thebrowser.Browser" => "active tab",
        "com.apple.Safari" | "com.apple.SafariTechnologyPreview" => "current tab",
        _ => return None,
    };
    Some(format!(
        "tell application id \"{bundle}\" to if (count of windows) > 0 then get URL of {tab} of front window"
    ))
}

#[cfg(target_os = "windows")]
mod platform {
    use std::{sync::mpsc, thread, time::Duration};

    use windows::{
        core::{Owned, Result, PWSTR},
        Win32::{
            Foundation::HWND,
            System::{
                Com::{
                    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                    COINIT_MULTITHREADED,
                },
                Threading::{
                    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                    PROCESS_QUERY_LIMITED_INFORMATION,
                },
                Variant::VARIANT,
            },
            UI::{
                Accessibility::{
                    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationValuePattern,
                    TreeScope_Subtree, UIA_ControlTypePropertyId, UIA_DocumentControlTypeId,
                    UIA_EditControlTypeId, UIA_IsValuePatternAvailablePropertyId, UIA_ValuePatternId,
                    UIA_CONTROLTYPE_ID,
                },
                WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
            },
        },
    };

    /// A browser that hangs must not hold the shortcut.
    const TIMEOUT: Duration = Duration::from_millis(500);

    pub fn read_address() -> Option<String> {
        // SAFETY: Takes nothing and returns a handle that may be null.
        let window = unsafe { GetForegroundWindow() };
        if window.is_invalid() || !super::is_browser_program(&program_of(window)?) {
            return None;
        }
        // The handle as a number, which may move to another thread.
        let window = window.0 as isize;
        let (sender, receiver) = mpsc::channel();
        thread::Builder::new()
            .name("browser-address".into())
            .spawn(move || {
                let _ = sender.send(address_in(HWND(window as *mut _)));
            })
            .ok()?;
        receiver.recv_timeout(TIMEOUT).ok()?
    }

    /// Path of the program a window belongs to.
    fn program_of(window: HWND) -> Option<String> {
        let mut id = 0;
        let mut path = [0; 1024];
        let mut length = path.len() as u32;
        // SAFETY: The pointers lead to locals that outlive the calls, `length` is the size of `path`,
        // and the process handle is owned here alone.
        unsafe {
            GetWindowThreadProcessId(window, Some(&mut id));
            let process = Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id).ok()?);
            QueryFullProcessImageNameW(*process, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut length)
                .ok()?;
        }
        Some(String::from_utf16_lossy(path.get(..length as usize)?))
    }

    /// COM on this thread, until it goes out of scope.
    struct Com;

    impl Com {
        fn start() -> Result<Self> {
            // SAFETY: Balanced by the call in `drop`, which only follows a success.
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok().map(|()| Self)
        }
    }

    impl Drop for Com {
        fn drop(&mut self) {
            // SAFETY: Balances the successful call in `start` on the same thread.
            unsafe { CoUninitialize() }
        }
    }

    fn address_in(window: HWND) -> Option<String> {
        // Declared first, so that it goes last, after every COM object below.
        let _com = Com::start().ok()?;
        // SAFETY: COM runs on this thread. A window that is gone by now only leads to an error.
        let (automation, root) = unsafe {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
            let root = automation.ElementFromHandle(window).ok()?;
            (automation, root)
        };
        // The address bar comes first. It is missing in full screen, where the page still knows its address.
        [UIA_EditControlTypeId, UIA_DocumentControlTypeId].into_iter().find_map(|kind| {
            let value = first_value(&automation, &root, kind).ok()?;
            super::normalize_url(&value)
        })
    }

    /// Value of the first control of a kind that has one.
    fn first_value(
        automation: &IUIAutomation,
        root: &IUIAutomationElement,
        kind: UIA_CONTROLTYPE_ID,
    ) -> Result<String> {
        // SAFETY: Calls on live COM objects of this thread with values that outlive them.
        unsafe {
            let is_kind =
                automation.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(kind.0))?;
            let has_value = automation
                .CreatePropertyCondition(UIA_IsValuePatternAvailablePropertyId, &VARIANT::from(true))?;
            let condition = automation.CreateAndCondition(&is_kind, &has_value)?;
            let control = root.FindFirst(TreeScope_Subtree, &condition)?;
            let value: IUIAutomationValuePattern = control.GetCurrentPatternAs(UIA_ValuePatternId)?;
            Ok(value.CurrentValue()?.to_string())
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::{
        io::Read,
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };

    const LSAPPINFO_TIMEOUT: Duration = Duration::from_secs(2);
    /// Leaves time to answer the first Automation permission dialog without hanging forever.
    const OSASCRIPT_TIMEOUT: Duration = Duration::from_secs(15);

    /// Never asks `System Events`, which needs a permission of its own.
    pub fn read_address() -> Option<String> {
        let front = run("/usr/bin/lsappinfo", &["front"], LSAPPINFO_TIMEOUT)?;
        let answer = run("/usr/bin/lsappinfo", &["info", "-only", "bundleid", front.trim()], LSAPPINFO_TIMEOUT)?;
        let script = super::address_script(super::bundle_id(&answer)?)?;
        // Fails when the user does not allow it.
        run("/usr/bin/osascript", &["-e", &script], OSASCRIPT_TIMEOUT)
    }

    fn run(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let deadline = Instant::now() + timeout;
        let status = loop {
            match child.try_wait().ok()? {
                Some(status) => break status,
                None if Instant::now() >= deadline => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                None => thread::sleep(Duration::from_millis(25)),
            }
        };
        if !status.success() {
            return None;
        }
        let mut out = Vec::new();
        child.stdout.take()?.read_to_end(&mut out).ok()?;
        Some(String::from_utf8_lossy(&out).into_owned())
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    pub fn read_address() -> Option<String> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_web_addresses_and_adds_a_missing_scheme() {
        for (raw, url) in [
            ("https://x.com/a/status/12", "https://x.com/a/status/12"),
            ("  http://example.com/a?b=c \n", "http://example.com/a?b=c"),
            ("HTTPS://example.com/", "HTTPS://example.com/"),
            ("x.com/a/status/12", "https://x.com/a/status/12"),
            ("www.pixiv.net/artworks/123", "https://www.pixiv.net/artworks/123"),
            ("bsky.app/profile/did:plc:abc/post/3k", "https://bsky.app/profile/did:plc:abc/post/3k"),
            ("reddit.com/r/pics/comments/1abcd/제목/", "https://reddit.com/r/pics/comments/1abcd/제목/"),
            ("redd.it/1abcd", "https://redd.it/1abcd"),
            ("tiktok.com/@some.one/video/7123", "https://tiktok.com/@some.one/video/7123"),
            ("example.com:8443/a", "https://example.com:8443/a"),
            ("example.com", "https://example.com"),
        ] {
            assert_eq!(normalize_url(raw).as_deref(), Some(url), "{raw}");
        }
    }

    #[test]
    fn refuses_what_is_no_web_address() {
        for raw in [
            "",
            "  ",
            "고양이 사진",
            "x.com/a status",
            "검색어",
            "localhost/a",
            "about:blank",
            "about:config?filter=a.b",
            "chrome://settings/a.b",
            "edge://settings",
            "file:///C:/Users/a.html",
            "javascript:alert(1.5)",
            "data:text/html,a.b",
            "view-source:https://example.com/",
            "chrome-extension://abc/page.html",
            "name@example.com",
            "example.com:abc/a",
            ".com",
            "a..b/c",
            "/a.b",
        ] {
            assert_eq!(normalize_url(raw), None, "{raw}");
        }
    }

    #[test]
    fn a_page_without_a_scheme_leads_to_its_post() {
        let link = |raw: &str| ariel_core::find_sns_link(&normalize_url(raw)?).map(|link| link.url);
        assert_eq!(link("x.com/a/status/12").as_deref(), Some("https://x.com/a/status/12"));
        assert_eq!(link("x.com/home"), None);
        assert_eq!(link("example.com/hello"), None);
    }

    #[test]
    fn reads_only_from_known_browsers_on_windows() {
        assert!(is_browser_program(r"C:\Program Files\Google\Chrome\Application\chrome.exe"));
        assert!(is_browser_program(r"C:\Program Files\Mozilla Firefox\FIREFOX.EXE"));
        for path in [r"C:\Windows\explorer.exe", r"C:\chrome.exe\notepad.exe", r"C:\a\notchrome.exe", ""] {
            assert!(!is_browser_program(path), "{path}");
        }
    }

    #[test]
    fn asks_only_known_browsers_on_macos() {
        let safari = bundle_id("\"CFBundleIdentifier\"=\"com.apple.Safari\"\n").unwrap();
        assert_eq!(
            address_script(safari).as_deref(),
            Some("tell application id \"com.apple.Safari\" to if (count of windows) > 0 then get URL of current tab of front window")
        );
        assert_eq!(
            address_script("com.google.Chrome").as_deref(),
            Some("tell application id \"com.google.Chrome\" to if (count of windows) > 0 then get URL of active tab of front window")
        );
        assert_eq!(bundle_id(""), None);
        assert_eq!(bundle_id("\"CFBundleIdentifier\"=\"\""), None);
        for other in ["com.apple.finder", "com.arieldrop.desktop", "[ NULL ]"] {
            assert_eq!(address_script(other), None, "{other}");
        }
    }
}
