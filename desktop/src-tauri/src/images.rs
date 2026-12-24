//! `ariel://localhost/<path>`: pictures and videos for the pages, from the server or from picked files.

use std::{borrow::Cow, sync::Arc};

use ariel_core::{is_media_type, local_media, ArielError, Engine, MediaResponse, UploadFile};
use percent_encoding::percent_decode_str;
use tauri::{http, Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use crate::commands::PickedFiles;

/// Larger pictures show their file card instead of a preview.
const MAX_LOCAL_BYTES: u64 = 200 * 1024 * 1024;

type Response = http::Response<Cow<'static, [u8]>>;

pub fn respond<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    if request.method() == http::Method::OPTIONS {
        responder.respond(build(response(204), Vec::new()));
        return;
    }
    let app = context.app_handle().clone();
    let mut path =
        percent_decode_str(request.uri().path()).decode_utf8_lossy().trim_start_matches('/').to_owned();
    // A query stays part of what is asked for, so that it is checked like the rest.
    if let Some(query) = request.uri().query() {
        path = format!("{path}?{query}");
    }
    let range =
        request.headers().get(http::header::RANGE).and_then(|value| value.to_str().ok()).map(str::to_owned);
    tauri::async_runtime::spawn(async move {
        let found = if let Some(id) = path.strip_prefix("local/") {
            local(app.state::<PickedFiles>().get(id), range.as_deref()).await
        } else {
            let engine = Arc::clone(&app.state::<Arc<Engine>>());
            engine.media(&format!("/{path}"), range.as_deref()).await
        };
        responder.respond(answer(found));
    });
}

/// The pages have another origin than `ariel://`, so their scripts need CORS to read an answer.
fn response(status: u16) -> http::response::Builder {
    http::Response::builder()
        .status(status)
        .header("X-Content-Type-Options", "nosniff")
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, OPTIONS")
        .header("Access-Control-Allow-Headers", "Range")
        .header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length, Content-Type")
}

fn build(builder: http::response::Builder, body: Vec<u8>) -> Response {
    builder.body(body.into()).expect("a valid response")
}

fn answer(found: Result<MediaResponse, ArielError>) -> Response {
    let media = match found {
        Ok(media) if media.status == 416 || is_media_type(&media.media_type) => media,
        Ok(_) => return build(response(404), Vec::new()),
        Err(error) => {
            // A player tries again after trouble on the way or in the server, not after a 404.
            let status = match error.status {
                400..=599 => error.status,
                _ if error.is_network() => 502,
                _ => 404,
            };
            return build(response(status), Vec::new());
        }
    };
    let cache = if media.media_type.starts_with("image/") {
        "private, max-age=3600"
    } else {
        media.cache_control.as_deref().unwrap_or("no-store")
    };
    let mut builder = response(media.status)
        .header("Content-Type", &media.media_type)
        .header("Content-Length", media.bytes.len())
        .header("Cache-Control", cache);
    if let Some(range) = &media.content_range {
        builder = builder.header("Content-Range", range);
    }
    if let Some(ranges) = &media.accept_ranges {
        builder = builder.header("Accept-Ranges", ranges);
    }
    build(builder, media.bytes)
}

async fn local(file: Option<UploadFile>, range: Option<&str>) -> Result<MediaResponse, ArielError> {
    let missing = || ArielError::local("FILE_NOT_FOUND", "파일을 찾을 수 없습니다");
    let file = file.ok_or_else(missing)?;
    if file.mime_type.starts_with("video/") {
        return local_media(&file.path, &file.mime_type, range).await;
    }
    if !file.mime_type.starts_with("image/") || file.size > MAX_LOCAL_BYTES {
        return Err(missing());
    }
    let bytes = tokio::fs::read(&file.path).await.map_err(|_| missing())?;
    Ok(MediaResponse::whole(file.mime_type, bytes))
}
