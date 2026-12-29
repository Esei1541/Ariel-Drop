use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use bytes::{Bytes, BytesMut};
use futures_util::{Stream, StreamExt};
use reqwest::{header, multipart, redirect, Client, Method, RequestBuilder, Response, StatusCode, Url};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncWriteExt, BufWriter},
};

use crate::{
    identity::{hex, sha256_hex, DeviceKey, EMPTY_BODY_SHA256, UNSIGNED_PAYLOAD},
    media::{self, MediaResponse, MEDIA_CHUNK_BYTES},
    sns, ArielError, Result,
};

const CHUNK_BYTES: usize = 256 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const DOCUMENT_TIMEOUT: Duration = Duration::from_secs(150);
/// Longer than the two minutes that the server gives the media of a post.
const SNS_EXTRACT_TIMEOUT: Duration = Duration::from_secs(150);

pub(crate) const SNS_EXTRACT_PATH: &str = "/api/v1/sns/extract";

pub type OnProgress = Arc<dyn Fn(u64, u64) + Send + Sync>;

/// A file on this computer picked for sending.
#[derive(Debug, Clone)]
pub struct UploadFile {
    pub path: PathBuf,
    pub name: String,
    pub mime_type: String,
    pub size: u64,
}

/// Clients with connections of their own, so that trouble with one kind of request leaves the others
/// alone.
#[derive(Clone)]
pub struct Api {
    json: Client,
    /// Waits longer than the server is ever silent on the event stream, which is 25 seconds.
    events: Client,
    download: Client,
    /// Waits for the server to encode the part of a video that a player jumped to.
    media: Client,
    /// Waits for the server to make a PDF of a document, for which it takes up to two minutes.
    document: Client,
    /// No read timeout: the answer to an upload only comes after the last byte.
    upload: Client,
}

/// One registered device on one server.
#[derive(Clone)]
pub struct Session {
    pub api: Api,
    pub base: String,
    pub device_id: String,
    pub key: Arc<DeviceKey>,
}

impl Api {
    pub fn new(user_agent: &str) -> Self {
        let builder = || {
            Client::builder()
                .user_agent(user_agent)
                .connect_timeout(Duration::from_secs(10))
                .redirect(redirect::Policy::none())
                // A connection dies without a word when the computer changes its network.
                .tcp_keepalive(Duration::from_secs(10))
                .http2_keep_alive_interval(Duration::from_secs(10))
                .http2_keep_alive_timeout(Duration::from_secs(5))
        };
        let watched = || builder().http2_keep_alive_while_idle(true);
        Self {
            json: watched().timeout(Duration::from_secs(30)).build().expect("a client builds"),
            events: watched().read_timeout(Duration::from_secs(35)).build().expect("a client builds"),
            download: watched().read_timeout(Duration::from_secs(15)).build().expect("a client builds"),
            media: watched().read_timeout(Duration::from_secs(75)).build().expect("a client builds"),
            document: watched().read_timeout(DOCUMENT_TIMEOUT).build().expect("a client builds"),
            upload: builder().build().expect("a client builds"),
        }
    }

    /// Whether the address answers as the listener that serves apps.
    pub async fn probe(&self, base: &str) -> bool {
        let Ok(response) =
            self.json.get(format!("{base}/healthz")).timeout(Duration::from_secs(5)).send().await
        else {
            return false;
        };
        let Ok(health) = read_json(response).await else { return false };
        health["ok"] == true && health["listener"] == "external"
    }

    pub async fn register(&self, base: &str, name: &str, model: &str, public_key: &str) -> Result<Value> {
        let request = self
            .json
            .post(format!("{base}/api/v1/devices/register"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(json!({ "name": name, "model": model, "publicKey": public_key }).to_string());
        read_json(request.send().await?).await
    }
}

impl Session {
    fn signed(
        &self,
        client: &Client,
        method: Method,
        path: &str,
        body_sha256: &str,
    ) -> Result<RequestBuilder> {
        let url = Url::parse(&format!("{}{path}", self.base))
            .map_err(|_| ArielError::local("INVALID_URL", "서버 주소를 확인하세요"))?;
        let target = match url.query() {
            Some(query) => format!("{}?{query}", url.path()),
            None => url.path().to_owned(),
        };
        let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let nonce = uuid::Uuid::new_v4().to_string();
        let signature = self.key.sign(method.as_str(), &target, timestamp, &nonce, body_sha256);
        Ok(client
            .request(method, url)
            .header("X-Device-Id", &self.device_id)
            .header("X-Timestamp", timestamp)
            .header("X-Nonce", nonce)
            .header("X-Signature", signature))
    }

    pub async fn json(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value> {
        let request = match body {
            Some(body) => {
                let text = body.to_string();
                self.signed(&self.api.json, method, path, &sha256_hex(text.as_bytes()))?
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(text)
            }
            None => self.signed(&self.api.json, method, path, EMPTY_BODY_SHA256)?,
        };
        if path == SNS_EXTRACT_PATH {
            let request = request.timeout(SNS_EXTRACT_TIMEOUT);
            return read_json(send_patiently(request, SNS_EXTRACT_TIMEOUT, sns::timed_out).await?).await;
        }
        read_json(request.send().await?).await
    }

    /// A small binary answer such as a thumbnail, with its media type.
    pub async fn bytes(&self, path: &str) -> Result<(String, Bytes)> {
        let response =
            check(self.signed(&self.api.download, Method::GET, path, EMPTY_BODY_SHA256)?.send().await?)
                .await?;
        let media_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_owned();
        Ok((media_type, response.bytes().await?))
    }

    /// A picture, or a part of a video, for a page. An original video never comes in more than
    /// [`MEDIA_CHUNK_BYTES`] at once, whatever `range` asks for.
    pub async fn media(&self, path: &str, range: Option<&str>) -> Result<MediaResponse> {
        let asked = range.and_then(media::capped_range);
        let stream = path.ends_with("/video/stream");
        let sent = asked.clone().or_else(|| stream.then(media::first_chunk));
        let mut response = self.media_answer(path, sent.as_deref()).await?;
        // A download can be a video too, which only shows once its headers are here.
        let too_large = response.content_length().is_some_and(|length| length > MEDIA_CHUNK_BYTES);
        if sent.is_none() && too_large && comes_in_pieces(path, &content_type(&response)) {
            response = self.media_answer(path, Some(&media::first_chunk())).await?;
        }
        let mut answer = read_media(path, response).await?;
        if asked.is_none() {
            answer.make_whole();
        }
        Ok(answer)
    }

    async fn media_answer(&self, path: &str, range: Option<&str>) -> Result<Response> {
        let client = if path.contains("/video/") { &self.api.media } else { &self.api.download };
        let mut request = self.signed(client, Method::GET, path, EMPTY_BODY_SHA256)?;
        if let Some(range) = range {
            request = request.header(header::RANGE, range);
        }
        let response = request.send().await?;
        // A player needs to hear how long the file is when it asked for something beyond it.
        if response.status() == StatusCode::RANGE_NOT_SATISFIABLE {
            return Ok(response);
        }
        check(response).await
    }

    /// A part of what the document viewer shows of a stored file, which is a PDF or a text.
    pub async fn document(&self, path: &str, range: Option<&str>) -> Result<MediaResponse> {
        let range = range.and_then(media::capped_range).unwrap_or_else(media::first_chunk);
        let request = self
            .signed(&self.api.document, Method::GET, path, EMPTY_BODY_SHA256)?
            .header(header::RANGE, range);
        let response = send_document(request).await?;
        let response = match response.status() {
            StatusCode::RANGE_NOT_SATISFIABLE => response,
            _ => check(response).await?,
        };
        read_media(path, response).await
    }

    /// Has the server open a stored document with its password, and saves the PDF.
    pub async fn unlock_document(&self, path: &str, password: &str, target: &Path) -> Result<()> {
        let body = json!({ "password": password }).to_string();
        let path = format!("{path}/unlock");
        let request = self
            .signed(&self.api.document, Method::POST, &path, &sha256_hex(body.as_bytes()))?
            .header(header::CONTENT_TYPE, "application/json")
            .body(body);
        save(check(send_document(request).await?).await?, target).await
    }

    /// Has the server make a PDF of a file on this computer, which it does not keep, and saves that.
    pub async fn convert_document(
        &self,
        file: &UploadFile,
        password: Option<&str>,
        target: &Path,
    ) -> Result<()> {
        let mut form = multipart::Form::new().percent_encode_noop();
        if let Some(password) = password {
            form = form.text("password", password.to_owned());
        }
        let meter = Arc::new(Meter::new(file.size, Arc::new(|_, _| {})));
        form = form.part("file", file_part(file, meter).await?);
        let request = self
            .signed(&self.api.document, Method::POST, "/api/v1/documents/convert", UNSIGNED_PAYLOAD)?
            .multipart(form);
        save(check(send_document(request).await?).await?, target).await
    }

    /// Sends text fields, then the files straight from disk.
    pub async fn upload_with_method(
        &self,
        method: Method,
        path: &str,
        fields: &[(&'static str, String)],
        files: &[UploadFile],
        on_progress: OnProgress,
    ) -> Result<Value> {
        let total = files.iter().map(|file| file.size).sum();
        let meter = Arc::new(Meter::new(total, on_progress));
        let mut form = multipart::Form::new().percent_encode_noop();
        for (name, value) in fields {
            form = form.text(*name, value.clone());
        }
        for file in files {
            form = form.part("files", file_part(file, meter.clone()).await?);
        }
        let request = self.signed(&self.api.upload, method, path, UNSIGNED_PAYLOAD)?.multipart(form);
        match request.send().await {
            Ok(response) => read_json(response).await,
            Err(_) if meter.source_failed() => {
                Err(ArielError::local("INVALID_FILE", "선택한 파일을 읽을 수 없습니다"))
            }
            Err(error) => Err(error.into()),
        }
    }

    /// Streams an answer into `target` and returns its SHA-256 and size.
    pub async fn download(
        &self,
        path: &str,
        target: &Path,
        on_progress: OnProgress,
    ) -> Result<(String, u64)> {
        let response =
            check(self.signed(&self.api.download, Method::GET, path, EMPTY_BODY_SHA256)?.send().await?)
                .await?;
        let expected = response.content_length();
        let meter = Meter::new(expected.unwrap_or(0), on_progress);
        let mut file = BufWriter::with_capacity(CHUNK_BYTES, File::create(target).await.map_err(disk_error)?);
        let mut hash = Sha256::new();
        let mut size = 0u64;
        let mut body = response.bytes_stream();
        while let Some(chunk) = body.next().await {
            let chunk = chunk?;
            hash.update(&chunk);
            file.write_all(&chunk).await.map_err(disk_error)?;
            size += chunk.len() as u64;
            meter.add(chunk.len() as u64);
        }
        file.flush().await.map_err(disk_error)?;
        file.get_ref().sync_all().await.map_err(disk_error)?;
        if expected.is_some_and(|expected| expected != size) {
            return Err(ArielError::network());
        }
        Ok((hex(&hash.finalize()), size))
    }

    /// Opens the event stream. Each item means "something about direct transfers changed".
    pub async fn events(&self) -> Result<impl Stream<Item = Result<()>> + Unpin> {
        let path = "/api/v1/direct-transfers/events";
        let response = check(
            self.signed(&self.api.events, Method::GET, path, EMPTY_BODY_SHA256)?
                .header(header::ACCEPT, "text/event-stream")
                .send()
                .await?,
        )
        .await?;
        let mut line = Vec::new();
        Ok(response.bytes_stream().flat_map(move |chunk| {
            let mut items = Vec::new();
            match chunk {
                Err(_) => items.push(Err(ArielError::network())),
                Ok(chunk) => {
                    for byte in chunk {
                        if byte != b'\n' {
                            // Only the event name matters, so long data lines are not kept.
                            if line.len() < 64 {
                                line.push(byte);
                            }
                            continue;
                        }
                        if line.trim_ascii_end() == b"event: direct_transfer" {
                            items.push(Ok(()));
                        }
                        line.clear();
                    }
                }
            }
            futures_util::stream::iter(items)
        }))
    }
}

/// A server that is still at work after all that time has not gone away. A connection
/// that broke also ends in a timeout, but much sooner.
async fn send_document(request: RequestBuilder) -> Result<Response> {
    let late = || ArielError::local("DOCUMENT_TIMEOUT", "문서를 여는 데 시간이 너무 오래 걸립니다");
    send_patiently(request, DOCUMENT_TIMEOUT, late).await
}

async fn send_patiently(
    request: RequestBuilder,
    limit: Duration,
    late: impl FnOnce() -> ArielError,
) -> Result<Response> {
    let asked = Instant::now();
    request.send().await.map_err(|error| {
        if error.is_timeout() && asked.elapsed() >= limit {
            return late();
        }
        error.into()
    })
}

async fn file_part(file: &UploadFile, meter: Arc<Meter>) -> Result<multipart::Part> {
    let source = FileSource::new(file, meter).await?;
    let body = reqwest::Body::wrap_stream(source.into_stream());
    multipart::Part::stream_with_length(body, file.size)
        .file_name(file.name.clone())
        .mime_str(&file.mime_type)
        .map_err(|_| ArielError::local("INVALID_FILE", "선택한 파일을 읽을 수 없습니다"))
}

/// Writes an answer to a new file, and leaves none behind when that fails.
async fn save(response: Response, target: &Path) -> Result<()> {
    let written = async {
        let mut file = BufWriter::with_capacity(CHUNK_BYTES, File::create(target).await.map_err(disk_error)?);
        let mut body = response.bytes_stream();
        while let Some(chunk) = body.next().await {
            file.write_all(&chunk?).await.map_err(disk_error)?;
        }
        file.flush().await.map_err(disk_error)
    };
    let result = written.await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(target).await;
    }
    result
}

fn header_text(response: &Response, name: header::HeaderName) -> Option<String> {
    response.headers().get(name).and_then(|value| value.to_str().ok()).map(str::to_owned)
}

fn content_type(response: &Response) -> String {
    header_text(response, header::CONTENT_TYPE).unwrap_or_else(|| "application/octet-stream".into())
}

/// Whether this is an original video, of which only a piece may be held. A part of an HLS stream is
/// small and has to arrive as a whole.
fn comes_in_pieces(path: &str, media_type: &str) -> bool {
    !path.contains("/video/hls/")
        && (path.ends_with("/video/stream")
            || path.ends_with("/document")
            || media::essence(media_type).starts_with("video/"))
}

async fn read_media(path: &str, response: Response) -> Result<MediaResponse> {
    let mut answer = MediaResponse {
        status: response.status().as_u16(),
        media_type: content_type(&response),
        content_range: header_text(&response, header::CONTENT_RANGE),
        accept_ranges: header_text(&response, header::ACCEPT_RANGES),
        cache_control: header_text(&response, header::CACHE_CONTROL),
        bytes: Vec::new(),
    };
    if response.status() == StatusCode::RANGE_NOT_SATISFIABLE {
        return Ok(answer);
    }
    // Refused before the body is read, which could be of any size.
    let fits = if path.ends_with("/document") { media::is_document_type } else { media::is_media_type };
    if !fits(&answer.media_type) {
        return Err(ArielError::local("UNSUPPORTED_MEDIA", "미리 볼 수 없는 파일입니다"));
    }
    let limit = if comes_in_pieces(path, &answer.media_type) { MEDIA_CHUNK_BYTES } else { u64::MAX };
    let too_large = || ArielError::local("MEDIA_TOO_LARGE", "미리 볼 수 없는 파일입니다");
    let length = response.content_length().unwrap_or(0);
    if length > limit {
        return Err(too_large());
    }
    answer.bytes.reserve(length.min(MEDIA_CHUNK_BYTES) as usize);
    let mut body = response.bytes_stream();
    while let Some(chunk) = body.next().await {
        let chunk = chunk?;
        if (answer.bytes.len() + chunk.len()) as u64 > limit {
            return Err(too_large());
        }
        answer.bytes.extend_from_slice(&chunk);
    }
    Ok(answer)
}

pub fn disk_error(_: std::io::Error) -> ArielError {
    ArielError::local("DISK_ERROR", "저장 위치에 접근할 수 없습니다")
}

async fn check(response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body: Value = serde_json::from_slice(&response.bytes().await.unwrap_or_default()).unwrap_or_default();
    let code =
        body["error"]["code"].as_str().map_or_else(|| format!("HTTP_{}", status.as_u16()), str::to_owned);
    let details = body["error"].get("details").cloned();
    let provider = details.as_ref().and_then(|details| details["provider"].as_str());
    let message = sns::error_message(&code, provider.and_then(sns::SnsProvider::from_id));
    let error = ArielError { details, ..ArielError::http(status.as_u16(), code) };
    Err(match message {
        Some(message) => ArielError { message, ..error },
        None => error,
    })
}

async fn read_json(response: Response) -> Result<Value> {
    let response = check(response).await?;
    let status = response.status().as_u16();
    let body = response.bytes().await?;
    serde_json::from_slice(&body).map_err(|_| ArielError::http(status, "INVALID_RESPONSE"))
}

/// Adds up moved bytes and reports them at most every [`PROGRESS_INTERVAL`].
struct Meter {
    total: u64,
    moved: AtomicU64,
    last: std::sync::Mutex<Option<Instant>>,
    failed: std::sync::atomic::AtomicBool,
    report: OnProgress,
}

impl Meter {
    fn new(total: u64, report: OnProgress) -> Self {
        Self { total, moved: AtomicU64::new(0), last: Default::default(), failed: Default::default(), report }
    }

    fn add(&self, bytes: u64) {
        let moved = self.moved.fetch_add(bytes, Ordering::Relaxed) + bytes;
        let mut last = self.last.lock().unwrap();
        // An answer of unknown length has a total of 0.
        let finished = self.total > 0 && moved >= self.total;
        if finished || last.is_none_or(|at| at.elapsed() >= PROGRESS_INTERVAL) {
            *last = Some(Instant::now());
            drop(last);
            (self.report)(moved, self.total);
        }
    }

    fn source_failed(&self) -> bool {
        self.failed.load(Ordering::Relaxed)
    }
}

/// One file of an upload. It is opened when its turn comes: a Mac app may only keep some 250 open.
struct FileSource {
    open: Option<File>,
    remaining: u64,
    expected: UploadFile,
    modified: Option<SystemTime>,
    meter: Arc<Meter>,
}

impl FileSource {
    async fn new(expected: &UploadFile, meter: Arc<Meter>) -> Result<Self> {
        let metadata = tokio::fs::metadata(&expected.path).await.ok();
        match metadata.filter(|found| found.is_file() && found.len() == expected.size) {
            Some(found) => Ok(Self {
                open: None,
                remaining: expected.size,
                expected: expected.clone(),
                modified: found.modified().ok(),
                meter,
            }),
            None => Err(ArielError::local("INVALID_FILE", "선택한 파일을 읽을 수 없습니다")),
        }
    }

    async fn next(&mut self) -> std::io::Result<Bytes> {
        let file = match &mut self.open {
            Some(file) => file,
            closed => closed.insert(File::open(&self.expected.path).await?),
        };
        let mut chunk = BytesMut::zeroed(CHUNK_BYTES.min(self.remaining.try_into().unwrap_or(CHUNK_BYTES)));
        file.read_exact(&mut chunk).await?;
        self.remaining -= chunk.len() as u64;
        if self.remaining == 0 {
            self.open = None;
            // Failing here leaves the body unfinished, so the server drops the upload instead of
            // keeping a mix of the old and the new content.
            let now = tokio::fs::metadata(&self.expected.path).await?;
            if now.len() != self.expected.size || now.modified().ok() != self.modified {
                return Err(std::io::Error::other("the file changed while it was sent"));
            }
        }
        self.meter.add(chunk.len() as u64);
        Ok(chunk.freeze())
    }

    fn into_stream(self) -> impl Stream<Item = std::io::Result<Bytes>> {
        futures_util::stream::try_unfold(self, |mut source| async move {
            if source.remaining == 0 {
                if source.expected.size == 0 {
                    // Nothing to count, but this still tells that the content started to go out.
                    source.meter.add(0);
                }
                return Ok(None);
            }
            match source.next().await {
                Ok(chunk) => Ok(Some((chunk, source))),
                Err(error) => {
                    source.meter.failed.store(true, Ordering::Relaxed);
                    Err(error)
                }
            }
        })
    }
}
