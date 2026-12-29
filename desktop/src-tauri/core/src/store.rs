use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum DeviceStatus {
    Unregistered,
    Pending,
    Approved,
    Revoked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Registration {
    pub device_id: String,
    pub name: String,
    pub fingerprint: String,
    pub status: DeviceStatus,
    /// Auto receive setting the server last confirmed.
    #[serde(default)]
    pub synced_auto_receive: Option<bool>,
}

/// A received file on its way from its partial download to its final name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedReceipt {
    pub sha256: String,
    pub partial: PathBuf,
    pub path: PathBuf,
}

pub const DEFAULT_QUICK_SEND_SHORTCUT: &str = "CommandOrControl+Shift+Alt+D";
pub const DEFAULT_QUICK_SAVE_SHORTCUT: &str = "CommandOrControl+Shift+Alt+S";

fn default_quick_send_shortcut() -> String {
    DEFAULT_QUICK_SEND_SHORTCUT.to_owned()
}

fn default_quick_save_shortcut() -> String {
    DEFAULT_QUICK_SAVE_SHORTCUT.to_owned()
}

/// Global shortcut settings for sending clipboard items or saving copied SNS media.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickSendSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_quick_send_shortcut")]
    pub shortcut: String,
    #[serde(default = "default_quick_save_shortcut")]
    pub save_shortcut: String,
    #[serde(default)]
    pub target_device_id: Option<String>,
    #[serde(default)]
    pub target_device_name: Option<String>,
}

impl Default for QuickSendSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            shortcut: default_quick_send_shortcut(),
            save_shortcut: default_quick_save_shortcut(),
            target_device_id: None,
            target_device_name: None,
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Saved {
    pub server_url: String,
    pub device_name: Option<String>,
    pub registrations: BTreeMap<String, Registration>,
    pub auto_receive: bool,
    /// None means the ArielDrop folder in Downloads.
    pub save_folder: Option<PathBuf>,
    /// Where the last shared file was downloaded to.
    pub download_folder: Option<PathBuf>,
    /// Unfinished downloads of shared files, which a crash leaves behind in any folder.
    pub partial_downloads: BTreeSet<PathBuf>,
    /// Files already saved of transfers the server still holds, by transfer and file id.
    pub receipts: BTreeMap<String, BTreeMap<String, SavedReceipt>>,
    /// Global shortcut clipboard direct transfer settings.
    pub quick_send: QuickSendSettings,
}

impl Saved {
    pub fn load(path: &Path) -> Self {
        let Ok(text) = fs::read(path) else { return Self::default() };
        serde_json::from_slice(&text).unwrap_or_else(|_| {
            // Keep the unreadable file for a look instead of overwriting it.
            let _ = fs::rename(path, path.with_extension("broken"));
            Self::default()
        })
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        write_private(path, &serde_json::to_vec_pretty(self).map_err(io::Error::other)?)
    }

    pub fn registration(&self) -> Option<&Registration> {
        self.registrations.get(&self.server_url)
    }

    pub fn registration_mut(&mut self) -> Option<&mut Registration> {
        self.registrations.get_mut(&self.server_url)
    }
}

/// Replaces a file in one step, readable by its owner only.
pub fn write_private(path: &Path, content: &[u8]) -> io::Result<()> {
    let dir = path.parent().ok_or_else(|| io::Error::other("no parent folder"))?;
    fs::create_dir_all(dir)?;
    let temp = path.with_extension("tmp");
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temp)?;
    file.write_all(content)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temp, path)
}
