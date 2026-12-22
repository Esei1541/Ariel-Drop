use std::{io, path::Path, process::Command};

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

/// Opens the file manager with the file selected.
#[cfg(windows)]
pub fn show_in_folder(file: &Path) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    // Explorer wants the quotes around the path only, and reports a failure even when it worked.
    Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", file.display())).spawn().map(drop)
}

#[cfg(target_os = "macos")]
pub fn show_in_folder(file: &Path) -> io::Result<()> {
    Command::new("open").arg("-R").arg(file).status().map(drop)
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn show_in_folder(file: &Path) -> io::Result<()> {
    open_folder(file.parent().unwrap_or(file))
}

pub fn open_folder(folder: &Path) -> io::Result<()> {
    let program = if cfg!(windows) {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(program).arg(folder).spawn().map(drop)
}
