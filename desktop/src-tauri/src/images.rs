//! `ariel://localhost/<path>`: pictures for the pages, from the server or from picked files.

use std::{borrow::Cow, sync::Arc};

use ariel_core::{ArielError, Engine, ImageData};
use percent_encoding::percent_decode_str;
use tauri::{http, Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use crate::commands::PickedFiles;

/// Larger pictures show their file card instead of a preview.
const MAX_LOCAL_BYTES: u64 = 200 * 1024 * 1024;

pub fn respond<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    let path =
        percent_decode_str(request.uri().path()).decode_utf8_lossy().trim_start_matches('/').to_owned();
    tauri::async_runtime::spawn(async move {
        let found = if let Some(id) = path.strip_prefix("local/") {
            local(app.state::<PickedFiles>().get(id)).await
        } else {
            let engine = Arc::clone(&app.state::<Arc<Engine>>());
            engine.image(&format!("/{path}")).await
        };
        let response = http::Response::builder().header("X-Content-Type-Options", "nosniff");
        let response: http::Response<Cow<'static, [u8]>> = match found {
            Ok(image) if image.media_type.starts_with("image/") => response
                .header("Content-Type", image.media_type)
                .header("Cache-Control", "private, max-age=3600")
                .body(image.bytes.into()),
            _ => response.status(404).body(Vec::new().into()),
        }
        .expect("a valid response");
        responder.respond(response);
    });
}

async fn local(file: Option<ariel_core::UploadFile>) -> Result<ImageData, ArielError> {
    let missing = || ArielError::local("FILE_NOT_FOUND", "파일을 찾을 수 없습니다");
    let file = file.filter(|file| file.size <= MAX_LOCAL_BYTES).ok_or_else(missing)?;
    let bytes = tokio::fs::read(&file.path).await.map_err(|_| missing())?;
    Ok(ImageData { media_type: file.mime_type, bytes })
}
