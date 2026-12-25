//! What `ariel://` and the local proxy hand to pictures and players. Videos go in pieces, so that a large one is never
//! held in memory as a whole.

use std::{io::SeekFrom, path::Path};

use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt},
};

use crate::{ArielError, Result};

/// The most of a video that one answer carries.
pub const MEDIA_CHUNK_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaResponse {
    /// 200, 206 or 416.
    pub status: u16,
    pub media_type: String,
    pub content_range: Option<String>,
    pub accept_ranges: Option<String>,
    pub cache_control: Option<String>,
    pub bytes: Vec<u8>,
}

impl MediaResponse {
    pub fn whole(media_type: String, bytes: Vec<u8>) -> Self {
        Self { status: 200, media_type, content_range: None, accept_ranges: None, cache_control: None, bytes }
    }

    /// What a page may keep of this. Pictures never change under their address.
    pub fn page_cache_control(&self) -> &str {
        page_cache_control(&self.media_type, self.cache_control.as_deref())
    }

    /// A piece that turned out to be everything becomes a plain answer, for whoever asked for no range.
    pub(crate) fn make_whole(&mut self) {
        let size = self.bytes.len();
        let everything = size.checked_sub(1).map(|last| format!("bytes 0-{last}/{size}"));
        if self.status == 206 && self.content_range == everything {
            self.status = 200;
            self.content_range = None;
        }
    }
}

pub(crate) fn page_cache_control<'a>(media_type: &str, given: Option<&'a str>) -> &'a str {
    if media_type.starts_with("image/") {
        "private, max-age=3600"
    } else {
        given.unwrap_or("no-store")
    }
}

/// What is known of a file without its content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaInfo {
    pub size: u64,
    pub media_type: String,
    pub cache_control: Option<String>,
    pub accept_ranges: bool,
}

impl MediaInfo {
    /// What an answer tells about the whole file, also when it carries a part of it.
    pub(crate) fn of(answer: &MediaResponse) -> Self {
        let total = answer.content_range.as_deref().and_then(|range| range.rsplit_once('/')?.1.parse().ok());
        Self {
            size: total.unwrap_or(answer.bytes.len() as u64),
            media_type: answer.media_type.clone(),
            cache_control: answer.cache_control.clone(),
            accept_ranges: answer.accept_ranges.as_deref() == Some("bytes"),
        }
    }

    /// The bytes from the first to the last of `piece`, or the whole file without one.
    pub(crate) fn answer(&self, piece: Option<(u64, u64)>, bytes: Vec<u8>) -> MediaResponse {
        MediaResponse {
            status: if piece.is_some() { 206 } else { 200 },
            media_type: self.media_type.clone(),
            content_range: piece.map(|(first, last)| format!("bytes {first}-{last}/{}", self.size)),
            accept_ranges: Some("bytes".into()),
            cache_control: self.cache_control.clone(),
            bytes,
        }
    }

    /// The answer when nothing of the file was asked for.
    pub(crate) fn beyond(&self) -> MediaResponse {
        MediaResponse {
            status: 416,
            content_range: Some(format!("bytes */{}", self.size)),
            cache_control: Some("no-store".into()),
            ..self.answer(None, Vec::new())
        }
    }
}

/// `text/plain` of `Text/Plain; charset=utf-8`.
pub(crate) fn essence(media_type: &str) -> String {
    media_type.split(';').next().unwrap_or_default().trim().to_ascii_lowercase()
}

pub(crate) fn is_video(media_type: &str) -> bool {
    essence(media_type).starts_with("video/")
}

/// Whether pages may get content of this type.
pub fn is_media_type(media_type: &str) -> bool {
    let essence = essence(media_type);
    essence.starts_with("image/")
        || essence.starts_with("video/")
        || matches!(essence.as_str(), "application/vnd.apple.mpegurl" | "application/x-mpegurl")
}

/// Whether the document viewer may get content of this type.
pub fn is_document_type(media_type: &str) -> bool {
    matches!(essence(media_type).as_str(), "application/pdf" | "text/plain")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ByteRange {
    /// `bytes=a-b` or `bytes=a-`.
    From(u64, Option<u64>),
    /// `bytes=-n`.
    Last(u64),
}

/// One range of a `Range` header. None for anything else, which is then ignored as HTTP allows.
pub(crate) fn parse_range(header: &str) -> Option<ByteRange> {
    let (unit, range) = header.trim().split_once('=')?;
    let (first, last) = range.trim().split_once('-')?;
    let number = |text: &str| {
        let digits = !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
        // More digits than fit still mean "far beyond the end".
        digits.then(|| text.parse().unwrap_or(u64::MAX))
    };
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    match (first, last) {
        ("", last) => Some(ByteRange::Last(number(last)?)),
        (first, "") => Some(ByteRange::From(number(first)?, None)),
        (first, last) => {
            let (first, last) = (number(first)?, number(last)?);
            (first <= last).then_some(ByteRange::From(first, Some(last)))
        }
    }
}

/// The `Range` to ask the server for: what was asked, but no more than one piece of it.
pub(crate) fn capped_range(header: &str) -> Option<String> {
    Some(match parse_range(header)? {
        ByteRange::From(first, last) => {
            let end = first.saturating_add(MEDIA_CHUNK_BYTES - 1);
            format!("bytes={first}-{}", last.map_or(end, |last| last.min(end)))
        }
        ByteRange::Last(count) => format!("bytes=-{}", count.min(MEDIA_CHUNK_BYTES)),
    })
}

pub(crate) fn first_chunk() -> String {
    format!("bytes=0-{}", MEDIA_CHUNK_BYTES - 1)
}

/// First and last byte to answer with from a file of `size`. None when nothing of it was asked for.
pub(crate) fn piece(range: ByteRange, size: u64) -> Option<(u64, u64)> {
    let (first, last) = match range {
        ByteRange::From(first, last) => (first, last.unwrap_or(u64::MAX)),
        ByteRange::Last(0) => return None,
        ByteRange::Last(count) => (size.saturating_sub(count.min(MEDIA_CHUNK_BYTES)), u64::MAX),
    };
    (first < size).then(|| (first, last.min(size - 1).min(first.saturating_add(MEDIA_CHUNK_BYTES - 1))))
}

/// What a `HEAD` request learns about a video on this computer.
pub(crate) async fn local_info(path: &Path, media_type: &str) -> Result<MediaInfo> {
    let found = tokio::fs::metadata(path).await.ok().filter(std::fs::Metadata::is_file);
    let found = found.ok_or_else(|| ArielError::local("FILE_NOT_FOUND", "파일을 찾을 수 없습니다"))?;
    Ok(MediaInfo {
        size: found.len(),
        media_type: media_type.to_owned(),
        cache_control: Some("no-store".into()),
        accept_ranges: true,
    })
}

/// Answers for a video on this computer the way the server does for one of its own.
pub async fn local_media(path: &Path, media_type: &str, range: Option<&str>) -> Result<MediaResponse> {
    let missing = |_| ArielError::local("FILE_NOT_FOUND", "파일을 찾을 수 없습니다");
    let mut file = File::open(path).await.map_err(missing)?;
    let size = file.metadata().await.map_err(missing)?.len();
    let asked = range.and_then(parse_range);
    let mut response = MediaResponse {
        accept_ranges: Some("bytes".into()),
        cache_control: Some("no-store".into()),
        ..MediaResponse::whole(media_type.to_owned(), Vec::new())
    };
    let (first, length) = match asked {
        // A small file needs no pieces.
        None if size <= MEDIA_CHUNK_BYTES => (0, size),
        _ => {
            let Some((first, last)) = piece(asked.unwrap_or(ByteRange::From(0, None)), size) else {
                response.status = 416;
                response.content_range = Some(format!("bytes */{size}"));
                return Ok(response);
            };
            response.status = 206;
            response.content_range = Some(format!("bytes {first}-{last}/{size}"));
            (first, last - first + 1)
        }
    };
    file.seek(SeekFrom::Start(first)).await.map_err(missing)?;
    response.bytes.reserve_exact(length as usize);
    file.take(length).read_to_end(&mut response.bytes).await.map_err(missing)?;
    // The file got shorter meanwhile, so the answer would not be what its headers say.
    if response.bytes.len() as u64 != length {
        return Err(ArielError::local("FILE_NOT_FOUND", "파일을 찾을 수 없습니다"));
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHUNK: u64 = MEDIA_CHUNK_BYTES;

    #[test]
    fn asks_for_at_most_one_piece() {
        let capped = |header: &str| capped_range(header);
        let is = |header: &str, sent: String| assert_eq!(capped(header), Some(sent), "{header}");
        is("bytes=0-", format!("bytes=0-{}", CHUNK - 1));
        is("bytes=100-", format!("bytes=100-{}", CHUNK + 99));
        is("bytes=0-1", "bytes=0-1".into());
        is(" Bytes=5-9 ", "bytes=5-9".into());
        is("bytes=10-99999999999", format!("bytes=10-{}", CHUNK + 9));
        is("bytes=-500", "bytes=-500".into());
        is("bytes=-99999999999", format!("bytes=-{CHUNK}"));
        is("bytes=99999999999999999999999-", format!("bytes={0}-{0}", u64::MAX));
        for ignored in ["", "bytes=", "bytes=-", "bytes=9-5", "bytes=+1-", "bytes=0-1,4-5", "items=0-1"] {
            assert_eq!(capped(ignored), None, "{ignored}");
        }
        assert_eq!(first_chunk(), format!("bytes=0-{}", CHUNK - 1));
    }

    #[tokio::test]
    async fn hands_out_a_local_video_in_pieces() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("video.mp4");
        let content: Vec<u8> = (0..CHUNK * 2 + 10).map(|i| (i % 251) as u8).collect();
        std::fs::write(&path, &content).unwrap();
        let size = content.len() as u64;
        let get = |range: Option<&'static str>| {
            let path = path.clone();
            async move { local_media(&path, "video/mp4", range).await.unwrap() }
        };
        let expect = |answer: MediaResponse, first: u64, last: u64| {
            assert_eq!(answer.status, 206);
            assert_eq!(answer.content_range, Some(format!("bytes {first}-{last}/{size}")));
            assert_eq!(answer.accept_ranges.as_deref(), Some("bytes"));
            assert!(answer.bytes == content[first as usize..=last as usize]);
        };
        expect(get(None).await, 0, CHUNK - 1);
        expect(get(Some("bytes=0-")).await, 0, CHUNK - 1);
        expect(get(Some("bytes=5-9")).await, 5, 9);
        expect(get(Some("bytes=8388608-")).await, 8_388_608, size - 1);
        expect(get(Some("bytes=-4")).await, size - 4, size - 1);
        expect(get(Some("bytes=-99999999")).await, size - CHUNK, size - 1);

        let beyond = get(Some("bytes=999999999-")).await;
        assert_eq!((beyond.status, beyond.bytes.len()), (416, 0));
        assert_eq!(beyond.content_range, Some(format!("bytes */{size}")));

        std::fs::write(&path, b"short").unwrap();
        let short = get(None).await;
        assert_eq!((short.status, short.content_range, short.bytes), (200, None, b"short".to_vec()));
        std::fs::write(&path, b"").unwrap();
        assert_eq!(get(None).await.status, 200);
        assert_eq!(get(Some("bytes=0-")).await.status, 416);
        assert!(local_media(&dir.path().join("gone.mp4"), "video/mp4", None).await.is_err());
    }

    #[test]
    fn lets_only_pictures_and_videos_through() {
        for allowed in [
            "image/png",
            "video/mp4",
            "video/mp2t",
            "application/vnd.apple.mpegurl; charset=utf-8",
            "Application/X-MpegURL",
        ] {
            assert!(is_media_type(allowed), "{allowed}");
        }
        for refused in ["text/html", "application/json", "application/octet-stream", ""] {
            assert!(!is_media_type(refused), "{refused}");
        }
        assert!(!is_media_type("application/pdf") && !is_media_type("text/plain"));
        assert!(is_document_type("application/pdf") && is_document_type("text/plain; charset=utf-8"));
        assert!(!is_document_type("text/html") && !is_document_type("image/png"));
    }
}
