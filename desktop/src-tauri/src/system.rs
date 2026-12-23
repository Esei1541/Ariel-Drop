#[cfg(target_os = "macos")]
pub const UPDATE_TARGET: &str = "darwin-aarch64";
#[cfg(not(target_os = "macos"))]
pub const UPDATE_TARGET: &str = "windows-x86_64";

pub fn computer_name() -> String {
    whoami::devicename().ok().filter(|name| !name.trim().is_empty()).unwrap_or_else(|| "PC".into())
}

/// `macOS 26` or `Windows 11`.
#[cfg(any(windows, target_os = "macos"))]
pub fn os_name() -> String {
    let info = os_info::get();
    let os_info::Version::Semantic(major, _, build) = info.version() else {
        return if cfg!(windows) { "Windows" } else { "macOS" }.into();
    };
    if cfg!(target_os = "macos") {
        format!("macOS {major}")
    } else {
        // Windows 11 still calls itself version 10.
        format!("Windows {}", if *build >= 22000 { 11 } else { *major })
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn os_name() -> String {
    "Linux".into()
}
