//! Runs the engine against the real backend. Build it first: `pnpm --dir backend run build`.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};

use ariel_core::{Engine, EngineConfig, EngineHost, Transfer, UploadFile};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    process::{Child, Command},
};

/// What the proxy does to requests whose first line contains the given text.
#[derive(Clone)]
enum Fault {
    HangUp,
    /// The server gets the request, but its answer never arrives.
    LoseAnswer,
    Refuse(&'static str),
}

type Faults = Arc<Mutex<BTreeMap<&'static str, Fault>>>;

struct Backend {
    _child: Child,
    internal: String,
    external: String,
    proxy: String,
    faults: Faults,
    dir: tempfile::TempDir,
    http: reqwest::Client,
}

/// Forwards to the backend, one request per connection, except where a fault says otherwise.
async fn start_proxy(upstream: &str, faults: Faults) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let upstream = upstream.trim_start_matches("http://").to_owned();
    tokio::spawn(async move {
        loop {
            let (mut client, _) = listener.accept().await.unwrap();
            let (upstream, faults) = (upstream.clone(), faults.clone());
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
                let fault = faults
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
                    Some(Fault::LoseAnswer) | None => {}
                }
                let head = text.replacen("\r\n", "\r\nConnection: close\r\n", 1);
                let mut server = TcpStream::connect(upstream).await.unwrap();
                server.write_all(head.as_bytes()).await.unwrap();
                if fault.is_none() {
                    let _ = tokio::io::copy_bidirectional(&mut client, &mut server).await;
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
        let faults = Faults::default();
        let external = addresses["external"].as_str().unwrap().to_owned();
        Self {
            _child: child,
            internal: addresses["internal"].as_str().unwrap().to_owned(),
            proxy: start_proxy(&external, faults.clone()).await,
            external,
            faults,
            dir,
            http: reqwest::Client::new(),
        }
    }

    fn fail(&self, part: &'static str, fault: Fault) {
        self.faults.lock().unwrap().insert(part, fault);
    }

    fn recover(&self) {
        self.faults.lock().unwrap().clear();
    }

    /// A second port that reaches the same server without faults.
    async fn other_port(&self) -> u16 {
        let address = start_proxy(&self.external, Faults::default()).await;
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
        };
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
    fn received(&self, transfer: &Transfer) {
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

    async fn until(&self, what: &str, done: impl Fn(&Self) -> bool) {
        for _ in 0..300 {
            if done(self) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("timed out waiting for {what}: {}", self.engine.snapshot());
    }

    /// Waits until this many files are saved and telling the server about them has failed. A request
    /// still under way could reach the server after the test let it answer again.
    async fn until_unconfirmed(&self, count: usize) {
        let done = |app: &Self| app.saved().len() == count && app.engine.snapshot()["receiving"].is_null();
        self.until("files without a confirmation", done).await;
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
    assert_eq!(app.engine.request("GET", "/api/v1/storage").await.unwrap_err().code, "DEVICE_PENDING");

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
    let result = app.engine.upload_bundle("job", " 주말 여행 ", "", files).await.unwrap();
    assert_eq!(result["bundle"]["title"], "주말 여행");
    let bundles = app.engine.request("GET", "/api/v1/bundles?limit=50&offset=0").await.unwrap();
    let bundle = &bundles["items"][0];
    assert_eq!(bundle["files"][0]["originalName"], "여행 \"사진\" 1.png");
    assert_eq!(bundle["files"][1]["size"], 0);

    let url = bundle["files"][0]["downloadUrl"].as_str().unwrap();
    assert_eq!(app.engine.download(url, "여행 \"사진\" 1.png").await.unwrap().name, "여행 _사진_ 1.png");
    assert_eq!(app.engine.download(url, "여행 \"사진\" 1.png").await.unwrap().name, "여행 _사진_ 1 (1).png");
    let archive = bundle["archiveUrl"].as_str().unwrap();
    assert_eq!(app.engine.download(archive, "주말 여행.zip").await.unwrap().name, "주말 여행.zip");
    let saved = app.saved();
    assert_eq!(saved.len(), 3);
    assert!(saved.iter().any(|(name, content)| name == "여행 _사진_ 1.png" && *content == big));

    let path = format!("/api/v1/bundles/{}", bundle["id"].as_str().unwrap());
    assert_eq!(app.engine.request("DELETE", &path).await.unwrap()["deleted"], true);
    for (method, path) in [
        ("GET", "/api/v1/admin/devices"),
        ("DELETE", "/api/v1/devices/me"),
        ("GET", "/api/v1/storage/../admin/devices"),
        ("DELETE", "/api/v1/bundles/..%2fadmin"),
    ] {
        assert_eq!(app.engine.request(method, path).await.unwrap_err().code, "FORBIDDEN", "{path}");
    }
    assert!(app.engine.image("/api/v1/bundles/x/archive").await.is_err());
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
    let error = app.engine.upload_bundle("shrinks", "", "", vec![source]).await.unwrap_err();
    assert_eq!(error.code, "INVALID_FILE");

    let source = file(backend.dir.path(), "영상.mp4", &vec![1u8; 30_000_000]);
    let engine = app.engine.clone();
    let upload = tokio::spawn(async move { engine.upload_bundle("stop", "", "", vec![source]).await });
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
    assert!(app.engine.request("GET", "/api/v1/storage").await.unwrap_err().is_network());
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
    assert!(app.engine.upload_bundle("job", "", "", vec![source]).await.unwrap_err().is_network());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(backend.get("/api/v1/bundles").await["total"], 1);
    let empty = file(backend.dir.path(), "empty.txt", b"");
    assert!(app.engine.upload_bundle("job", "", "", vec![empty]).await.unwrap_err().is_network());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(backend.get("/api/v1/bundles").await["total"], 2);

    backend.fail("/api/v1/", Fault::HangUp);
    assert_eq!(app.engine.request("GET", "/api/v1/bundles").await.unwrap()["total"], 2);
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
