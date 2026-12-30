//! Everything the desktop app does that does not need a window: signing in with a device key,
//! talking to the server, moving files and receiving direct transfers in the background.

mod client;
mod engine;
mod error;
mod identity;
mod media;
mod media_cache;
mod media_proxy;
mod names;
mod receive;
mod server_url;
mod sns;
mod store;
mod update;

pub use client::UploadFile;
pub use engine::{DownloadItem, DownloadTarget, Engine, EngineConfig, EngineHost, ImageData, SavedSnsMedia};
pub use error::{ArielError, Result};
pub use media::{is_document_type, is_media_type, local_media, MediaInfo, MediaResponse, MEDIA_CHUNK_BYTES};
pub use media_proxy::{start as start_media_proxy, LocalFiles};
pub use names::sanitize as sanitize_name;
pub use receive::Transfer;
pub use sns::{error_message as sns_error_message, find_link as find_sns_link, SnsLink, SnsProvider};
pub use store::{
    QuickSendSettings, DEFAULT_QUICK_BROWSER_SAVE_SHORTCUT, DEFAULT_QUICK_BROWSER_SEND_SHORTCUT,
    DEFAULT_QUICK_SAVE_SHORTCUT, DEFAULT_QUICK_SEND_SHORTCUT,
};
pub use update::DesktopRelease;
