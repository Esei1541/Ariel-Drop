use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime},
};

use crate::Result;

const MAX_NAME_BYTES: usize = 200;
/// How far the clock of a network drive may be ahead.
const CLOCK_DIFFERENCE: Duration = Duration::from_secs(5 * 60);
const RESERVED: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];

fn is_reserved(stem: &str) -> bool {
    let upper = stem.trim_end().to_ascii_uppercase();
    RESERVED.contains(&upper.as_str())
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && matches!(upper.as_bytes()[3], b'1'..=b'9'))
}

/// `name.ext` split before the last dot. A leading dot does not start an extension.
fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    }
}

fn truncate_at_char(value: &str, max: usize) -> &str {
    let mut end = value.len().min(max);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

/// A name every supported file system accepts, without any folder part.
pub fn sanitize(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']);
    if cleaned.is_empty() {
        return "file".into();
    }
    let (stem, ext) = split_extension(cleaned);
    let ext = if ext.len() > MAX_NAME_BYTES / 2 { "" } else { ext };
    let stem = truncate_at_char(stem, MAX_NAME_BYTES - ext.len());
    let first_part = stem.split('.').next().unwrap_or(stem);
    let prefix = if is_reserved(first_part) { "_" } else { "" };
    format!("{prefix}{stem}{ext}")
}

/// `name.ext`, or `name (1).ext` and so on while the name is taken.
fn unique_path(dir: &Path, name: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let first = dir.join(name);
    if !taken(&first) {
        return first;
    }
    let (stem, ext) = split_extension(name);
    (1u32..)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|path| !taken(path))
        .expect("an unused number exists")
}

/// Finding a free name and taking it must not mix with another file that finishes meanwhile:
/// a rename replaces whatever has the name.
static NAMING: Mutex<()> = Mutex::new(());

/// Gives a finished download its final name. `before` runs once the name is chosen.
pub fn place(
    partial: &Path,
    folder: &Path,
    name: &str,
    before: impl FnOnce(&Path) -> Result<()>,
) -> Result<PathBuf> {
    let _guard = NAMING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let target = unique_path(folder, &sanitize(name), |path| path.exists());
    before(&target)?;
    std::fs::rename(partial, &target).map_err(crate::client::disk_error)?;
    Ok(target)
}

/// Tells the content of a file apart from what replaced it later.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stamp {
    modified: Option<SystemTime>,
    size: u64,
}

pub fn stamp(path: &Path) -> Option<Stamp> {
    let metadata = std::fs::metadata(path).ok()?;
    Some(Stamp { modified: metadata.modified().ok(), size: metadata.len() })
}

/// The file the user agreed to replace in a dialog that opened at `asked`. A newer file may have come
/// after the answer, so it does not count. A time far ahead says nothing: the file was made in another time
/// zone, for example.
pub fn agreed(path: &Path, asked: SystemTime) -> Option<Stamp> {
    let metadata = std::fs::metadata(path).ok()?;
    let latest = SystemTime::now() + CLOCK_DIFFERENCE;
    let newer = |time: std::io::Result<SystemTime>| time.is_ok_and(|time| time > asked && time < latest);
    if newer(metadata.modified()) || newer(metadata.created()) {
        return None;
    }
    stamp(path)
}

/// Gives a finished download its name, or one with a number. Never replaces a file, not even one that
/// another program makes at the same moment.
pub fn place_new(partial: &Path, folder: &Path, name: &str) -> Result<PathBuf> {
    let _guard = NAMING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let target = loop {
        let target = unique_path(folder, name, |path| path.exists());
        // Takes the name with an empty file, which the rename then replaces.
        match std::fs::File::create_new(&target) {
            Ok(_) => break target,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && target.exists() => {}
            Err(error) => return Err(crate::client::disk_error(error)),
        }
    };
    std::fs::rename(partial, &target).map_err(|error| {
        let _ = std::fs::remove_file(&target);
        crate::client::disk_error(error)
    })?;
    Ok(target)
}

/// Gives a finished download the name the user chose. Only the file the user agreed to replace is
/// replaced. Whatever took the name since then stays, and the download gets a number.
pub fn place_at(partial: &Path, chosen: &Path, replaced: Option<Stamp>) -> Result<PathBuf> {
    {
        let _guard = NAMING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if replaced.is_some() && stamp(chosen) == replaced {
            std::fs::rename(partial, chosen).map_err(crate::client::disk_error)?;
            return Ok(chosen.to_owned());
        }
    }
    let name = chosen.file_name().unwrap_or_default().to_string_lossy();
    place_new(partial, chosen.parent().unwrap_or(Path::new("")), &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_names_for_windows_and_macos() {
        assert_eq!(sanitize("../../여행 사진.png"), "여행 사진.png");
        assert_eq!(sanitize("a\\b:c?.txt"), "b_c_.txt");
        assert_eq!(sanitize("CON"), "_CON");
        assert_eq!(sanitize("com1.tar.gz"), "_com1.tar.gz");
        assert_eq!(sanitize("console.log"), "console.log");
        assert_eq!(sanitize("보고서. . "), "보고서");
        assert_eq!(sanitize(".."), "file");
        assert_eq!(sanitize(".gitignore"), ".gitignore");
        let long = sanitize(&format!("{}.jpeg", "가".repeat(300)));
        assert!(long.len() <= MAX_NAME_BYTES && long.ends_with("가.jpeg"));
    }

    #[test]
    fn replaces_only_what_the_user_agreed_to() {
        let dir = tempfile::tempdir().unwrap();
        let path = |name: &str| dir.path().join(name);
        let read = |name: &str| std::fs::read_to_string(path(name)).unwrap();
        let download = |content: &str| {
            std::fs::write(path("part"), content).unwrap();
            path("part")
        };
        let before = SystemTime::now() - Duration::from_secs(5);
        std::fs::write(path("a.txt"), "old").unwrap();
        assert_eq!(agreed(&path("a.txt"), before), None);
        let agreed = agreed(&path("a.txt"), SystemTime::now() + Duration::from_secs(5));
        assert!(agreed.is_some());
        let far_ahead = SystemTime::now() + Duration::from_secs(9 * 60 * 60);
        let dated = std::fs::File::create(path("dated.txt")).unwrap();
        dated.set_modified(far_ahead).unwrap();
        let asked = SystemTime::now() + Duration::from_secs(1);
        assert!(super::agreed(&path("dated.txt"), asked).is_some());
        assert_eq!(place_at(&download("first"), &path("a.txt"), agreed).unwrap(), path("a.txt"));
        assert_eq!(read("a.txt"), "first");
        // The same answer does not cover the file that is there by now.
        assert_eq!(place_at(&download("second"), &path("a.txt"), agreed).unwrap(), path("a (1).txt"));
        assert_eq!((read("a.txt"), read("a (1).txt")), ("first".into(), "second".into()));

        assert_eq!(place_at(&download("new"), &path("b.txt"), None).unwrap(), path("b.txt"));
        assert_eq!(place_at(&download("late"), &path("b.txt"), None).unwrap(), path("b (1).txt"));
        assert_eq!(read("b.txt"), "new");
    }

    #[test]
    fn numbers_taken_names() {
        let dir = Path::new("/d");
        let taken = [dir.join("a.txt"), dir.join("a (1).txt"), dir.join(".env")];
        let is_taken = |path: &Path| taken.iter().any(|t| t == path);
        assert_eq!(unique_path(dir, "a.txt", is_taken), dir.join("a (2).txt"));
        assert_eq!(unique_path(dir, ".env", is_taken), dir.join(".env (1)"));
        assert_eq!(unique_path(dir, "b.txt", is_taken), dir.join("b.txt"));
    }
}
