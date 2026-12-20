use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

use crate::Result;

const MAX_NAME_BYTES: usize = 200;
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
    fn numbers_taken_names() {
        let dir = Path::new("/d");
        let taken = [dir.join("a.txt"), dir.join("a (1).txt"), dir.join(".env")];
        let is_taken = |path: &Path| taken.iter().any(|t| t == path);
        assert_eq!(unique_path(dir, "a.txt", is_taken), dir.join("a (2).txt"));
        assert_eq!(unique_path(dir, ".env", is_taken), dir.join(".env (1)"));
        assert_eq!(unique_path(dir, "b.txt", is_taken), dir.join("b.txt"));
    }
}
