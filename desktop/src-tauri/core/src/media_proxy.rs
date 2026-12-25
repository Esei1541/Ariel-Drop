//! `http://127.0.0.1:<port>/m/<token>/...`: the same videos as `ariel://`, for players that only stream
//! well over HTTP. Other programs of this computer can connect too, so every address carries a secret
//! that only the pages of the app know.

use std::{io, net::Ipv4Addr, sync::Arc, time::Duration};

use rand_core::RngCore;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

use crate::{
    engine::{is_media_path, is_plain},
    identity::hex,
    media::{is_video, local_info, local_media, page_cache_control, MediaInfo, MediaResponse},
    ArielError, Engine, Result, UploadFile,
};

const MAX_HEAD_BYTES: usize = 16 * 1024;
const WRITE_BYTES: usize = 64 * 1024;
/// How long a connection may take for its next request, or stay open without one.
const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// How long a player may leave a piece untouched, for example while it is paused.
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
/// How long a client gets to read the last answer before its connection is gone.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(1);

/// Finds a file the user picked by the id its page knows.
pub type LocalFiles = Box<dyn Fn(&str) -> Option<UploadFile> + Send + Sync>;

struct Proxy {
    engine: Arc<Engine>,
    local: LocalFiles,
    token: String,
}

/// Serves until the app ends and returns the address that goes before `/api/v1/...` and `/local/<id>`.
/// Has to run inside a Tokio runtime.
pub async fn start(engine: Arc<Engine>, local: LocalFiles) -> io::Result<String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let mut secret = [0u8; 32];
    rand_core::OsRng.try_fill_bytes(&mut secret).map_err(io::Error::other)?;
    let token = hex(&secret);
    let base = format!("http://{}/m/{token}", listener.local_addr()?);
    let proxy = Arc::new(Proxy { engine, local, token });
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let proxy = proxy.clone();
                    // Players hang up all the time, which is nothing to report.
                    tokio::spawn(async move { proxy.serve(stream).await });
                }
                // Out of file handles, for example. Trying again at once would only spin.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    });
    Ok(base)
}

#[derive(Debug, PartialEq, Eq)]
struct Request {
    method: String,
    target: String,
    range: Option<String>,
    /// Whether the connection ends with the answer.
    close: bool,
}

/// Reads the head of a request. None for anything that is not HTTP/1.
fn parse_request(head: &[u8]) -> Option<Request> {
    let mut lines = std::str::from_utf8(head).ok()?.split("\r\n");
    let mut line = lines.next()?.split(' ');
    let (method, target, version) = (line.next()?, line.next()?, line.next()?);
    if line.next().is_some() || method.is_empty() || !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return None;
    }
    let mut request =
        Request { method: method.into(), target: target.into(), range: None, close: version == "HTTP/1.0" };
    for line in lines.filter(|line| !line.is_empty()) {
        let (name, value) = line.split_once(':')?;
        let value = value.trim();
        match name.to_ascii_lowercase().as_str() {
            "range" => request.range = Some(value.to_owned()),
            "connection" => {
                request.close |= value.split(',').any(|option| option.trim().eq_ignore_ascii_case("close"));
            }
            // No request here has a body. What follows one that does cannot be told from it.
            "content-length" => request.close |= value != "0",
            "transfer-encoding" => request.close = true,
            _ => {}
        }
    }
    Some(request)
}

/// Compares in the same time wherever the first difference is.
fn same_secret(given: &str, secret: &str) -> bool {
    let difference =
        given.bytes().zip(secret.bytes()).fold(0, |all, (a, b)| std::hint::black_box(all | (a ^ b)));
    given.len() == secret.len() && difference == 0
}

struct Answer {
    status: u16,
    /// Header lines beyond those every answer has, each with its line end.
    headers: String,
    length: u64,
    body: Vec<u8>,
}

impl Answer {
    fn empty(status: u16) -> Self {
        Self { status, headers: String::new(), length: 0, body: Vec::new() }
    }

    /// What a player gets to see of an error. It tries again after trouble on the way or in the server,
    /// not after a 404.
    fn error(error: &ArielError) -> Self {
        Self::empty(match error.status {
            400..=599 => error.status,
            _ if error.is_network() => 502,
            _ => 404,
        })
    }

    fn media(media: MediaResponse) -> Self {
        let mut headers = format!(
            "Content-Type: {}\r\nCache-Control: {}\r\n",
            media.media_type,
            page_cache_control(&media.media_type, None)
        );
        if let Some(range) = &media.content_range {
            headers += &format!("Content-Range: {range}\r\n");
        }
        if let Some(ranges) = &media.accept_ranges {
            headers += &format!("Accept-Ranges: {ranges}\r\n");
        }
        Self { status: media.status, headers, length: media.bytes.len() as u64, body: media.bytes }
    }

    fn info(info: &MediaInfo) -> Self {
        let cache = page_cache_control(&info.media_type, None);
        let mut headers = format!("Content-Type: {}\r\nCache-Control: {cache}\r\n", info.media_type);
        if info.accept_ranges {
            headers += "Accept-Ranges: bytes\r\n";
        }
        Self { status: 200, headers, length: info.size, body: Vec::new() }
    }

    fn head(&self, close: bool) -> String {
        let reason = match self.status {
            200 => "OK",
            204 => "No Content",
            206 => "Partial Content",
            400 => "Bad Request",
            404 => "Not Found",
            405 => "Method Not Allowed",
            416 => "Range Not Satisfiable",
            431 => "Request Header Fields Too Large",
            502 => "Bad Gateway",
            _ => "Error",
        };
        // A 204 has no length, not even one of 0.
        let length =
            if self.status == 204 { String::new() } else { format!("Content-Length: {}\r\n", self.length) };
        format!(
            "HTTP/1.1 {} {reason}\r\n{}{length}\
             X-Content-Type-Options: nosniff\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
             Access-Control-Allow-Headers: Range\r\n\
             Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length, Content-Type\r\n\
             Connection: {}\r\n\r\n",
            self.status,
            self.headers,
            if close { "close" } else { "keep-alive" },
        )
    }
}

/// What an address leads to.
#[derive(Debug, PartialEq, Eq)]
enum Target<'a> {
    Server(&'a str),
    Local(&'a str),
}

impl Proxy {
    /// Nothing is decoded: an address made by the pages has nothing to decode.
    fn target<'a>(&self, address: &'a str) -> Option<Target<'a>> {
        let (token, _) = address.strip_prefix("/m/")?.split_once('/')?;
        if !same_secret(token, &self.token) {
            return None;
        }
        let path = &address["/m/".len() + token.len()..];
        match path.strip_prefix("/local/") {
            Some(id) => is_plain(id).then_some(Target::Local(id)),
            None => is_media_path(path).then_some(Target::Server(path)),
        }
    }

    /// Answers one request after the other until either side is done.
    async fn serve(&self, mut stream: TcpStream) -> io::Result<()> {
        stream.set_nodelay(true)?;
        let mut unread = Vec::new();
        loop {
            let Ok(read) = timeout(READ_TIMEOUT, read_head(&mut stream, &mut unread)).await else {
                return Ok(());
            };
            let request = match read? {
                Head::Closed => return Ok(()),
                Head::TooLarge => Err(431),
                Head::Complete(head) => parse_request(&head).ok_or(400),
            };
            let (answer, close) = match &request {
                Ok(request) => (self.answer(request).await, request.close),
                Err(status) => (Answer::empty(*status), true),
            };
            write(&mut stream, answer.head(close).as_bytes()).await?;
            if request.is_ok_and(|request| request.method != "HEAD") {
                for part in answer.body.chunks(WRITE_BYTES) {
                    write(&mut stream, part).await?;
                }
            }
            if close {
                return finish(stream).await;
            }
        }
    }

    async fn answer(&self, request: &Request) -> Answer {
        let Some(target) = self.target(&request.target) else { return Answer::empty(404) };
        let answer = match request.method.as_str() {
            "GET" => self.media(target, request.range.as_deref()).await.map(Answer::media),
            "HEAD" => self.info(target).await.map(|info| Answer::info(&info)),
            "OPTIONS" => Ok(Answer::empty(204)),
            _ => Ok(Answer { headers: "Allow: GET, HEAD, OPTIONS\r\n".into(), ..Answer::empty(405) }),
        };
        answer.unwrap_or_else(|error| Answer::error(&error))
    }

    async fn media(&self, target: Target<'_>, range: Option<&str>) -> Result<MediaResponse> {
        match target {
            Target::Server(path) => self.engine.media(path, range).await,
            Target::Local(id) => {
                let file = self.picked(id)?;
                local_media(&file.path, &file.mime_type, range).await
            }
        }
    }

    async fn info(&self, target: Target<'_>) -> Result<MediaInfo> {
        match target {
            Target::Server(path) => self.engine.media_info(path).await,
            Target::Local(id) => {
                let file = self.picked(id)?;
                local_info(&file.path, &file.mime_type).await
            }
        }
    }

    fn picked(&self, id: &str) -> Result<UploadFile> {
        (self.local)(id)
            .filter(|file| is_video(&file.mime_type))
            .ok_or_else(|| ArielError::local("FILE_NOT_FOUND", "파일을 찾을 수 없습니다"))
    }
}

enum Head {
    Complete(Vec<u8>),
    TooLarge,
    Closed,
}

/// Takes the next head off the connection. `unread` keeps what came after it.
async fn read_head(stream: &mut TcpStream, unread: &mut Vec<u8>) -> io::Result<Head> {
    let mut seen = 0;
    loop {
        // The end may have come in two reads.
        let from = usize::saturating_sub(seen, 3);
        if let Some(at) = unread[from..].windows(4).position(|end| end == b"\r\n\r\n") {
            let rest = unread.split_off(from + at + 4);
            let head = std::mem::replace(unread, rest);
            return Ok(if head.len() > MAX_HEAD_BYTES { Head::TooLarge } else { Head::Complete(head) });
        }
        if unread.len() >= MAX_HEAD_BYTES {
            return Ok(Head::TooLarge);
        }
        seen = unread.len();
        if stream.read_buf(unread).await? == 0 {
            return Ok(Head::Closed);
        }
    }
}

async fn write(stream: &mut TcpStream, bytes: &[u8]) -> io::Result<()> {
    timeout(WRITE_TIMEOUT, stream.write_all(bytes)).await?
}

/// Closes in an orderly way: with something left unread, the client could lose the answer.
async fn finish(mut stream: TcpStream) -> io::Result<()> {
    stream.shutdown().await?;
    let mut rest = [0; 4096];
    let drain = async { while matches!(stream.read(&mut rest).await, Ok(read) if read > 0) {} };
    let _ = timeout(CLOSE_TIMEOUT, drain).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_requests_of_players() {
        let parse = |head: &str| parse_request(head.as_bytes());
        let request = parse("GET /m/x HTTP/1.1\r\nHost: a\r\nRANGE:  bytes=0-1 \r\n\r\n").unwrap();
        assert_eq!((request.method.as_str(), request.target.as_str()), ("GET", "/m/x"));
        assert_eq!((request.range.as_deref(), request.close), (Some("bytes=0-1"), false));
        for closing in [
            "HEAD / HTTP/1.1\r\nConnection: Keep-Alive, Close\r\n\r\n",
            "GET / HTTP/1.0\r\n\r\n",
            "POST / HTTP/1.1\r\nContent-Length: 5\r\n\r\n",
            "POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n",
        ] {
            assert!(parse(closing).unwrap().close, "{closing}");
        }
        assert!(
            !parse("GET / HTTP/1.1\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n").unwrap().close
        );
        for broken in ["\r\n\r\n", "GET /\r\n\r\n", "GET / x HTTP/1.1\r\n\r\n", "GET / HTTP/2\r\n\r\n"] {
            assert_eq!(parse(broken), None, "{broken}");
        }
        assert_eq!(parse("GET / HTTP/1.1\r\nno colon\r\n\r\n"), None);
        assert_eq!(parse_request(b"GET /\xff HTTP/1.1\r\n\r\n"), None);
    }

    #[test]
    fn compares_whole_secrets() {
        assert!(same_secret("abcd", "abcd"));
        for wrong in ["", "abc", "abcde", "abce", "bbcd"] {
            assert!(!same_secret(wrong, "abcd"), "{wrong}");
        }
    }
}
