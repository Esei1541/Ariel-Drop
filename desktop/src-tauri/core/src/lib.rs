//! Everything the desktop app does that does not need a window: signing in with a device key,
//! talking to the server, moving files and receiving direct transfers in the background.

mod client;
mod engine;
mod error;
mod identity;
mod media;
mod names;
mod receive;
mod server_url;
mod store;
mod update;

pub use client::UploadFile;
pub use engine::{DownloadItem, DownloadTarget, Engine, EngineConfig, EngineHost, ImageData};
pub use error::{ArielError, Result};
pub use media::{is_media_type, local_media, MediaResponse, MEDIA_CHUNK_BYTES};
pub use names::sanitize as sanitize_name;
pub use receive::Transfer;
pub use update::DesktopRelease;
