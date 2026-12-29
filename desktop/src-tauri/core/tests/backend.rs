//! Runs the engine against the real backend. Build it first: `pnpm --dir backend run build`.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use ariel_core::{
    start_media_proxy, DownloadItem, DownloadTarget, Engine, EngineConfig, EngineHost, Transfer, UploadFile,
    MEDIA_CHUNK_BYTES,
};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    process::{Child, Command},
    sync::Notify,
};

/// What the proxy does to requests whose first line contains the given text.
#[derive(Clone)]
enum Fault {
    HangUp,
    /// The server gets the request, but its answer never arrives.
    LoseAnswer,
    Refuse(&'static str),
    /// The answer stops after its first bytes.
    Stall,
    /// Opens an event stream and delivers its initial greeting, then stops forwarding without closing.
    SilentStream,
}

/// What the tests change and see of the connections through a proxy.
#[derive(Clone, Default)]
struct Wire {
    faults: Arc<Mutex<BTreeMap<&'static str, Fault>>>,
    /// First line of every request and when it came.
    requests: Arc<Mutex<Vec<(Instant, String)>>>,
    /// Drops the connections that are open.
    cut: Arc<Notify>,
}

struct Backend {
    _child: Child,
    internal: String,
    external: String,
    proxy: String,
    wire: Wire,
    dir: tempfile::TempDir,
    http: reqwest::Client,
}

/// Forwards to the backend, one request per connection, except where a fault says otherwise.
async fn start_proxy(upstream: &str, wire: Wire) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let upstream = upstream.trim_start_matches("http://").to_owned();
    tokio::spawn(async move {
        loop {
            let (mut client, _) = listener.accept().await.unwrap();
            let (upstream, wire) = (upstream.clone(), wire.clone());
            tokio::spawn(async move {
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    match client.read_u8().await {
                        Ok(byte) => head.push(byte),
                        Err(_) => return,
                    }
                }
                let text = String::from_utf8_lossy(&head).into_owned();
                let line = text.lines().next().unwrap_or_default().to_owned();
                wire.requests.lock().unwrap().push((Instant::now(), line.clone()));
                let fault = wire
                    .faults
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|(part, _)| line.contains(**part))
                    .map(|(_, f)| f.clone());
                match fault {
                    Some(Fault::HangUp) => return,
                    Some(Fault::Refuse(answer)) => {
                        let _ = client.write_all(answer.as_bytes()).await;
                        return;
                    }
                    Some(Fault::LoseAnswer | Fault::Stall | Fault::SilentStream) | None => {}
                }
                let head = text.replacen("\r\n", "\r\nConnection: close\r\n", 1);
                let mut server = TcpStream::connect(upstream).await.unwrap();
                server.write_all(head.as_bytes()).await.unwrap();
                if fault.is_none() {
                    tokio::select! {
                        _ = tokio::io::copy_bidirectional(&mut client, &mut server) => {}
                        () = wire.cut.notified() => {}
                    }
                    return;
                }
                if matches!(fault, Some(Fault::Stall)) {
                    let mut start = vec![0; 100_000];
                    server.read_exact(&mut start).await.unwrap();
                    client.write_all(&start).await.unwrap();
                    let _ = client.read_u8().await;
                    return;
                }
                if matches!(fault, Some(Fault::SilentStream)) {
                    // Forward until the SSE greeting finishes, then hold the socket open in silence.
                    let mut initial = Vec::new();
                    let mut chunk = [0u8; 512];
                    while !initial.windows(12).any(|w| w == b": connected\n") {
                        let read = server.read(&mut chunk).await.unwrap_or(0);
                        if read == 0 {
                            return;
                        }
                        initial.extend_from_slice(&chunk[..read]);
                    }
                    let _ = client.write_all(&initial).await;
                    drop(server);
                    let _ = client.read_u8().await;
                    return;
                }
                let (mut from_client, _keep) = client.split();
                let (mut from_server, mut to_server) = server.split();
                tokio::select! {
                    _ = tokio::io::copy(&mut from_client, &mut to_server) => {}
                    _ = from_server.read_u8() => {}
                }
            });
        }
    });
    address
}

impl Backend {
    async fn start() -> Self {
        let here = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(here.join("../../../backend/dist/server.js").exists(), "build the backend first");
        let dir = tempfile::tempdir().unwrap();
        let mut child = Command::new("node")
            .arg(here.join("tests/server.mjs"))
            .arg(dir.path().join("server"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).await.unwrap();
        let addresses: Value = serde_json::from_str(&line).unwrap();
        let wire = Wire::default();
        let external = addresses["external"].as_str().unwrap().to_owned();
        Self {
            _child: child,
            internal: addresses["internal"].as_str().unwrap().to_owned(),
            proxy: start_proxy(&external, wire.clone()).await,
            external,
            wire,
            dir,
            http: reqwest::Client::new(),
        }
    }

    fn fail(&self, part: &'static str, fault: Fault) {
        self.wire.faults.lock().unwrap().insert(part, fault);
    }

    fn recover(&self) {
        self.wire.faults.lock().unwrap().clear();
    }

    /// Takes the network away, also from the connections that are open.
    fn go_dark(&self) {
        self.fail("/api/v1/", Fault::HangUp);
        self.wire.cut.notify_waiters();
    }

    /// When the requests came whose first line contains the given text.
    fn requests(&self, part: &str) -> Vec<Instant> {
        let requests = self.wire.requests.lock().unwrap();
        requests.iter().filter(|(_, line)| line.contains(part)).map(|(at, _)| *at).collect()
    }

    /// A second port that reaches the same server without faults.
    async fn other_port(&self) -> u16 {
        let address = start_proxy(&self.external, Wire::default()).await;
        address.rsplit(':').next().unwrap().parse().unwrap()
    }

    async fn get(&self, path: &str) -> Value {
        let text =
            self.http.get(format!("{}{path}", self.internal)).send().await.unwrap().text().await.unwrap();
        serde_json::from_str(&text).unwrap()
    }

    async fn device_id(&self) -> String {
        let devices = self.get("/api/v1/admin/devices").await;
        devices["items"][0]["id"].as_str().unwrap().to_owned()
    }

    async fn admin(&self, action: &str) {
        let url = format!("{}/api/v1/admin/devices/{}", self.internal, self.device_id().await);
        let request = match action {
            "delete" => self.http.delete(url),
            _ => self.http.post(format!("{url}/{action}")),
        }
        .header("X-Ariel-Admin", "1");
        assert!(request.send().await.unwrap().status().is_success());
    }

    /// Sends files to the desktop app from the web page.
    async fn send(&self, files: &[(&str, &[u8])]) {
        let mut form = reqwest::multipart::Form::new()
            .percent_encode_noop()
            .text("targetDeviceId", self.device_id().await);
        for (name, content) in files {
            form = form
                .part("files", reqwest::multipart::Part::bytes(content.to_vec()).file_name(name.to_string()));
        }
        let url = format!("{}/api/v1/direct-transfers", self.internal);
        assert_eq!(self.http.post(url).multipart(form).send().await.unwrap().status(), 201);
    }

    async fn waiting_on_server(&self) -> u64 {
        self.get("/api/v1/direct-transfers/storage").await["pendingCount"].as_u64().unwrap()
    }
}

#[derive(Default)]
struct Log {
    incoming: Vec<String>,
    received: Vec<u32>,
    failed: Vec<String>,
}

type OnJob = Box<dyn Fn(&str, u64) + Send + Sync>;

#[derive(Default)]
struct Host {
    log: Arc<Mutex<Log>>,
    on_job: Option<OnJob>,
}

impl EngineHost for Host {
    fn state_changed(&self) {}
    fn job_progress(&self, job: &str, moved: u64, _total: u64) {
        if let Some(on_job) = &self.on_job {
            on_job(job, moved);
        }
    }
    fn incoming(&self, transfer: &Transfer) {
        self.log.lock().unwrap().incoming.push(transfer.sender_name.clone());
    }
    fn received(&self, transfer: &Transfer, _folder: &std::path::Path) {
        self.log.lock().unwrap().received.push(transfer.file_count);
    }
    fn receive_failed(&self, reason: &str) {
        self.log.lock().unwrap().failed.push(reason.to_owned());
    }
}

struct App {
    engine: Arc<Engine>,
    log: Arc<Mutex<Log>>,
    /// Its own runtime, so that killing the app also kills what it left running.
    runtime: Option<tokio::runtime::Runtime>,
    downloads: PathBuf,
}

impl App {
    fn open(backend: &Backend) -> Self {
        Self::open_with(backend, None)
    }

    fn open_with(backend: &Backend, on_job: Option<OnJob>) -> Self {
        Self::open_on(backend, on_job, Vec::new())
    }

    fn open_on(backend: &Backend, on_job: Option<OnJob>, fallback_ports: Vec<u16>) -> Self {
        let home = backend.dir.path().join("home");
        let log = Arc::default();
        let config = EngineConfig {
            data_dir: backend.dir.path().join("app"),
            downloads_dir: home.join("Downloads"),
            home_dir: home.clone(),
            os_name: "macOS 26".into(),
            computer_name: "MacBook Pro".into(),
            app_version: "1.0.0".into(),
            update_target: "darwin-aarch64".into(),
            fallback_ports,
            allow_local_http: true,
        };
        let engine = Engine::new(config, Box::new(Host { log: Arc::clone(&log), on_job })).unwrap();
        let runtime =
            tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        runtime.spawn(engine.clone().run());
        Self { engine, log, runtime: Some(runtime), downloads: home.join("Downloads/ArielDrop") }
    }

    async fn approved(backend: &Backend) -> Self {
        let app = Self::open(backend);
        app.engine.register(Some(&backend.proxy), "내 맥북").await.unwrap();
        backend.admin("approve").await;
        app.until("approval", |app| app.status() == "APPROVED").await;
        app
    }

    /// Runs on the app's runtime: the setting starts background work that must die with the app.
    async fn set_auto_receive(&self, enabled: bool) -> Result<(), ariel_core::ArielError> {
        let engine = self.engine.clone();
        let task = async move { engine.set_auto_receive(enabled).await };
        self.runtime.as_ref().unwrap().spawn(task).await.unwrap()
    }

    fn status(&self) -> String {
        self.engine.snapshot()["status"].as_str().unwrap().to_owned()
    }

    fn pending(&self) -> Vec<Value> {
        self.engine.snapshot()["pending"].as_array().unwrap().clone()
    }

    fn is_online(&self) -> bool {
        self.engine.snapshot()["online"] == true
    }

    /// Waits until the event stream is open and the first look at the waiting transfers is over, so
    /// that nothing else asks the server.
    async fn until_connected(&self) {
        self.until("the event stream", |app| app.engine.snapshot()["pendingKnown"] == true).await;
    }

    async fn until(&self, what: &str, done: impl Fn(&Self) -> bool) {
        self.until_within(20, what, done).await;
    }

    async fn until_within(&self, seconds: u64, what: &str, done: impl Fn(&Self) -> bool) {
        let end = Instant::now() + Duration::from_secs(seconds);
        while !done(self) {
            assert!(Instant::now() < end, "timed out waiting for {what}: {}", self.engine.snapshot());
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    /// Waits until this many files are saved and telling the server about them has failed. A request
    /// still under way could reach the server after the test let it answer again.
    async fn until_unconfirmed(&self, count: usize) {
        let done = |app: &Self| app.saved().len() == count && app.engine.snapshot()["receiving"].is_null();
        self.until("files without a confirmation", done).await;
    }

    /// Starts on the app's runtime, so that the download dies with the app.
    async fn start_download(&self, items: &[(&str, &str, Option<u64>)], target: DownloadTarget) -> String {
        let items = items
            .iter()
            .map(|(path, name, size)| DownloadItem {
                path: path.to_string(),
                name: name.to_string(),
                size: *size,
            })
            .collect();
        let engine = self.engine.clone();
        let task = async move { engine.start_download("bundle", items, target).unwrap() };
        self.runtime.as_ref().unwrap().spawn(task).await.unwrap()
    }

    fn downloads(&self) -> Vec<Value> {
        self.engine.snapshot()["downloads"].as_array().unwrap().clone()
    }

    /// Runs a download to its end and returns what the screens get to know about it.
    async fn download(&self, items: &[(&str, &str, Option<u64>)], target: DownloadTarget) -> Value {
        let id = self.start_download(items, target).await;
        let ended =
            |app: &Self| app.downloads().iter().any(|d| d["id"] == id.as_str() && d["running"] == false);
        self.until("the download", ended).await;
        self.downloads().pop().unwrap()
    }

    fn saved(&self) -> Vec<(String, Vec<u8>)> {
        let mut files: Vec<_> = std::fs::read_dir(&self.downloads)
            .into_iter()
            .flatten()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_none_or(|ext| ext != "part"))
            .map(|path| {
                (path.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read(&path).unwrap())
            })
            .collect();
        files.sort();
        files
    }
}

/// Ends the app without letting anything finish.
impl Drop for App {
    fn drop(&mut self) {
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}

fn file(dir: &Path, name: &str, content: &[u8]) -> UploadFile {
    let path = dir.join(uuid_name());
    std::fs::write(&path, content).unwrap();
    UploadFile {
        path,
        name: name.into(),
        mime_type: "application/octet-stream".into(),
        size: content.len() as u64,
    }
}

fn save_as(path: PathBuf) -> DownloadTarget {
    DownloadTarget::file(path, std::time::SystemTime::now())
}

fn uuid_name() -> String {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    format!("source-{}", NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

#[tokio::test(flavor = "multi_thread")]
async fn registers_renames_and_follows_the_approval() {
    let backend = Backend::start().await;
    let app = App::open(&backend);
    assert_eq!(app.status(), "UNREGISTERED");
    assert_eq!(app.engine.snapshot()["deviceName"], "MacBook Pro");
    assert_eq!(app.engine.snapshot()["saveFolder"], "Downloads / ArielDrop");
    assert_eq!(app.engine.register(Some("drop.example.com"), "맥").await.unwrap_err().code, "INVALID_URL");
    assert_eq!(app.engine.register(Some(&backend.proxy), " ").await.unwrap_err().code, "INVALID_NAME");

    app.engine.register(Some(&backend.proxy), "내 맥북").await.unwrap();
    assert_eq!(app.status(), "PENDING");
    let device = backend.get("/api/v1/admin/devices").await["items"][0].clone();
    assert_eq!((&device["name"], &device["model"]), (&json!("내 맥북"), &json!("macOS 26")));
    assert_eq!(device["fingerprint"], app.engine.snapshot()["fingerprint"]);
    let refused = app.engine.request("GET", "/api/v1/storage", None).await.unwrap_err();
    assert_eq!(refused.code, "DEVICE_PENDING");

    backend.admin("approve").await;
    app.until("approval", |app| app.status() == "APPROVED").await;
    app.engine.rename("거실 맥").await.unwrap();
    assert_eq!(backend.get("/api/v1/admin/devices").await["items"][0]["name"], "거실 맥");

    // The registration and the key survive a restart.
    drop(app);
    let app = App::open(&backend);
    assert_eq!(app.status(), "APPROVED");
    app.engine.refresh().await.unwrap();

    // A revoked device is told apart from a deleted one, although the stream just closes for both.
    tokio::time::sleep(Duration::from_millis(500)).await;
    backend.admin("revoke").await;
    app.until("revocation", |app| app.status() == "REVOKED").await;
    backend.admin("approve").await;
    app.engine.refresh().await.unwrap();
    assert_eq!(app.status(), "APPROVED");
    tokio::time::sleep(Duration::from_millis(500)).await;
    backend.admin("delete").await;
    app.until("deletion", |app| app.status() == "UNREGISTERED").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn shares_files_both_ways() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    let big = vec![7u8; 900_000];
    let files = vec![
        file(backend.dir.path(), "여행 \"사진\" 1.png", &big),
        file(backend.dir.path(), "빈 파일.txt", b""),
    ];
    let result =
        app.engine.upload_bundle("job", None, " 주말 여행 ", "", &[], files, None, None).await.unwrap();
    assert_eq!(result["bundle"]["title"], "주말 여행");
    let bundles = app.engine.request("GET", "/api/v1/bundles?limit=50&offset=0", None).await.unwrap();
    let bundle = &bundles["items"][0];
    assert_eq!(bundle["files"][0]["originalName"], "여행 \"사진\" 1.png");
    assert_eq!(bundle["files"][1]["size"], 0);

    let url = bundle["files"][0]["downloadUrl"].as_str().unwrap();
    assert_eq!(app.engine.download_folder(), app.downloads);
    let chosen = app.downloads.join("고른 이름.png");
    let one = app.download(&[(url, "여행.png", Some(900_000))], save_as(chosen.clone())).await;
    assert_eq!((&one["kind"], &one["name"]), (&json!("file"), &json!("고른 이름.png")));
    assert_eq!((&one["moved"], &one["total"]), (&json!(900_000), &json!(900_000)));
    assert_eq!(std::fs::read(&chosen).unwrap(), big);

    let archive = bundle["archiveUrl"].as_str().unwrap();
    let other = backend.dir.path().join("다른 곳");
    std::fs::create_dir(&other).unwrap();
    let target = save_as(other.join("주말 여행.zip"));
    let zip = app.download(&[(archive, "주말 여행.zip", None)], target).await;
    assert_eq!((&zip["kind"], &zip["total"]), (&json!("zip"), &json!(0)));
    let size = std::fs::metadata(other.join("주말 여행.zip")).unwrap().len();
    assert_eq!(zip["moved"], size);
    // Only the latest download of a bundle stays, and the next one starts where this one went.
    assert_eq!(app.downloads().len(), 1);
    assert_eq!(app.engine.download_folder(), other);

    let name = "여행 \"사진\" 1.png";
    let items = [(url, name, Some(900_000)), (url, name, Some(900_000))];
    let all = app.download(&items, DownloadTarget::Folder(app.downloads.clone())).await;
    assert_eq!((&all["kind"], &all["savedCount"], &all["fileCount"]), (&json!("all"), &json!(2), &json!(2)));
    let names: Vec<_> = app.saved().into_iter().map(|(name, content)| (name, content == big)).collect();
    let expected = ["고른 이름.png", "여행 _사진_ 1 (1).png", "여행 _사진_ 1.png"];
    assert_eq!(names, expected.map(|name| (name.to_owned(), true)));

    let path = format!("/api/v1/bundles/{}", bundle["id"].as_str().unwrap());
    assert_eq!(app.engine.request("DELETE", &path, None).await.unwrap()["deleted"], true);
    for (method, path) in [
        ("GET", "/api/v1/admin/devices"),
        ("DELETE", "/api/v1/devices/me"),
        ("GET", "/api/v1/storage/../admin/devices"),
        ("DELETE", "/api/v1/bundles/..%2fadmin"),
        ("POST", "/api/v1/bundles"),
        ("POST", "/api/v1/tags"),
        ("POST", "/api/v1/bundles/batch-delete/x"),
        ("GET", "/api/v1/bundles/batch-delete"),
        ("PATCH", "/api/v1/bundles/x"),
        ("PATCH", "/api/v1/devices/me"),
        ("PATCH", "/api/v1/bundles/../bookmark"),
        ("PUT", "/api/v1/bundles/x/bookmark"),
        ("GET", "/api/v1/storages/x"),
        ("POST", "/api/v1/storages/x"),
        ("DELETE", "/api/v1/storages"),
        ("PATCH", "/api/v1/storages/../devices/me"),
    ] {
        let refused = app.engine.request(method, path, Some(json!({}))).await.unwrap_err();
        assert_eq!(refused.code, "FORBIDDEN", "{method} {path}");
    }
    assert!(app.engine.image("/api/v1/bundles/x/archive").await.is_err());
    let item = DownloadItem { path: "/api/v1/storage".into(), name: "x".into(), size: None };
    let refused = app.engine.start_download("b", vec![item], DownloadTarget::Folder(app.downloads.clone()));
    assert_eq!(refused.unwrap_err().code, "FORBIDDEN");
}

#[tokio::test(flavor = "multi_thread")]
async fn tags_bookmarks_and_deletes_several_bundles() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    let mut ids = Vec::new();
    for (title, tags) in [("바다", vec!["#여행", "Sea,Sand"]), ("산", vec!["여행"]), ("빈 태그", vec![])]
    {
        let tags: Vec<String> = tags.into_iter().map(str::to_owned).collect();
        let source = file(backend.dir.path(), "a.txt", b"first");
        let result =
            app.engine.upload_bundle("job", None, title, "", &tags, vec![source], None, None).await.unwrap();
        ids.push(result["bundle"]["id"].as_str().unwrap().to_owned());
    }
    let source = file(backend.dir.path(), "a.txt", b"first");
    let blank = ["여름 휴가".to_owned()];
    let refused = app
        .engine
        .upload_bundle("job", None, "거부", "", &blank, vec![source], None, None)
        .await
        .unwrap_err();
    assert_eq!((refused.status, refused.code.as_str()), (400, "TAG_CONTAINS_WHITESPACE"));
    assert_eq!(backend.get("/api/v1/storage").await["bundleCount"], 3);
    let page = app.engine.request("GET", "/api/v1/bundles", None).await.unwrap();
    // The newest comes first. A comma inside a tag does not split it.
    assert_eq!(page["items"][2]["tags"], json!(["여행", "Sea,Sand"]));
    assert_eq!(page["items"][0]["tags"], json!([]));
    // A body has no place in a GET and is left out.
    let counts = app.engine.request("GET", "/api/v1/tags", Some(json!({}))).await.unwrap();
    assert_eq!(counts["tags"], json!([{ "tag": "여행", "count": 2 }, { "tag": "Sea,Sand", "count": 1 }]));
    let search = "/api/v1/bundles?category=tag&q=%23%EC%97%AC%ED%96%89";
    assert_eq!(app.engine.request("GET", search, None).await.unwrap()["total"], 2);

    let bookmark = format!("/api/v1/bundles/{}/bookmark", ids[1]);
    let body = Some(json!({ "bookmarked": true }));
    let marked = app.engine.request("PATCH", &bookmark, body.clone()).await.unwrap();
    assert_eq!(marked["bundle"]["bookmarked"], true);
    assert_eq!(marked["storage"]["bookmarkedBytes"], 5);
    let counts = app.engine.request("GET", "/api/v1/tags?bookmarked=true", None).await.unwrap();
    assert_eq!(counts["tags"], json!([{ "tag": "여행", "count": 1 }]));
    let missing = app.engine.request("PATCH", "/api/v1/bundles/x/bookmark", body).await.unwrap_err();
    assert_eq!(missing.code, "BUNDLE_NOT_FOUND");
    assert_eq!(app.engine.request("PATCH", &bookmark, None).await.unwrap_err().status, 400);

    let body = json!({ "ids": [ids[0], "gone", ids[1]] });
    let deleted = app.engine.request("POST", "/api/v1/bundles/batch-delete", Some(body)).await.unwrap();
    assert_eq!((&deleted["deletedIds"], &deleted["deletedCount"]), (&json!([ids[0], ids[1]]), &json!(2)));
    assert_eq!(backend.get("/api/v1/bundles").await["items"][0]["id"], ids[2].as_str());
    assert_eq!(backend.get("/api/v1/storage").await["bundleCount"], 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn edits_a_bundle_and_clears_what_is_left_empty() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    let dir = backend.dir.path();
    let files = vec![file(dir, "a.txt", b"first"), file(dir, "b.txt", b"second")];
    let tags = ["여행".to_owned()];
    let bundle =
        app.engine.upload_bundle("job", None, "바다", "메모", &tags, files, None, None).await.unwrap()
            ["bundle"]
            .clone();
    let id = bundle["id"].as_str().unwrap();
    let kept = bundle["files"][1]["id"].as_str().unwrap().to_owned();

    let tags = ["산".to_owned(), "Sea,Sand".to_owned()];
    let added = vec![file(dir, "새 파일.txt", b"third!!")];
    let keep = [kept.clone()];
    let result =
        app.engine.update_bundle("job", id, None, " 산 ", " 새 메모 ", &tags, &keep, added).await.unwrap();
    assert_eq!(result["evictedBundleIds"], json!([]));
    let edited = backend.get("/api/v1/bundles").await["items"][0].clone();
    assert_eq!(edited["id"], id);
    assert_eq!((&edited["title"], &edited["memo"]), (&json!("산"), &json!("새 메모")));
    assert_eq!(edited["tags"], json!(["산", "Sea,Sand"]));
    assert_eq!((&edited["fileCount"], &edited["totalSize"]), (&json!(2), &json!(13)));
    assert_eq!(edited["files"][0]["id"], kept.as_str());
    assert_eq!(edited["files"][1]["originalName"], "새 파일.txt");
    assert_eq!(backend.get("/api/v1/storage").await["usedBytes"], 13);

    // Without new files. Empty text and tags clear what was there.
    app.engine.update_bundle("job", id, None, "", " ", &[], &keep, Vec::new()).await.unwrap();
    let cleared = backend.get("/api/v1/bundles").await["items"][0].clone();
    assert_eq!((&cleared["title"], &cleared["memo"]), (&Value::Null, &Value::Null));
    assert_eq!((&cleared["tags"], &cleared["fileCount"]), (&json!([]), &json!(1)));

    let empty = app.engine.update_bundle("job", id, None, "", "", &[], &[], Vec::new()).await.unwrap_err();
    assert_eq!((empty.status, empty.code.as_str()), (400, "EMPTY_BUNDLE"));
    let unknown = ["gone".to_owned()];
    let invalid =
        app.engine.update_bundle("job", id, None, "", "", &[], &unknown, Vec::new()).await.unwrap_err();
    assert_eq!((invalid.status, invalid.code.as_str()), (400, "INVALID_KEEP_FILES"));
    let missing =
        app.engine.update_bundle("job", "gone", None, "", "", &[], &keep, Vec::new()).await.unwrap_err();
    assert_eq!((missing.status, missing.code.as_str()), (404, "BUNDLE_NOT_FOUND"));
    for id in ["", "../devices/me", "x/bookmark", "x?y"] {
        let refused =
            app.engine.update_bundle("job", id, None, "", "", &[], &keep, Vec::new()).await.unwrap_err();
        assert_eq!(refused.code, "FORBIDDEN", "{id}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn manages_storages_and_sends_bundles_to_them() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    let dir = backend.dir.path();
    let gb: u64 = 1024 * 1024 * 1024;
    let request = |method, path: String, body| {
        let engine = app.engine.clone();
        async move { engine.request(method, &path, body).await }
    };
    let storages = "/api/v1/storages".to_owned();
    let new = Some(json!({ "name": "업무", "maxBytes": gb }));
    let work = request("POST", storages.clone(), new).await.unwrap()["storage"]["id"].clone();
    let work = work.as_str().unwrap();

    let bytes = vec![file(dir, "a.txt", b"first")];
    let sent = app.engine.upload_bundle("job", Some(work), "보고", "", &[], bytes, None, None).await.unwrap();
    assert_eq!((&sent["storage"]["id"], &sent["storage"]["usedBytes"]), (&json!(work), &json!(5)));
    let (id, kept) =
        (sent["bundle"]["id"].as_str().unwrap(), sent["bundle"]["files"][0]["id"].as_str().unwrap());
    let preview = format!("{storages}/{work}/evictions?addBytes={gb}");
    let evictions = request("GET", preview, None).await.unwrap();
    assert_eq!(evictions, json!({ "bundleCount": 1, "totalBytes": 5 }));

    let keep = [kept.to_owned()];
    let moved =
        app.engine.update_bundle("job", id, Some("default"), "보고", "", &[], &keep, Vec::new()).await;
    assert_eq!(moved.unwrap()["storage"]["id"], "default");
    let seen = request("POST", format!("{storages}/default/seen"), Some(json!({}))).await.unwrap();
    assert_eq!(seen["unseenCount"], 0);

    let too_big = Some(json!({ "maxBytes": gb * 1_000_000 }));
    let refused = request("PATCH", format!("{storages}/{work}"), too_big).await.unwrap_err();
    assert_eq!((refused.status, refused.code.as_str()), (409, "STORAGE_EXCEEDS_DISK"));
    assert!(refused.details.unwrap()["limitBytes"].is_u64());
    request("DELETE", format!("{storages}/{work}"), None).await.unwrap();
    assert_eq!(request("GET", storages, None).await.unwrap()["items"].as_array().unwrap().len(), 1);

    let bytes = vec![file(dir, "b.txt", b"b")];
    let refused =
        app.engine.upload_bundle("job", Some("a&b=c"), "", "", &[], bytes, None, None).await.unwrap_err();
    assert_eq!(refused.code, "FORBIDDEN");
}

#[tokio::test(flavor = "multi_thread")]
async fn downloads_leave_nothing_behind_when_they_stop() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    let content = vec![7u8; 900_000];
    let files = ["a.bin", "b.bin"].map(|name| file(backend.dir.path(), name, &content)).to_vec();
    let bundle = app.engine.upload_bundle("job", None, "", "", &[], files, None, None).await.unwrap()
        ["bundle"]
        .clone();
    let url = |index: usize| bundle["files"][index]["downloadUrl"].as_str().unwrap().to_owned();
    let (first, second) = (url(0), url(1));
    let second_id: &'static str = bundle["files"][1]["id"].as_str().unwrap().to_owned().leak();
    let items = [(&*first, "a.bin", Some(900_000)), (&*second, "b.bin", Some(900_000))];
    let folder = backend.dir.path().join("chosen");
    std::fs::create_dir(&folder).unwrap();
    let left = || {
        let names = std::fs::read_dir(&folder).unwrap();
        let mut names: Vec<_> =
            names.map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    };
    let moving = |app: &App| app.downloads().last().is_some_and(|d| d["moved"].as_u64() > Some(900_000));

    // Canceled in the middle of the second file: the first one stays.
    backend.fail(second_id, Fault::Stall);
    let id = app.start_download(&items, DownloadTarget::Folder(folder.clone())).await;
    app.until("the second file", moving).await;
    app.engine.cancel_download(&id);
    app.until("the end", |app| app.downloads()[0]["running"] == false).await;
    assert_eq!((&app.downloads()[0]["savedCount"], &app.downloads()[0]["error"]), (&json!(1), &Value::Null));
    assert_eq!(left(), ["a.bin"]);

    // Canceled without any file, there is nothing to tell.
    let id = app.start_download(&items[1..], save_as(folder.join("b.bin"))).await;
    app.until("the first bytes", |app| app.downloads().last().is_some_and(|d| d["moved"] != 0)).await;
    app.engine.cancel_download(&id);
    app.until("the end", |app| app.downloads().is_empty()).await;
    assert_eq!(left(), ["a.bin"]);

    // A file the server does not give does not keep the others back.
    let refusal = "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 35\r\n\r\n{\"error\":{\"code\":\"FILE_NOT_FOUND\"}}";
    backend.fail(second_id, Fault::Refuse(refusal));
    let reversed = [items[1], items[0]];
    let partly = app.download(&reversed, DownloadTarget::Folder(folder.clone())).await;
    assert_eq!((&partly["savedCount"], &partly["failedCount"]), (&json!(1), &json!(1)));
    assert_eq!(partly["error"], "대상을 찾을 수 없습니다 (404)");
    assert_eq!(left(), ["a (1).bin", "a.bin"]);

    let nowhere = save_as(backend.dir.path().join("gone/a.bin"));
    let failed = app.download(&items[..1], nowhere).await;
    assert_eq!((&failed["savedCount"], &failed["failedCount"]), (&json!(0), &json!(1)));
    assert_eq!(failed["error"], "저장 위치에 접근할 수 없습니다");

    // The drive goes away in the middle: what is left there is cleared once it is back.
    backend.fail(second_id, Fault::Stall);
    let drive = backend.dir.path().join("drive");
    let unplugged = backend.dir.path().join("unplugged");
    std::fs::create_dir(&drive).unwrap();
    let id = app.start_download(&items[1..], save_as(drive.join("b.bin"))).await;
    app.until("the first bytes", |app| app.downloads().last().is_some_and(|d| d["moved"] != 0)).await;
    if std::fs::rename(&drive, &unplugged).is_ok() {
        app.engine.cancel_download(&id);
        app.until("the end", |app| app.downloads().iter().all(|d| d["running"] == false)).await;
        std::fs::rename(&unplugged, &drive).unwrap();
        assert_eq!(std::fs::read_dir(&drive).unwrap().count(), 1);
    } else {
        // Windows does not let go of a folder with an open file.
        app.engine.cancel_download(&id);
        app.until("the end", |app| app.downloads().iter().all(|d| d["running"] == false)).await;
    }

    // Killed in the middle: the next start clears what is left, wherever it was.
    backend.fail(second_id, Fault::Stall);
    app.start_download(&items[1..], save_as(folder.join("b.bin"))).await;
    app.until("the first bytes", |app| app.downloads().last().is_some_and(|d| d["moved"] != 0)).await;
    drop(app);
    assert_eq!(left().len(), 3);
    let app = App::open(&backend);
    app.until("the cleaning", |_| left() == ["a (1).bin", "a.bin"]).await;
    app.until("the drive", |_| std::fs::read_dir(&drive).unwrap().count() == 0).await;
    assert_eq!(app.engine.download_folder(), folder);
}

#[tokio::test(flavor = "multi_thread")]
async fn drops_an_upload_that_changes_or_is_canceled() {
    let backend = Backend::start().await;
    let source = file(backend.dir.path(), "영상.mp4", &vec![1u8; 8_000_000]);
    let path = source.path.clone();
    drop(App::approved(&backend).await);
    let app = App::open_with(
        &backend,
        Some(Box::new(move |job, moved| {
            if job == "shrinks" && moved < 4_000_000 {
                std::fs::write(&path, b"short").unwrap();
            }
        })),
    );
    let error =
        app.engine.upload_bundle("shrinks", None, "", "", &[], vec![source], None, None).await.unwrap_err();
    assert_eq!(error.code, "INVALID_FILE");

    let source = file(backend.dir.path(), "영상.mp4", &vec![1u8; 30_000_000]);
    let engine = app.engine.clone();
    let upload = tokio::spawn(async move {
        engine.upload_bundle("stop", None, "", "", &[], vec![source], None, None).await
    });
    tokio::time::sleep(Duration::from_millis(20)).await;
    app.engine.cancel("stop");
    assert_eq!(upload.await.unwrap().unwrap_err().code, "UPLOAD_ABORTED");

    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(backend.get("/api/v1/bundles").await["total"], 0);
    assert_eq!(backend.get("/api/v1/storage").await["usedBytes"], 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn asks_first_while_auto_receive_is_off() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    backend.send(&[("a.txt", b"first")]).await;
    backend.send(&[("b.txt", b"second")]).await;
    app.until("both requests", |app| app.log.lock().unwrap().incoming == ["Web", "Web"]).await;
    assert_eq!(app.pending().len(), 2);
    assert!(app.saved().is_empty());

    // The oldest comes first.
    let ids: Vec<String> = app.pending().iter().map(|t| t["id"].as_str().unwrap().to_owned()).collect();
    assert_eq!(app.pending()[0]["files"][0]["originalName"], "a.txt");
    assert_eq!(app.engine.accept(&ids[0]).await.unwrap(), 1);
    assert_eq!(app.saved(), [("a.txt".to_owned(), b"first".to_vec())]);
    app.engine.reject(&ids[1]).await.unwrap();
    assert!(app.pending().is_empty());
    assert_eq!(backend.waiting_on_server().await, 0);
    assert!(app.engine.accept(&ids[1]).await.is_err());

    // What arrives while the app is closed is offered on the next start.
    drop(app);
    backend.send(&[("c.txt", b"third")]).await;
    let app = App::open(&backend);
    app.until("the missed request", |app| app.log.lock().unwrap().incoming == ["Web"]).await;
    assert_eq!(app.pending().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn receives_by_itself_and_never_saves_twice() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.set_auto_receive(true).await.unwrap();
    assert_eq!(backend.get("/api/v1/admin/devices").await["items"][0]["directReceiveEnabled"], true);
    std::fs::create_dir_all(&app.downloads).unwrap();
    std::fs::write(app.downloads.join("a.txt"), b"mine").unwrap();
    backend.send(&[("a.txt", b"first")]).await;
    app.until("the first transfer", |app| app.log.lock().unwrap().received == [1]).await;
    assert_eq!(app.saved(), [("a (1).txt".into(), b"first".to_vec()), ("a.txt".into(), b"mine".to_vec())]);
    assert_eq!(backend.waiting_on_server().await, 0);

    // The confirmation is lost, then the app is killed: the files are there, so only confirm again.
    backend.fail("/ack", Fault::HangUp);
    backend.send(&[("b.txt", b"second"), ("c.txt", b"third")]).await;
    app.until_unconfirmed(4).await;
    drop(app);
    assert_eq!(backend.waiting_on_server().await, 1);
    std::fs::write(backend.dir.path().join("home/Downloads/ArielDrop/.arieldrop-old.part"), b"cut off")
        .unwrap();
    backend.recover();
    let app = App::open(&backend);
    app.until("the confirmation", |app| app.log.lock().unwrap().received == [2]).await;
    assert_eq!(app.saved().len(), 4);
    assert!(!app.downloads.join(".arieldrop-old.part").exists());
    assert_eq!(backend.waiting_on_server().await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn resumes_a_transfer_that_was_cut_between_files() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.set_auto_receive(true).await.unwrap();
    backend.fail("/ack", Fault::HangUp);
    backend.send(&[("a.txt", b"first"), ("b.txt", b"second"), ("c.txt", b"third")]).await;
    app.until_unconfirmed(3).await;
    drop(app);

    // As if the app had died before a.txt, after recording b.txt but before giving it its name, and
    // with c.txt saved on a drive that is gone by now.
    let state_path = backend.dir.path().join("app/state.json");
    let mut state: Value = serde_json::from_slice(&std::fs::read(&state_path).unwrap()).unwrap();
    let transfer =
        state["receipts"].as_object_mut().unwrap().values_mut().next().unwrap().as_object_mut().unwrap();
    let receipt = transfer.values().find(|r| r["path"].as_str().unwrap().ends_with("b.txt")).unwrap().clone();
    let first =
        transfer.iter().find(|(_, r)| r["path"].as_str().unwrap().ends_with("a.txt")).unwrap().0.clone();
    std::fs::rename(receipt["path"].as_str().unwrap(), receipt["partial"].as_str().unwrap()).unwrap();
    std::fs::remove_file(transfer[&first]["path"].as_str().unwrap()).unwrap();
    transfer.remove(&first);
    let third = transfer.values_mut().find(|r| r["path"].as_str().unwrap().ends_with("c.txt")).unwrap();
    std::fs::remove_file(third["path"].as_str().unwrap()).unwrap();
    third["path"] = json!(backend.dir.path().join("gone/c.txt"));
    std::fs::write(&state_path, state.to_string()).unwrap();

    backend.recover();
    let app = App::open(&backend);
    app.until("the rest", |app| app.log.lock().unwrap().received == [3]).await;
    let expected = [("a.txt", "first"), ("b.txt", "second"), ("c.txt", "third")];
    assert_eq!(app.saved(), expected.map(|(name, text)| (name.to_owned(), text.as_bytes().to_vec())));
}

#[tokio::test(flavor = "multi_thread")]
async fn reports_a_missing_folder_and_catches_up_after_an_outage() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.engine.set_save_folder(backend.dir.path().join("home/Pictures/없는 폴더"));
    assert_eq!(app.engine.snapshot()["saveFolder"], "Pictures / 없는 폴더");
    backend.send(&[("a.txt", b"first")]).await;
    app.until("the request", |app| app.pending().len() == 1).await;
    let id = app.pending()[0]["id"].as_str().unwrap().to_owned();
    assert_eq!(app.engine.accept(&id).await.unwrap_err().message, "저장 위치에 접근할 수 없습니다");
    assert_eq!(app.pending().len(), 1);
    app.engine.set_save_folder(backend.dir.path().join("home/Downloads/ArielDrop"));

    backend.fail("/api/v1/", Fault::HangUp);
    assert!(app.engine.request("GET", "/api/v1/storage", None).await.unwrap_err().is_network());
    assert_eq!(app.engine.snapshot()["online"], false);
    // Changed while offline: kept here and told to the server once it answers again.
    assert!(app.set_auto_receive(true).await.is_err());
    drop(app);
    backend.recover();
    let app = App::open(&backend);
    app.until("the transfer", |app| app.log.lock().unwrap().received == [1]).await;
    assert_eq!(app.engine.snapshot()["online"], true);
    assert_eq!(backend.get("/api/v1/admin/devices").await["items"][0]["directReceiveEnabled"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn offers_downloads_and_hands_over_an_update() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.engine.check_update().await.unwrap();
    assert_eq!(app.engine.snapshot()["update"]["release"], Value::Null);

    let releases = backend.dir.path().join("server/releases/desktop");
    std::fs::create_dir_all(&releases).unwrap();
    let publish = |version: &str, sha256: &str| {
        std::fs::write(releases.join("app.app.tar.gz"), b"abc").unwrap();
        let platform =
            json!({ "fileName": "app.app.tar.gz", "sha256": sha256, "size": 3, "signature": "sig" });
        let manifest = json!({
            "version": version, "changelog": "개선", "publishedAt": 1, "platforms": { "darwin-aarch64": platform },
        });
        std::fs::write(releases.join("latest.json"), manifest.to_string()).unwrap();
    };
    let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    publish("1.0.0", abc);
    app.engine.check_update().await.unwrap();
    assert_eq!(app.engine.snapshot()["update"]["release"], Value::Null);

    publish("1.1.0", &"0".repeat(64));
    app.engine.check_update().await.unwrap();
    assert!(app.engine.download_update().await.is_err());
    assert_eq!(app.engine.snapshot()["update"]["phase"], "idle");
    assert!(app.engine.install_update(|_, _| Ok(())).await.is_err());

    publish("1.1.0", abc);
    app.engine.check_update().await.unwrap();
    app.engine.download_update().await.unwrap();
    assert_eq!(app.engine.snapshot()["update"]["phase"], "ready");
    app.engine
        .install_update(|release, bytes| {
            assert_eq!((release.version.as_str(), bytes.as_slice()), ("1.1.0", b"abc".as_slice()));
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn moves_to_another_port_but_never_sends_files_twice() {
    let backend = Backend::start().await;
    drop(App::approved(&backend).await);
    let other = backend.other_port().await;
    let app = App::open_on(&backend, None, vec![other]);

    // The server keeps the upload, only its answer is lost.
    backend.fail("POST /api/v1/bundles", Fault::LoseAnswer);
    let source = file(backend.dir.path(), "a.txt", b"once");
    assert!(app
        .engine
        .upload_bundle("job", None, "", "", &[], vec![source], None, None)
        .await
        .unwrap_err()
        .is_network());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(backend.get("/api/v1/bundles").await["total"], 1);
    let empty = file(backend.dir.path(), "empty.txt", b"");
    assert!(app
        .engine
        .upload_bundle("job", None, "", "", &[], vec![empty], None, None)
        .await
        .unwrap_err()
        .is_network());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(backend.get("/api/v1/bundles").await["total"], 2);

    backend.fail("/api/v1/", Fault::HangUp);
    assert_eq!(app.engine.request("GET", "/api/v1/bundles", None).await.unwrap()["total"], 2);
    let server = app.engine.snapshot()["serverUrl"].as_str().unwrap().to_owned();
    assert!(server.ends_with(&format!(":{other}")), "{server}");
    assert_eq!(app.status(), "APPROVED");
}

#[tokio::test(flavor = "multi_thread")]
async fn keeps_a_transfer_whose_answer_was_refused() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    backend.send(&[("a.txt", b"first")]).await;
    app.until("the request", |app| app.pending().len() == 1).await;
    let id = app.pending()[0]["id"].as_str().unwrap().to_owned();
    let body = r#"{"error":{"code":"TIMESTAMP_EXPIRED","message":""}}"#;
    let refusal = format!(
        "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    backend.fail("/download", Fault::Refuse(refusal.leak()));
    let error = app.engine.accept(&id).await.unwrap_err();
    assert!(error.message.contains("60초 이상 차이"), "{}", error.message);
    assert_eq!(app.pending().len(), 1);
    backend.recover();
    assert_eq!(app.engine.accept(&id).await.unwrap(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn asks_again_when_the_list_of_transfers_fails() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.set_auto_receive(true).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    backend.fail("/pending", Fault::HangUp);
    backend.send(&[("a.txt", b"first")]).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    backend.recover();
    app.until("the transfer", |app| app.log.lock().unwrap().received == [1]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn comes_back_by_itself_after_one_lost_request() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.until_connected().await;

    // The event stream stays open, so only the lost request tells that something was wrong.
    backend.fail("/api/v1/storage", Fault::HangUp);
    assert!(app.engine.request("GET", "/api/v1/storage", None).await.unwrap_err().is_network());
    backend.recover();
    assert!(!app.is_online());
    app.until_within(10, "the connection", App::is_online).await;
    backend.send(&[("a.txt", b"first")]).await;
    app.until("the request", |app| app.log.lock().unwrap().incoming == ["Web"]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn comes_back_soon_after_a_long_outage() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.set_auto_receive(true).await.unwrap();
    app.until_connected().await;

    backend.go_dark();
    app.until("the outage", |app| !app.is_online()).await;
    backend.send(&[("a.txt", b"first")]).await;
    tokio::time::sleep(Duration::from_secs(12)).await;
    assert!(!app.is_online());
    assert!(app.saved().is_empty());

    backend.recover();
    app.until_within(10, "the connection", App::is_online).await;
    app.until_within(10, "the transfer", |app| app.log.lock().unwrap().received == [1]).await;
    assert_eq!(app.saved(), [("a.txt".to_owned(), b"first".to_vec())]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_silent_download_ends_soon_and_leaves_the_event_stream_alone() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.until_connected().await;
    let source = file(backend.dir.path(), "a.bin", &vec![7u8; 900_000]);
    let bundle = app.engine.upload_bundle("job", None, "", "", &[], vec![source], None, None).await.unwrap()
        ["bundle"]
        .clone();
    let url = bundle["files"][0]["downloadUrl"].as_str().unwrap();

    backend.fail("/download", Fault::Stall);
    let started = Instant::now();
    let target = save_as(backend.dir.path().join("a.bin"));
    app.start_download(&[(url, "a.bin", Some(900_000))], target).await;
    app.until("the first bytes", |app| app.downloads()[0]["moved"] != 0).await;
    let streams = backend.requests("/direct-transfers/events").len();
    backend.send(&[("b.txt", b"second")]).await;
    app.until_within(5, "the request", |app| app.log.lock().unwrap().incoming == ["Web"]).await;
    assert_eq!(app.downloads()[0]["running"], true);
    assert!(app.is_online());
    assert_eq!(backend.requests("/direct-transfers/events").len(), streams);

    app.until_within(25, "the end of the download", |app| app.downloads()[0]["running"] == false).await;
    let seconds = started.elapsed().as_secs();
    assert!((14..=20).contains(&seconds), "ended after {seconds} seconds");
    assert_eq!(app.downloads()[0]["error"], "네트워크 오류가 발생했습니다");
    app.until_within(10, "the connection", App::is_online).await;
}

/// Takes two minutes, as it waits for every planned attempt.
#[tokio::test(flavor = "multi_thread")]
async fn coming_back_does_not_rush_automatic_receives() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.set_auto_receive(true).await.unwrap();
    app.until_connected().await;

    // The first download goes silent, every later one of the same transfer is cut off at once.
    let big = vec![7u8; 900_000];
    backend.fail("/download", Fault::Stall);
    backend.send(&[("a.bin", big.as_slice())]).await;
    app.until("the first attempt", |_| backend.requests("/download").len() == 1).await;
    let id: &'static str = app.pending()[0]["id"].as_str().unwrap().to_owned().leak();
    backend.recover();
    backend.fail(id, Fault::HangUp);

    // Another transfer comes through as soon as the silent one ends.
    backend.send(&[("b.txt", b"second")]).await;
    app.until_within(25, "the other transfer", |app| app.log.lock().unwrap().received == [1]).await;

    // Each failure makes the app look offline for a moment. Coming back must not add an attempt,
    // also not after the last one.
    app.until_within(130, "the report", |app| !app.log.lock().unwrap().failed.is_empty()).await;
    tokio::time::sleep(Duration::from_secs(8)).await;
    assert!(app.is_online());
    let attempts = backend.requests(&format!("{id}/files/"));
    let waits: Vec<u64> = attempts.windows(2).map(|pair| (pair[1] - pair[0]).as_secs()).collect();
    assert_eq!(waits.len(), 3, "{waits:?}");
    // The first wait starts after the 15 seconds of silence.
    for (wait, planned) in waits.iter().zip([15 + 10, 30, 60]) {
        assert!((planned - 1..planned + 5).contains(wait), "{waits:?}");
    }
    assert_eq!(app.log.lock().unwrap().failed.len(), 1);

    // The user does not have to wait for anything.
    backend.recover();
    assert_eq!(app.engine.accept(id).await.unwrap(), 1);
    assert_eq!(app.saved(), [("a.bin".to_owned(), big), ("b.txt".to_owned(), b"second".to_vec())]);
}

#[tokio::test(flavor = "multi_thread")]
async fn receives_at_once_into_a_newly_chosen_folder() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.engine.set_save_folder(backend.dir.path().join("gone"));
    app.set_auto_receive(true).await.unwrap();
    app.until_connected().await;
    backend.send(&[("a.txt", b"first")]).await;
    app.until("the transfer", |app| app.pending().len() == 1).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(app.log.lock().unwrap().received.is_empty());

    app.engine.set_save_folder(app.downloads.clone());
    app.engine.check_pending();
    app.until_within(5, "the file", |app| app.log.lock().unwrap().received == [1]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn recovers_from_a_silent_event_stream_and_catches_up() {
    let backend = Backend::start().await;
    backend.fail("/direct-transfers/events", Fault::SilentStream);
    let app = App::approved(&backend).await;
    app.set_auto_receive(true).await.unwrap();
    app.until("the silent stream", |_| !backend.requests("/direct-transfers/events").is_empty()).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    // Let subsequent reconnects succeed while leaving the open silent socket hung.
    backend.recover();
    backend.send(&[("silent.txt", b"recovered")]).await;
    app.until_within(50, "the transfer after silent stream timeout", |app| {
        app.log.lock().unwrap().received == [1]
    })
    .await;
    assert_eq!(app.saved(), [("silent.txt".to_owned(), b"recovered".to_vec())]);
    assert!(app.is_online());
}

/// A connection to the media proxy that stays open between requests, like the one of a player.
struct Player {
    stream: BufReader<TcpStream>,
    /// `/m/<token>`.
    prefix: String,
}

struct Answer {
    status: u16,
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
}

impl Player {
    async fn connect(base: &str) -> Self {
        let (address, token) = base.strip_prefix("http://").unwrap().split_once("/m/").unwrap();
        assert!(address.starts_with("127.0.0.1:"));
        assert!(token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()));
        let stream = BufReader::new(TcpStream::connect(address).await.unwrap());
        Self { stream, prefix: format!("/m/{token}") }
    }

    async fn ask(&mut self, method: &str, address: &str, extra: &str) -> Answer {
        let request = format!("{method} {address} HTTP/1.1\r\nHost: 127.0.0.1\r\n{extra}\r\n");
        self.stream.write_all(request.as_bytes()).await.unwrap();
        self.answer(method).await
    }

    async fn answer(&mut self, method: &str) -> Answer {
        let mut lines = Vec::new();
        loop {
            let mut line = String::new();
            assert!(self.stream.read_line(&mut line).await.unwrap() > 0, "closed inside of a head");
            match line.trim_end() {
                "" => break,
                line => lines.push(line.to_owned()),
            }
        }
        let status = lines[0].split(' ').nth(1).unwrap().parse().unwrap();
        let headers: BTreeMap<_, _> = lines[1..]
            .iter()
            .filter_map(|line| line.split_once(": "))
            .map(|(name, value)| (name.to_lowercase(), value.to_owned()))
            .collect();
        let length = headers.get("content-length").map_or(0, |length| length.parse().unwrap());
        let mut body = vec![0; if method == "HEAD" { 0 } else { length }];
        self.stream.read_exact(&mut body).await.unwrap();
        Answer { status, headers, body }
    }

    async fn get(&mut self, path: &str, range: &str) -> Answer {
        let address = format!("{}{path}", self.prefix);
        self.ask("GET", &address, &format!("Range: {range}\r\n")).await
    }

    async fn is_closed(mut self) -> bool {
        self.stream.read_u8().await.is_err()
    }
}

#[track_caller]
fn assert_piece(answer: &Answer, content: &[u8], first: usize, last: usize) {
    assert_eq!(answer.status, 206);
    assert_eq!(answer.headers["content-type"], "video/mp4");
    assert_eq!(answer.headers["accept-ranges"], "bytes");
    assert_eq!(answer.headers["content-range"], format!("bytes {first}-{last}/{}", content.len()));
    assert!(answer.body == content[first..=last]);
}

/// Uploads a file that the server takes for a video and returns its address there.
async fn upload_video(app: &App, backend: &Backend, content: &[u8]) -> (String, UploadFile) {
    let video =
        UploadFile { mime_type: "video/mp4".into(), ..file(backend.dir.path(), "영상.mp4", content) };
    let sent =
        app.engine.upload_bundle("job", None, "", "", &[], vec![video.clone()], None, None).await.unwrap();
    (sent["bundle"]["files"][0]["videoStreamUrl"].as_str().unwrap().to_owned(), video)
}

#[tokio::test(flavor = "multi_thread")]
async fn streams_videos_over_the_local_proxy() {
    let chunk = MEDIA_CHUNK_BYTES as usize;
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    let content: Vec<u8> = (0..chunk * 2 + 1000).map(|i| (i % 251) as u8).collect();
    let (stream, video) = upload_video(&app, &backend, &content).await;
    let picture = UploadFile { mime_type: "image/png".into(), ..video.clone() };
    let local = Box::new(move |id: &str| match id {
        "7" => Some(video.clone()),
        "8" => Some(picture.clone()),
        _ => None,
    });
    let base = start_media_proxy(app.engine.clone(), local).await.unwrap();
    let mut player = Player::connect(&base).await;
    let address = format!("{}{stream}", player.prefix);

    let head = player.ask("HEAD", &address, "").await;
    assert_eq!((head.status, &head.headers["content-length"]), (200, &content.len().to_string()));
    assert_eq!(head.headers["accept-ranges"], "bytes");
    assert_eq!(head.headers["content-type"], "video/mp4");
    assert_eq!(head.headers["cache-control"], "no-store");
    assert_eq!(player.get(&stream, "bytes=0-1").await.headers["cache-control"], "no-store");
    for _ in 0..50 {
        assert_piece(&player.get(&stream, "bytes=0-1").await, &content, 0, 1);
    }
    assert_piece(&player.get(&stream, "bytes=0-").await, &content, 0, chunk - 1);
    let edge = format!("bytes={}-{}", chunk - 2, chunk + 1);
    assert_piece(&player.get(&stream, &edge).await, &content, chunk - 2, chunk + 1);
    assert_piece(&player.get(&stream, "bytes=-5").await, &content, content.len() - 5, content.len() - 1);
    let beyond = player.get(&stream, &format!("bytes={}-", content.len())).await;
    assert_eq!((beyond.status, beyond.body.len()), (416, 0));
    assert_eq!(beyond.headers["content-range"], format!("bytes */{}", content.len()));
    // Each of the three blocks came from the server once.
    assert_eq!(backend.requests("/video/stream").len(), 3);
    // `ariel://` shares them.
    let shared = app.engine.media(&stream, Some("bytes=9-10")).await.unwrap();
    assert_eq!((shared.status, shared.bytes), (206, content[9..=10].to_vec()));
    assert_eq!(backend.requests("/video/stream").len(), 3);

    let preflight = player.ask("OPTIONS", &address, "").await;
    assert_eq!((preflight.status, preflight.body.len()), (204, 0));
    assert_eq!(preflight.headers["access-control-allow-origin"], "*");
    assert_eq!(preflight.headers["access-control-allow-headers"], "Range");
    assert_eq!(player.ask("DELETE", &address, "").await.status, 405);

    assert_piece(&player.get("/local/7", "bytes=100-199").await, &content, 100, 199);
    let head = player.ask("HEAD", &format!("{}/local/7", player.prefix), "").await;
    assert_eq!((head.status, &head.headers["content-length"]), (200, &content.len().to_string()));
    let prefix = player.prefix.clone();
    let wrong = format!("/m/{}{stream}", "0".repeat(64));
    let refused = [
        wrong,
        format!("/m{stream}"),
        format!("{}{stream}", &prefix[..prefix.len() - 1]),
        stream.clone(),
        "/".into(),
        prefix.clone(),
        format!("{prefix}/local/../7"),
        format!("{prefix}/api/v1/devices/me"),
        format!("{prefix}/api/v1/files/../devices/me"),
        format!("{prefix}{stream}?x=1"),
        format!("{prefix}{stream}/.."),
    ];
    // A file that was not picked, and one that is no video.
    for id in ["9", "8"] {
        assert_eq!(player.get(&format!("/local/{id}"), "bytes=0-1").await.status, 404, "{id}");
        assert_eq!(player.ask("HEAD", &format!("{prefix}/local/{id}"), "").await.status, 404, "{id}");
    }
    for address in refused {
        for method in ["GET", "HEAD", "OPTIONS", "POST"] {
            assert_eq!(player.ask(method, &address, "").await.status, 404, "{method} {address}");
        }
    }

    // Two requests at once are answered in their order.
    let both = format!("GET {address} HTTP/1.1\r\nRange: bytes=1-1\r\n\r\nHEAD {address} HTTP/1.1\r\n\r\n");
    player.stream.write_all(both.as_bytes()).await.unwrap();
    assert_piece(&player.answer("GET").await, &content, 1, 1);
    assert_eq!(player.answer("HEAD").await.status, 200);
    let last = player.ask("GET", &address, "Range: bytes=2-3\r\nConnection: close\r\n").await;
    assert_piece(&last, &content, 2, 3);
    assert_eq!(last.headers["connection"], "close");
    assert!(player.is_closed().await);

    let mut player = Player::connect(&base).await;
    let long = player.ask("GET", &address, &format!("X: {}\r\n", "x".repeat(20_000))).await;
    assert_eq!(long.status, 431);
    assert!(player.is_closed().await);
    let mut player = Player::connect(&base).await;
    player.stream.write_all(b"hello\r\n\r\n").await.unwrap();
    assert_eq!(player.answer("GET").await.status, 400);

    // A player that hangs up in the middle of a piece leaves the others alone.
    for _ in 0..5 {
        let mut player = Player::connect(&base).await;
        let request = format!("GET {address} HTTP/1.1\r\n\r\n");
        player.stream.write_all(request.as_bytes()).await.unwrap();
        player.stream.read_u8().await.unwrap();
    }
    let mut player = Player::connect(&base).await;
    assert_piece(&player.get(&stream, "bytes=0-3").await, &content, 0, 3);
    assert_eq!(backend.requests("/video/stream").len(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn cached_videos_do_not_hide_the_state_of_the_connection() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    app.until_connected().await;
    let (stream, _) = upload_video(&app, &backend, b"0123456789").await;
    let media = |range: &'static str| app.engine.media(&stream, Some(range));
    assert_eq!(media("bytes=0-1").await.unwrap().bytes, b"01");

    backend.go_dark();
    assert!(app.engine.request("GET", "/api/v1/bundles", None).await.is_err());
    assert!(!app.is_online());
    // Nothing was asked of the server, so this says nothing about it.
    assert_eq!(media("bytes=2-3").await.unwrap().bytes, b"23");
    assert!(!app.is_online());

    backend.recover();
    app.until("the connection", App::is_online).await;
    backend.admin("revoke").await;
    app.until("the revocation", |app| app.status() == "REVOKED").await;
    assert_eq!(media("bytes=2-3").await.unwrap_err().status, 403);
}

#[tokio::test(flavor = "multi_thread")]
async fn send_direct_copies_bundle_files_without_modifying_source_bundle_and_reports_save_folder_path() {
    let backend = Backend::start().await;
    let sender = App::approved(&backend).await;
    sender.until_connected().await;

    // Register and approve a distinct peer device using a separate data directory
    let peer_home = backend.dir.path().join("peer-home");
    let peer_engine = Engine::new(
        EngineConfig {
            data_dir: backend.dir.path().join("peer-app"),
            downloads_dir: peer_home.join("Downloads"),
            home_dir: peer_home,
            os_name: "macOS 26".into(),
            computer_name: "Peer Mac".into(),
            app_version: "1.0.0".into(),
            update_target: "darwin-aarch64".into(),
            fallback_ports: Vec::new(),
            allow_local_http: true,
        },
        Box::new(Host::default()),
    )
    .unwrap();
    peer_engine.register(Some(&backend.proxy), "수신 맥북").await.unwrap();
    let devices = backend.get("/api/v1/admin/devices").await;
    let peer_id =
        devices["items"].as_array().unwrap().iter().find(|item| item["name"] == "수신 맥북").unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
    let approve = backend
        .http
        .post(format!("{}/api/v1/admin/devices/{peer_id}/approve", backend.internal))
        .header("X-Ariel-Admin", "1")
        .send()
        .await
        .unwrap();
    assert!(approve.status().is_success());

    // Default save folder path points to Downloads/ArielDrop and tracks custom selection
    assert!(sender.engine.save_folder_path().ends_with("ArielDrop"));
    let custom = sender.downloads.join("custom-save");
    sender.engine.set_save_folder(custom.clone());
    assert_eq!(sender.engine.save_folder_path(), custom);

    std::fs::create_dir_all(&sender.downloads).unwrap();
    let file_path = sender.downloads.join("memo.txt");
    std::fs::write(&file_path, b"from-bundle").unwrap();
    let uploaded = sender
        .engine
        .upload_bundle(
            "up-bundle-1",
            None,
            "공유 묶음",
            "",
            &[],
            vec![UploadFile {
                path: file_path,
                name: "memo.txt".into(),
                mime_type: "text/plain".into(),
                size: 11,
            }],
            None,
            None,
        )
        .await
        .unwrap();
    let bundle_id = uploaded["bundle"]["id"].as_str().unwrap().to_owned();
    let file_id = uploaded["bundle"]["files"][0]["id"].as_str().unwrap().to_owned();

    let targets = sender.engine.request("GET", "/api/v1/direct-transfers/targets", None).await.unwrap();
    let target_id = targets["items"][0]["id"].as_str().unwrap().to_owned();
    assert_eq!(target_id, peer_id);

    let sent = sender
        .engine
        .send_direct("direct-bundle-1", &target_id, Some((&bundle_id, &[file_id])), Vec::new(), None, None)
        .await
        .unwrap();
    assert_eq!(sent["transfer"]["files"].as_array().unwrap().len(), 1);
    assert_eq!(sent["transfer"]["files"][0]["originalName"], "memo.txt");

    // Original bundle remains intact on the server
    let listed = sender.engine.request("GET", "/api/v1/bundles", None).await.unwrap();
    assert_eq!(listed["items"].as_array().unwrap().len(), 1);
    assert_eq!(listed["items"][0]["id"], bundle_id);
}

#[tokio::test(flavor = "multi_thread")]
async fn takes_the_media_of_posts_along_and_leaves_none_behind() {
    let backend = Backend::start().await;
    let app = App::approved(&backend).await;
    let post = |id: &str| format!("https://bsky.app/profile/artist.example/post/{id}");
    let staged = |job: &Value| {
        let (job, file) = (job["jobId"].as_str().unwrap(), job["files"][0]["id"].as_str().unwrap());
        format!("/api/v1/sns/jobs/{job}/files/{file}")
    };

    let job = app.engine.extract_sns("job", &post("two")).await.unwrap();
    assert_eq!((&job["provider"], job["files"].as_array().unwrap().len()), (&json!("bluesky"), 2));
    let picture = app.engine.media(&format!("{}/thumbnail", staged(&job)), None).await.unwrap();
    assert_eq!((picture.status, picture.media_type.as_str()), (200, "image/webp"));
    let picture = app.engine.media(&format!("{}/preview", staged(&job)), None).await.unwrap();
    assert!(picture.media_type.starts_with("image/") && !picture.bytes.is_empty());

    // Nothing but media, then media around a file of this computer.
    let (first, second) = (&job["files"][0]["id"], &job["files"][1]["id"]);
    let sources = json!([{ "jobId": job["jobId"], "fileIds": [first, second] }]).to_string();
    let only = app
        .engine
        .upload_bundle("job", None, "", "", &[], Vec::new(), Some(sources.clone()), None)
        .await
        .unwrap();
    assert_eq!(only["bundle"]["files"].as_array().unwrap().len(), 2);
    let local = file(backend.dir.path(), "local.txt", b"local");
    let order = json!([
        { "kind": "sns", "jobId": job["jobId"], "fileId": second },
        { "kind": "local", "index": 0 },
        { "kind": "sns", "jobId": job["jobId"], "fileId": first },
    ]);
    let mixed = app
        .engine
        .upload_bundle("job", None, "", "", &[], vec![local], Some(sources), Some(order.to_string()))
        .await
        .unwrap();
    let files = mixed["bundle"]["files"].as_array().unwrap();
    let names: Vec<_> = files.iter().map(|file| file["originalName"].as_str().unwrap()).collect();
    assert_eq!(
        names,
        ["bluesky_artist_example_two_02.png", "local.txt", "bluesky_artist_example_two_01.png"]
    );

    let delete = format!("/api/v1/sns/jobs/{}", job["jobId"].as_str().unwrap());
    assert_eq!(app.engine.request("DELETE", &delete, None).await.unwrap()["deleted"], true);
    let gone = app.engine.request("DELETE", &delete, None).await.unwrap_err();
    assert_eq!((gone.status, gone.code.as_str()), (404, "SNS_JOB_NOT_FOUND"));

    // The global shortcut sends all of a post. The refused target must not leave the media behind.
    let deletions = || backend.requests("DELETE /api/v1/sns/jobs/").len();
    let before = deletions();
    let refused = app.engine.send_sns_link("job", "nobody", &post("two")).await.unwrap_err();
    assert_eq!(refused.code, "TARGET_DEVICE_NOT_FOUND");
    assert_eq!(deletions(), before + 1);

    // Direct save puts all media into the direct-transfer save folder and cleans up the staging job.
    let save_dir = backend.dir.path().join("sns-direct-save");
    std::fs::create_dir(&save_dir).unwrap();
    app.engine.set_save_folder(save_dir.clone());
    let before_save = deletions();
    let saved_media = app.engine.save_sns_link("save-job", &post("two")).await.unwrap();
    assert_eq!(saved_media.folder, save_dir);
    assert_eq!(saved_media.count, 2);
    assert_eq!(deletions(), before_save + 1);
    let mut saved_names: Vec<_> = std::fs::read_dir(&save_dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    saved_names.sort();
    assert_eq!(
        saved_names,
        ["bluesky_artist_example_two_01.png", "bluesky_artist_example_two_02.png"]
    );

    // When a file download fails mid-way, no partial file stays on disk and the staging job is deleted.
    let fail_dir = backend.dir.path().join("sns-direct-save-fail");
    std::fs::create_dir(&fail_dir).unwrap();
    app.engine.set_save_folder(fail_dir.clone());
    let before_fail = deletions();
    backend.fail("GET /api/v1/sns/jobs/", Fault::Stall);
    let failed_save = app.engine.save_sns_link("save-fail", &post("two")).await.unwrap_err();
    assert!(failed_save.is_network());
    assert_eq!(deletions(), before_fail + 1);
    let leftovers: Vec<_> = std::fs::read_dir(&fail_dir).unwrap().collect();
    assert!(leftovers.is_empty(), "partial files remained after failed save");

    // A post that needs a login says nothing about this device.
    let denied = app.engine.extract_sns("job", "https://www.pixiv.net/artworks/1").await.unwrap_err();
    assert_eq!((denied.status, denied.code.as_str()), (401, "SNS_AUTH_REQUIRED"));
    assert!(denied.message.contains("Pixiv 로그인"), "{}", denied.message);
    assert_eq!((app.status().as_str(), app.is_online()), ("APPROVED", true));

    let session = json!({ "phpSessId": "1234_example", "accountHint": "user_1234" });
    let saved = app.engine.request("PUT", "/api/v1/sns/sessions/pixiv", Some(session)).await.unwrap();
    assert_eq!(saved["pixiv"]["accountHint"], "user_1234");
    let removed = app.engine.request("DELETE", "/api/v1/sns/sessions/pixiv", None).await.unwrap();
    assert_eq!(removed["pixiv"]["connected"], false);
}

#[tokio::test(flavor = "multi_thread")]
async fn gives_up_a_post_and_never_sends_its_media_twice() {
    let backend = Backend::start().await;
    drop(App::approved(&backend).await);
    let other = backend.other_port().await;
    let app = App::open_on(&backend, None, vec![other]);
    let post = |id: &str| format!("https://bsky.app/profile/artist.example/post/{id}");

    let engine = app.engine.clone();
    let slow = post("slow");
    let extraction = tokio::spawn(async move { engine.extract_sns("slow", &slow).await });
    tokio::time::sleep(Duration::from_millis(500)).await;
    app.engine.cancel("slow");
    assert_eq!(extraction.await.unwrap().unwrap_err().code, "UPLOAD_ABORTED");

    let job = app.engine.extract_sns("job", &post("two")).await.unwrap();
    let sources = json!([{ "jobId": job["jobId"], "fileIds": [job["files"][0]["id"]] }]).to_string();
    // The server keeps the upload, only its answer is lost.
    backend.fail("POST /api/v1/bundles", Fault::LoseAnswer);
    let lost = app.engine.upload_bundle("job", None, "", "", &[], Vec::new(), Some(sources), None).await;
    assert!(lost.unwrap_err().is_network());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(backend.get("/api/v1/bundles").await["total"], 1);
}
