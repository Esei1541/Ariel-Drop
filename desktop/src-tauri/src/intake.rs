//! Collects files passed through OS context menus, macOS Quick Actions, or CLI arguments.

use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::{
    commands::{self, PickedFile},
    window,
};

/// Windows Explorer invokes the shell verb once per selected file. Grouping arrivals within this window
/// turns multi-file selections into one upload or direct-transfer list.
const BATCH_WINDOW: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IntakeMode {
    Upload,
    Direct,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubmitOutcome {
    /// No file-intake flags or paths were present (regular app launch).
    NoIntakeArgs,
    /// Intake arguments were present, but no readable regular files remained (folders or missing files).
    IgnoredEmpty,
    /// One or more regular files were accepted and scheduled for dispatch.
    Scheduled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalIntake {
    pub mode: IntakeMode,
    pub files: Vec<PickedFile>,
}

struct PendingBatch {
    mode: IntakeMode,
    paths: Vec<PathBuf>,
    generation: u64,
}

#[derive(Default)]
struct DeliveryQueue {
    frontend_ready: bool,
    queued: Vec<ExternalIntake>,
}

#[derive(Default)]
pub struct IntakeState {
    batch: Mutex<Option<PendingBatch>>,
    delivery: Mutex<DeliveryQueue>,
}

/// Parses CLI args (including `argv[0]`) into `(saw_intake_flag, mode, paths)`.
pub fn parse_cli_args<I, S>(args: I) -> Option<(IntakeMode, Vec<PathBuf>)>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let (saw_flag, mode, paths) = parse_cli_raw(args);
    if !saw_flag && paths.is_empty() {
        None
    } else {
        Some((mode, paths))
    }
}

fn parse_cli_raw<I, S>(args: I) -> (bool, IntakeMode, Vec<PathBuf>)
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut saw_flag = false;
    let mut mode = IntakeMode::Upload;
    let mut paths = Vec::new();
    let mut literal_paths = false;
    for raw in args.into_iter().skip(1) {
        let arg = raw.as_ref();
        if !literal_paths {
            match arg {
                "--" => {
                    literal_paths = true;
                    continue;
                }
                "--upload" => {
                    saw_flag = true;
                    mode = IntakeMode::Upload;
                    continue;
                }
                "--direct" => {
                    saw_flag = true;
                    mode = IntakeMode::Direct;
                    continue;
                }
                "--hidden" => continue,
                _ if arg.starts_with("--") => continue,
                _ => {}
            }
        }
        if !arg.is_empty() {
            paths.push(PathBuf::from(arg));
        }
    }
    (saw_flag, mode, paths)
}

fn resolve_paths(paths: Vec<PathBuf>, cwd: Option<&Path>) -> Vec<PathBuf> {
    paths
        .into_iter()
        .map(|path| {
            if path.is_relative() {
                cwd.map_or(path.clone(), |base| base.join(&path))
            } else {
                path
            }
        })
        .collect()
}

fn append_unique(target: &mut Vec<PathBuf>, incoming: Vec<PathBuf>) {
    for path in incoming {
        if !target.iter().any(|existing| existing == &path) {
            target.push(path);
        }
    }
}

/// Accepts raw CLI args from startup or `tauri-plugin-single-instance`, resolving relative paths
/// against `cwd` when provided.
pub fn submit_args<I, S>(app: &AppHandle, args: I, cwd: Option<&Path>) -> SubmitOutcome
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let Some((mode, raw_paths)) = parse_cli_args(args) else {
        return SubmitOutcome::NoIntakeArgs;
    };
    let resolved = resolve_paths(raw_paths, cwd);
    if submit_paths(app, mode, resolved) {
        SubmitOutcome::Scheduled
    } else {
        SubmitOutcome::IgnoredEmpty
    }
}

/// Accepts explicit file paths for `mode`, ignoring folders and missing paths.
pub fn submit_paths(app: &AppHandle, mode: IntakeMode, paths: Vec<PathBuf>) -> bool {
    let regular: Vec<PathBuf> = paths.into_iter().filter(|path| path.is_file()).collect();
    if regular.is_empty() {
        return false;
    }
    let state = app.state::<IntakeState>();
    let (flushed, generation) = {
        let mut batch = state.batch.lock().unwrap();
        let flushed = match batch.as_ref() {
            Some(existing) if existing.mode != mode => batch.take(),
            _ => None,
        };
        let generation = match batch.as_mut() {
            Some(existing) => {
                append_unique(&mut existing.paths, regular);
                existing.generation += 1;
                existing.generation
            }
            None => {
                *batch = Some(PendingBatch { mode, paths: regular, generation: 1 });
                1
            }
        };
        (flushed, generation)
    };
    if let Some(previous) = flushed {
        dispatch(app, previous.mode, previous.paths);
    }

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(BATCH_WINDOW).await;
        let ready = {
            let state = handle.state::<IntakeState>();
            let mut batch = state.batch.lock().unwrap();
            if batch.as_ref().is_some_and(|pending| pending.generation == generation) {
                batch.take()
            } else {
                None
            }
        };
        if let Some(ready) = ready {
            dispatch(&handle, ready.mode, ready.paths);
        }
    });
    true
}

fn dispatch(app: &AppHandle, mode: IntakeMode, paths: Vec<PathBuf>) {
    let files = commands::register_files(app, paths);
    if files.is_empty() {
        return;
    }
    let intake = ExternalIntake { mode, files };
    let state = app.state::<IntakeState>();
    // Hold the delivery lock across ready check and push so take_queued cannot miss an item.
    let emit_now = {
        let mut delivery = state.delivery.lock().unwrap();
        if delivery.frontend_ready {
            Some(intake)
        } else {
            delivery.queued.push(intake);
            None
        }
    };
    window::open_for_intake(app);
    if let Some(intake) = emit_now {
        let _ = app.emit_to("main", "external-files", json!(intake));
    }
}

/// Marks the frontend ready for live `external-files` events and returns any cold-start batches.
pub fn take_queued(app: &AppHandle) -> Vec<ExternalIntake> {
    let state = app.state::<IntakeState>();
    let mut delivery = state.delivery.lock().unwrap();
    delivery.frontend_ready = true;
    std::mem::take(&mut delivery.queued)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_upload_and_direct_cli_args() {
        assert_eq!(parse_cli_args(["ArielDrop", "--hidden"]), None);
        assert_eq!(parse_cli_args(["ArielDrop", "--upload"]), Some((IntakeMode::Upload, vec![])));
        assert_eq!(
            parse_cli_args(["ArielDrop", "--upload", "/tmp/a.png", "/tmp/b.pdf"]),
            Some((IntakeMode::Upload, vec![PathBuf::from("/tmp/a.png"), PathBuf::from("/tmp/b.pdf")]))
        );
        assert_eq!(
            parse_cli_args(["ArielDrop", "--direct", "/tmp/photo.jpg"]),
            Some((IntakeMode::Direct, vec![PathBuf::from("/tmp/photo.jpg")]))
        );
        assert_eq!(
            parse_cli_args(["ArielDrop", "/tmp/plain.txt"]),
            Some((IntakeMode::Upload, vec![PathBuf::from("/tmp/plain.txt")]))
        );
        assert_eq!(
            parse_cli_args(["ArielDrop", "--direct", "--", "--weird-name.txt"]),
            Some((IntakeMode::Direct, vec![PathBuf::from("--weird-name.txt")]))
        );
    }

    #[test]
    fn resolves_relative_paths_against_caller_cwd() {
        let cwd = Path::new("/tmp/caller");
        let resolved = resolve_paths(vec![PathBuf::from("./a.txt"), PathBuf::from("/abs/b.txt")], Some(cwd));
        assert_eq!(resolved, vec![PathBuf::from("/tmp/caller/./a.txt"), PathBuf::from("/abs/b.txt")]);
    }

    #[test]
    fn deduplicates_batched_paths_keeping_order() {
        let mut target = vec![PathBuf::from("/tmp/a.png"), PathBuf::from("/tmp/b.png")];
        append_unique(&mut target, vec![PathBuf::from("/tmp/b.png"), PathBuf::from("/tmp/c.png")]);
        assert_eq!(
            target,
            vec![PathBuf::from("/tmp/a.png"), PathBuf::from("/tmp/b.png"), PathBuf::from("/tmp/c.png")]
        );
    }
}
