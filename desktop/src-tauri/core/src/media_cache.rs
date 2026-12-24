//! Keeps the parts of videos that a player is busy with. Players ask for the same few megabytes in
//! thousands of small ranges, and each of them would be a signed request to the server otherwise.
//!
//! Only original videos are kept. Playlists of a stream grow while the server encodes, so they never
//! come near this cache.

use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

use bytes::Bytes;
use tokio::sync::watch;

use crate::{
    media::{self, ByteRange, MediaInfo, MediaResponse, MEDIA_CHUNK_BYTES},
    ArielError, Result,
};

/// 64 MiB of blocks.
const MAX_BLOCKS: usize = 16;
const MAX_FILES: usize = 128;
/// How long nothing is loaded ahead after that failed, as every small range would try it again.
const AHEAD_PAUSE: Duration = Duration::from_secs(5);

/// Where missing blocks come from.
pub(crate) trait Source: Clone + Send + Sync + 'static {
    fn fetch(&self, path: &str, range: Option<&str>) -> impl Future<Output = Result<MediaResponse>> + Send;
}

/// A file on a server.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct FileKey {
    server: Arc<str>,
    path: Arc<str>,
}

/// One [`MEDIA_CHUNK_BYTES`] of a file, counted from its start.
type BlockKey = (FileKey, u64);

/// What came of loading a block.
#[derive(Debug, Clone)]
enum Loaded {
    Block(MediaInfo, Bytes),
    /// The file ends before the block. Holds the 416 of the server.
    Beyond(MediaResponse),
    /// The file is a picture, which is not for this cache.
    NotVideo,
}

type Outcome = Result<Loaded>;
/// Holds None until the block is there.
type Loading = watch::Receiver<Option<Outcome>>;

/// The entries used last, newest at the end. Few enough to look through.
struct Recent<K, V> {
    limit: usize,
    entries: Vec<(K, V)>,
}

impl<K: PartialEq, V> Recent<K, V> {
    fn new(limit: usize) -> Self {
        Self { limit, entries: Vec::with_capacity(limit) }
    }

    fn contains(&self, key: &K) -> bool {
        self.entries.iter().any(|(found, _)| found == key)
    }

    fn get(&mut self, key: &K) -> Option<&V> {
        let at = self.entries.iter().position(|(found, _)| found == key)?;
        self.entries[at..].rotate_left(1);
        self.entries.last().map(|(_, value)| value)
    }

    fn insert(&mut self, key: K, value: V) {
        self.entries.retain(|(found, _)| *found != key);
        if self.entries.len() == self.limit {
            self.entries.remove(0);
        }
        self.entries.push((key, value));
    }
}

struct State {
    blocks: Recent<BlockKey, Bytes>,
    files: Recent<FileKey, MediaInfo>,
    loading: HashMap<BlockKey, Loading>,
    ahead_failed: Option<Instant>,
}

impl State {
    /// Takes in what the server said about a file. Its blocks are worthless once its size changed.
    fn learn(&mut self, file: &FileKey, info: &MediaInfo) {
        if self.files.get(file).is_some_and(|known| known.size != info.size) {
            self.blocks.entries.retain(|((owner, _), _)| owner != file);
        }
        self.files.insert(file.clone(), info.clone());
    }
}

#[derive(Clone)]
pub(crate) struct MediaCache(Arc<Mutex<State>>);

/// Takes a block off the list of those under way, also when its task dies.
struct Unlist {
    cache: MediaCache,
    key: BlockKey,
}

impl Drop for Unlist {
    fn drop(&mut self) {
        self.cache.lock().loading.remove(&self.key);
    }
}

/// Whether this may be an original video. Of a download only the answer tells.
fn may_be_video(path: &str) -> bool {
    path.ends_with("/video/stream") || path.ends_with("/download")
}

fn unusable() -> ArielError {
    ArielError::http(502, "INVALID_RESPONSE")
}

impl MediaCache {
    pub fn new() -> Self {
        Self(Arc::new(Mutex::new(State {
            blocks: Recent::new(MAX_BLOCKS),
            files: Recent::new(MAX_FILES),
            loading: HashMap::new(),
            ahead_failed: None,
        })))
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Answers like the server does, asking it only for blocks that are not here.
    pub async fn media<S: Source>(
        &self,
        source: &S,
        server: &str,
        path: &str,
        range: Option<&str>,
    ) -> Result<MediaResponse> {
        if !may_be_video(path) {
            return source.fetch(path, range).await;
        }
        let file = FileKey { server: server.into(), path: path.into() };
        let asked = range.and_then(media::parse_range);
        let known = self.lock().files.get(&file).cloned();
        let info = match known {
            Some(info) => info,
            // Without a range this may as well be a picture, which has to arrive as a whole.
            None if asked.is_none() && path.ends_with("/download") => {
                let answer = source.fetch(path, range).await?;
                self.keep(&file, &answer);
                return Ok(answer);
            }
            None => {
                let index = match asked {
                    Some(ByteRange::From(first, _)) => first / MEDIA_CHUNK_BYTES,
                    // Where the last bytes are only shows once the size is known.
                    Some(ByteRange::Last(_)) | None => 0,
                };
                match self.block(source, &file, index).await? {
                    Loaded::Block(info, _) => info,
                    Loaded::Beyond(answer) => return Ok(answer),
                    Loaded::NotVideo => return source.fetch(path, range).await,
                }
            }
        };

        let whole = asked.is_none() && info.size <= MEDIA_CHUNK_BYTES;
        if whole && info.size == 0 {
            return Ok(info.answer(None, Vec::new()));
        }
        let Some((first, last)) = media::piece(asked.unwrap_or(ByteRange::From(0, None)), info.size) else {
            return Ok(info.beyond());
        };
        let indexes = first / MEDIA_CHUNK_BYTES..=last / MEDIA_CHUNK_BYTES;
        // Both start before the first is waited for.
        let blocks: Vec<_> = indexes.clone().map(|index| self.block(source, &file, index)).collect();
        let mut bytes = Vec::with_capacity((last - first + 1) as usize);
        for (index, block) in indexes.clone().zip(blocks) {
            let (found, block) = match block.await? {
                Loaded::Block(found, block) => (found, block),
                Loaded::Beyond(answer) => return Ok(answer),
                Loaded::NotVideo => return Err(unusable()),
            };
            // The file was replaced meanwhile, so the parts would not fit together.
            if found.size != info.size {
                return Err(unusable());
            }
            let start = index * MEDIA_CHUNK_BYTES;
            let from = first.saturating_sub(start) as usize;
            let to = (last - start + 1).min(MEDIA_CHUNK_BYTES) as usize;
            bytes.extend_from_slice(block.get(from..to).ok_or_else(unusable)?);
        }
        self.load_ahead(source, &file, indexes.end() + 1, info.size);
        Ok(info.answer(if whole { None } else { Some((first, last)) }, bytes))
    }

    /// What a `HEAD` request asks for. Loads the first block when the file is not known yet, as a player
    /// goes on with that one.
    pub async fn info<S: Source>(&self, source: &S, server: &str, path: &str) -> Result<MediaInfo> {
        if may_be_video(path) {
            let file = FileKey { server: server.into(), path: path.into() };
            let known = self.lock().files.get(&file).cloned();
            if let Some(info) = known {
                return Ok(info);
            }
            match self.block(source, &file, 0).await? {
                Loaded::Block(info, _) => return Ok(info),
                Loaded::Beyond(_) => return Err(ArielError::http(416, "RANGE_NOT_SATISFIABLE")),
                Loaded::NotVideo => {}
            }
        }
        Ok(MediaInfo::of(&source.fetch(path, None).await?))
    }

    /// Keeps an answer that turned out to hold the first block of a video.
    fn keep(&self, file: &FileKey, answer: &MediaResponse) {
        let info = MediaInfo { accept_ranges: true, ..MediaInfo::of(answer) };
        let complete = match answer.status {
            200 => true,
            206 => answer.content_range.as_deref().is_some_and(|range| range.starts_with("bytes 0-")),
            _ => false,
        };
        let expected = info.size.min(MEDIA_CHUNK_BYTES);
        if complete
            && expected > 0
            && media::is_video(&info.media_type)
            && answer.bytes.len() as u64 == expected
        {
            let mut state = self.lock();
            state.learn(file, &info);
            state.blocks.insert((file.clone(), 0), Bytes::copy_from_slice(&answer.bytes));
        }
    }

    /// One block, from here or from the server. The loading has started when this returns, and goes on
    /// when nobody waits for the result any more.
    fn block<S: Source>(
        &self,
        source: &S,
        file: &FileKey,
        index: u64,
    ) -> impl Future<Output = Outcome> + Send + 'static {
        let key = (file.clone(), index);
        let mut state = self.lock();
        let info = state.files.get(file).cloned();
        let here = info.and_then(|info| Some(Loaded::Block(info, state.blocks.get(&key)?.clone())));
        let loading = match &here {
            Some(_) => None,
            None => Some(match state.loading.get(&key).cloned() {
                Some(loading) => loading,
                None => self.load(&mut state, source, key, false),
            }),
        };
        async move {
            let mut loading = match (here, loading) {
                (Some(block), _) => return Ok(block),
                (None, Some(loading)) => loading,
                (None, None) => return Err(unusable()),
            };
            // Fails when the task died without a result.
            let outcome = loading.wait_for(Option::is_some).await.map_err(|_| ArielError::network())?;
            outcome.clone().unwrap_or_else(|| Err(ArielError::network()))
        }
    }

    /// Starts to load a block that nobody loads yet.
    fn load<S: Source>(&self, state: &mut State, source: &S, key: BlockKey, ahead: bool) -> Loading {
        let (done, loading) = watch::channel(None);
        state.loading.insert(key.clone(), loading.clone());
        let source = source.clone();
        let unlist = Unlist { cache: self.clone(), key: key.clone() };
        tokio::spawn(async move {
            let outcome = load_block(&source, &key.0.path, key.1).await;
            {
                let mut state = unlist.cache.lock();
                if let Ok(Loaded::Block(info, bytes)) = &outcome {
                    state.learn(&key.0, info);
                    state.blocks.insert(key, bytes.clone());
                } else if ahead {
                    state.ahead_failed = Some(Instant::now());
                }
            }
            // Whoever comes from here on finds the block, or asks the server again after an error.
            drop(unlist);
            done.send_replace(Some(outcome));
        });
        loading
    }

    /// Gets the block a player will want next, and no more than that one.
    fn load_ahead<S: Source>(&self, source: &S, file: &FileKey, index: u64, size: u64) {
        let key = (file.clone(), index);
        let mut state = self.lock();
        let paused = state.ahead_failed.is_some_and(|at| at.elapsed() < AHEAD_PAUSE);
        if index * MEDIA_CHUNK_BYTES < size
            && !paused
            && !state.blocks.contains(&key)
            && !state.loading.contains_key(&key)
        {
            self.load(&mut state, source, key, true);
        }
    }
}

/// Asks the server for a whole block. A server may hand out less at once than it was asked for.
async fn load_block<S: Source>(source: &S, path: &str, index: u64) -> Outcome {
    let start = index.saturating_mul(MEDIA_CHUNK_BYTES);
    let mut end = start.saturating_add(MEDIA_CHUNK_BYTES - 1);
    let mut block: Option<(MediaInfo, Vec<u8>)> = None;
    loop {
        let first = start + block.as_ref().map_or(0, |(_, bytes)| bytes.len() as u64);
        let mut answer = source.fetch(path, Some(&format!("bytes={first}-{end}"))).await?;
        if answer.status == 416 {
            return if block.is_none() { Ok(Loaded::Beyond(answer)) } else { Err(unusable()) };
        }
        if !path.ends_with("/video/stream") && !media::is_video(&answer.media_type) {
            return Ok(Loaded::NotVideo);
        }
        let info = MediaInfo { accept_ranges: true, ..MediaInfo::of(&answer) };
        if answer.status == 200 {
            // The server knows no ranges and sent all of a small file.
            return match (block, index) {
                (None, 0) => Ok(Loaded::Block(info, answer.bytes.into())),
                (None, _) => Ok(Loaded::Beyond(info.beyond())),
                (Some(_), _) => Err(unusable()),
            };
        }
        let last = first + (answer.bytes.len() as u64).checked_sub(1).ok_or_else(unusable)?;
        end = end.min(info.size.saturating_sub(1));
        let sent = format!("bytes {first}-{last}/{}", info.size);
        if last > end || answer.content_range.as_deref().map(str::trim) != Some(&sent) {
            return Err(unusable());
        }
        let (info, bytes) = match block.take() {
            None => (info, answer.bytes),
            Some((known, _)) if known.size != info.size => return Err(unusable()),
            Some((known, mut bytes)) => {
                bytes.append(&mut answer.bytes);
                (known, bytes)
            }
        };
        if last == end {
            return Ok(Loaded::Block(info, bytes.into()));
        }
        block = Some((info, bytes));
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use tokio::sync::Semaphore;

    use super::*;

    const CHUNK: u64 = MEDIA_CHUNK_BYTES;
    const STREAM: &str = "/api/v1/files/f/video/stream";
    const DOWNLOAD: &str = "/api/v1/files/f/download";

    /// Answers like the backend and writes down what it was asked for.
    #[derive(Clone)]
    struct Server {
        content: Arc<Vec<u8>>,
        media_type: &'static str,
        /// The most it hands out at once.
        most: u64,
        requests: Arc<Mutex<Vec<String>>>,
        /// Holds back the answers while it has no permits.
        gate: Arc<Semaphore>,
        failing: Arc<AtomicBool>,
    }

    impl Server {
        fn new(size: u64) -> Self {
            Self {
                content: Arc::new((0..size).map(|i| (i % 251) as u8).collect()),
                media_type: "video/mp4",
                most: CHUNK,
                requests: Arc::default(),
                gate: Arc::new(Semaphore::new(Semaphore::MAX_PERMITS)),
                failing: Arc::default(),
            }
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }

        /// The ranges of the blocks with these numbers.
        fn blocks(&self, indexes: &[u64]) -> Vec<String> {
            indexes.iter().map(|i| format!("{STREAM} bytes={}-{}", i * CHUNK, (i + 1) * CHUNK - 1)).collect()
        }

        fn info(&self) -> MediaInfo {
            MediaInfo {
                size: self.content.len() as u64,
                media_type: self.media_type.into(),
                cache_control: Some("private".into()),
                accept_ranges: true,
            }
        }
    }

    impl Source for Server {
        async fn fetch(&self, path: &str, range: Option<&str>) -> Result<MediaResponse> {
            self.requests.lock().unwrap().push(format!("{path} {}", range.unwrap_or("-")));
            self.gate.acquire().await.unwrap().forget();
            if self.failing.load(Ordering::Relaxed) {
                return Err(ArielError::network());
            }
            let info = self.info();
            let Some(range) = range.and_then(media::parse_range) else {
                return Ok(info.answer(None, self.content.to_vec()));
            };
            let Some((first, last)) = media::piece(range, info.size) else { return Ok(info.beyond()) };
            let last = last.min(first + self.most - 1);
            Ok(info.answer(Some((first, last)), self.content[first as usize..=last as usize].to_vec()))
        }
    }

    async fn get(cache: &MediaCache, server: &Server, range: Option<&str>) -> MediaResponse {
        cache.media(server, "s", STREAM, range).await.unwrap()
    }

    #[track_caller]
    fn assert_piece(server: &Server, answer: &MediaResponse, first: u64, last: u64) {
        assert_eq!(answer.status, 206);
        assert_eq!(answer.content_range, Some(format!("bytes {first}-{last}/{}", server.content.len())));
        assert!(answer.bytes == server.content[first as usize..=last as usize]);
    }

    /// Lets the loads that nobody waits for come to an end.
    async fn settle(cache: &MediaCache) {
        while !cache.lock().loading.is_empty() {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    }

    #[tokio::test]
    async fn answers_every_small_range_of_a_small_video_from_one_request() {
        let server = Server::new(2_290_000);
        let cache = MediaCache::new();
        assert_piece(&server, &get(&cache, &server, Some("bytes=0-1")).await, 0, 1);
        for first in (0..2_290_000).step_by(1009) {
            let last = (first + 1008).min(2_289_999);
            let answer = get(&cache, &server, Some(&format!("bytes={first}-{last}"))).await;
            assert_piece(&server, &answer, first, last);
        }
        assert_piece(&server, &get(&cache, &server, Some("bytes=-7")).await, 2_289_993, 2_289_999);
        assert_piece(&server, &get(&cache, &server, Some("bytes=5-")).await, 5, 2_289_999);

        let whole = get(&cache, &server, None).await;
        assert_eq!((whole.status, &whole.content_range, whole.bytes.len()), (200, &None, 2_290_000));
        assert_eq!(whole.accept_ranges.as_deref(), Some("bytes"));
        for beyond in ["bytes=2290000-", "bytes=-0"] {
            let answer = get(&cache, &server, Some(beyond)).await;
            assert_eq!((answer.status, answer.bytes.len()), (416, 0), "{beyond}");
            assert_eq!(answer.content_range.as_deref(), Some("bytes */2290000"));
        }
        assert_eq!(cache.info(&server, "s", STREAM).await.unwrap(), server.info());
        assert_eq!(server.requests(), server.blocks(&[0]));
        // The same path on another server is another file.
        cache.media(&server, "other", STREAM, None).await.unwrap();
        assert_eq!(server.requests(), server.blocks(&[0, 0]));
    }

    #[tokio::test]
    async fn puts_ranges_together_and_loads_one_block_ahead() {
        let server = Server::new(CHUNK * 5 + 10);
        let cache = MediaCache::new();
        assert_piece(&server, &get(&cache, &server, None).await, 0, CHUNK - 1);
        settle(&cache).await;
        assert_eq!(server.requests(), server.blocks(&[0, 1]));

        // Over the edge between two blocks, both of which are here.
        let edge = format!("bytes={}-{}", CHUNK - 3, CHUNK + 4);
        assert_piece(&server, &get(&cache, &server, Some(&edge)).await, CHUNK - 3, CHUNK + 4);
        settle(&cache).await;
        assert_eq!(server.requests(), server.blocks(&[0, 1, 2]));

        // The end of the file is known by now, and nothing comes after it.
        assert_piece(&server, &get(&cache, &server, Some("bytes=-4")).await, CHUNK * 5 + 6, CHUNK * 5 + 9);
        settle(&cache).await;
        assert_eq!(server.requests(), server.blocks(&[0, 1, 2, 5]));

        let open = format!("bytes={}-", CHUNK * 2 + 1);
        assert_piece(&server, &get(&cache, &server, Some(&open)).await, CHUNK * 2 + 1, CHUNK * 3);
    }

    #[tokio::test]
    async fn finds_the_end_of_an_unknown_file() {
        let server = Server::new(CHUNK * 3 + 10);
        let cache = MediaCache::new();
        // Reaches from the last block into the one before.
        assert_piece(&server, &get(&cache, &server, Some("bytes=-20")).await, CHUNK * 3 - 10, CHUNK * 3 + 9);
        assert_eq!(server.requests(), server.blocks(&[0, 2, 3]));

        let cache = MediaCache::new();
        let beyond = get(&cache, &server, Some("bytes=999999999-")).await;
        assert_eq!((beyond.status, beyond.content_range), (416, Some(format!("bytes */{}", CHUNK * 3 + 10))));
        let far = get(&cache, &server, Some("bytes=99999999999999999999999-")).await;
        assert_eq!(far.status, 416);
    }

    #[tokio::test]
    async fn shares_one_request_even_when_its_first_asker_leaves() {
        let mut server = Server::new(1000);
        server.gate = Arc::new(Semaphore::new(0));
        let cache = MediaCache::new();
        let ask = || {
            let (cache, server) = (cache.clone(), server.clone());
            tokio::spawn(async move { cache.media(&server, "s", STREAM, Some("bytes=1-2")).await })
        };
        let first = ask();
        while server.requests().is_empty() {
            tokio::task::yield_now().await;
        }
        first.abort();
        assert!(first.await.unwrap_err().is_cancelled());
        let others: Vec<_> = (0..20).map(|_| ask()).collect();
        tokio::time::sleep(Duration::from_millis(20)).await;
        server.gate.add_permits(1);
        for other in others {
            assert_piece(&server, &other.await.unwrap().unwrap(), 1, 2);
        }
        assert_eq!(server.requests(), server.blocks(&[0]));
        assert!(cache.lock().loading.is_empty());
    }

    #[tokio::test]
    async fn tells_everyone_of_an_error_and_then_asks_again() {
        let mut server = Server::new(1000);
        server.gate = Arc::new(Semaphore::new(0));
        server.failing.store(true, Ordering::Relaxed);
        let cache = MediaCache::new();
        let ask = || cache.media(&server, "s", STREAM, None);
        let open = async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            server.gate.add_permits(2);
        };
        let (a, b, ()) = tokio::join!(ask(), ask(), open);
        assert!(a.unwrap_err().is_network() && b.unwrap_err().is_network());
        assert_eq!(server.requests().len(), 1);
        assert!(cache.lock().loading.is_empty());

        server.failing.store(false, Ordering::Relaxed);
        assert_eq!(ask().await.unwrap().bytes.len(), 1000);
        assert_eq!(server.requests().len(), 2);
    }

    #[tokio::test]
    async fn does_not_hang_when_a_load_dies() {
        #[derive(Clone)]
        struct Broken;
        impl Source for Broken {
            async fn fetch(&self, _: &str, _: Option<&str>) -> Result<MediaResponse> {
                panic!("on purpose");
            }
        }
        let cache = MediaCache::new();
        assert!(cache.media(&Broken, "s", STREAM, None).await.unwrap_err().is_network());
        assert!(cache.lock().loading.is_empty());
    }

    #[tokio::test]
    async fn rests_after_loading_ahead_failed() {
        let server = Server::new(CHUNK * 2);
        let cache = MediaCache::new();
        let block = cache.block(&server, &FileKey { server: "s".into(), path: STREAM.into() }, 0);
        block.await.unwrap();
        server.failing.store(true, Ordering::Relaxed);
        for _ in 0..50 {
            assert_piece(&server, &get(&cache, &server, Some("bytes=0-1")).await, 0, 1);
            settle(&cache).await;
        }
        assert_eq!(server.requests(), server.blocks(&[0, 1]));
        // Whoever really needs the block still gets the server asked.
        let wanted = format!("bytes={CHUNK}-");
        assert!(cache.media(&server, "s", STREAM, Some(&wanted)).await.is_err());
        server.failing.store(false, Ordering::Relaxed);
        assert_piece(&server, &get(&cache, &server, Some(&wanted)).await, CHUNK, CHUNK * 2 - 1);
    }

    #[tokio::test]
    async fn drops_the_block_that_was_not_used_for_longest() {
        let mut recent = Recent::new(3);
        for key in 1..=3 {
            recent.insert(key, ());
        }
        assert!(recent.get(&1).is_some());
        recent.insert(4, ());
        assert_eq!(recent.entries.iter().map(|(key, ())| *key).collect::<Vec<_>>(), [3, 1, 4]);

        assert_eq!(MAX_BLOCKS as u64 * CHUNK, 64 * 1024 * 1024);
        let server = Server::new(10);
        let cache = MediaCache::new();
        for file in 0..200 {
            let path = format!("/api/v1/files/{file}/video/stream");
            cache.media(&server, "s", &path, None).await.unwrap();
        }
        let state = cache.lock();
        assert_eq!((state.blocks.entries.len(), state.files.entries.len()), (MAX_BLOCKS, MAX_FILES));
    }

    #[tokio::test]
    async fn fills_a_block_from_a_server_with_smaller_pieces() {
        let mut server = Server::new(CHUNK + 5);
        server.most = CHUNK / 2 - 1;
        let cache = MediaCache::new();
        assert_piece(&server, &get(&cache, &server, Some("bytes=0-")).await, 0, CHUNK - 1);
        let sent = [0, CHUNK / 2 - 1, CHUNK - 2].map(|first| format!("{STREAM} bytes={first}-{}", CHUNK - 1));
        assert_eq!(server.requests()[..3], sent);
    }

    #[tokio::test]
    async fn keeps_a_downloaded_video_but_no_picture_or_playlist() {
        let mut server = Server::new(100);
        let cache = MediaCache::new();
        // A download shows only by its answer that it is a video.
        assert_eq!(cache.media(&server, "s", DOWNLOAD, None).await.unwrap().status, 200);
        assert_piece(&server, &cache.media(&server, "s", DOWNLOAD, Some("bytes=3-4")).await.unwrap(), 3, 4);
        assert_eq!(server.requests(), [format!("{DOWNLOAD} -")]);
        let cache = MediaCache::new();
        for _ in 0..3 {
            let answer = cache.media(&server, "s", DOWNLOAD, Some("bytes=3-4")).await.unwrap();
            assert_piece(&server, &answer, 3, 4);
        }
        assert_eq!(server.requests()[1..], [format!("{DOWNLOAD} bytes=0-{}", CHUNK - 1)]);

        for (path, media_type) in [
            (DOWNLOAD, "image/png"),
            ("/api/v1/files/f/thumb", "image/webp"),
            ("/api/v1/files/f/video/hls/720p/index.m3u8", "application/vnd.apple.mpegurl"),
            ("/api/v1/files/f/video/hls/720p/seg_0000.ts", "video/mp2t"),
        ] {
            server.requests = Arc::default();
            server.media_type = media_type;
            let cache = MediaCache::new();
            for _ in 0..2 {
                assert_eq!(cache.media(&server, "s", path, None).await.unwrap().bytes.len(), 100);
            }
            assert_eq!(server.requests(), [format!("{path} -"), format!("{path} -")]);
            assert_eq!(cache.info(&server, "s", path).await.unwrap().size, 100);
            assert!(cache.lock().blocks.entries.is_empty() && cache.lock().files.entries.is_empty());
        }
        server.media_type = "image/png";
        assert_piece(
            &server,
            &MediaCache::new().media(&server, "s", DOWNLOAD, Some("bytes=3-4")).await.unwrap(),
            3,
            4,
        );
    }

    #[tokio::test]
    async fn learns_the_size_from_the_first_look() {
        let server = Server::new(CHUNK + 5);
        let cache = MediaCache::new();
        assert_eq!(cache.info(&server, "s", STREAM).await.unwrap(), server.info());
        assert_piece(&server, &get(&cache, &server, Some("bytes=0-9")).await, 0, 9);
        settle(&cache).await;
        assert_eq!(server.requests(), server.blocks(&[0, 1]));
    }
}
