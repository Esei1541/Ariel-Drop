//! Everything the desktop app does that does not need a window: signing in with a device key,
//! talking to the server, moving files and receiving direct transfers in the background.

mod client;
mod engine;
mod error;
mod identity;
mod names;
mod receive;
mod server_url;
mod store;
mod update;

pub use client::UploadFile;
pub use engine::{Engine, EngineConfig, EngineHost, ImageData, SavedFile};
pub use error::{ArielError, Result};
pub use receive::Transfer;
pub use update::DesktopRelease;
