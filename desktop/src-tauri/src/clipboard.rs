//! Copied files, captured pictures and texts of the system clipboard.

use std::{
    io,
    path::{Path, PathBuf},
};

use ariel_core::UploadFile;
use chrono::{DateTime, Local};

/// Where pasted pictures wait inside the data folder until the page lets go of them.
pub const FOLDER: &str = "clipboard";

/// More of a copied text is never looked at. Only links are of use.
const MAX_TEXT_CHARS: usize = 16 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum ClipboardContent {
    Files(Vec<PathBuf>),
    Image { width: u32, height: u32, rgba: Vec<u8> },
    Text(String),
    Empty,
}

/// Whatever cannot be read counts as empty, for example while another program holds the clipboard.
pub fn read_system_clipboard() -> ClipboardContent {
    let Ok(mut clipboard) = arboard::Clipboard::new() else { return ClipboardContent::Empty };
    match clipboard.get().file_list() {
        Ok(paths) if !paths.is_empty() => return regular_files(paths),
        // Copied files may bring a picture such as their icon, which is not what the user copied.
        Err(arboard::Error::ClipboardOccupied) => return ClipboardContent::Empty,
        _ => {}
    }
    match clipboard.get_image() {
        Ok(image) => picture(image.width, image.height, image.bytes.into_owned()),
        Err(arboard::Error::ClipboardOccupied) => ClipboardContent::Empty,
        Err(_) => clipboard.get_text().map_or(ClipboardContent::Empty, |copied| text(&copied)),
    }
}

pub fn text(copied: &str) -> ClipboardContent {
    let copied = copied.trim();
    if copied.is_empty() {
        ClipboardContent::Empty
    } else {
        ClipboardContent::Text(copied.chars().take(MAX_TEXT_CHARS).collect())
    }
}

/// Leaves out folders and files that are gone.
pub fn regular_files(paths: Vec<PathBuf>) -> ClipboardContent {
    let files: Vec<_> = paths.into_iter().filter(|path| path.is_file()).collect();
    if files.is_empty() {
        ClipboardContent::Empty
    } else {
        ClipboardContent::Files(files)
    }
}

fn picture(width: usize, height: usize, rgba: Vec<u8>) -> ClipboardContent {
    let complete = width > 0 && height > 0 && rgba.len() == width * height * 4;
    match (u32::try_from(width), u32::try_from(height)) {
        (Ok(width), Ok(height)) if complete => ClipboardContent::Image { width, height, rgba },
        _ => ClipboardContent::Empty,
    }
}

pub fn encode_rgba_to_png(width: u32, height: u32, rgba: &[u8]) -> io::Result<Vec<u8>> {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(io::Error::other)?;
    writer.write_image_data(rgba).map_err(io::Error::other)?;
    writer.finish().map_err(io::Error::other)?;
    Ok(png)
}

/// Writes the picture into `dir` under a name of its own. The user gets to see the time instead.
pub fn save_clipboard_image(
    dir: &Path,
    width: u32,
    height: u32,
    rgba: &[u8],
    now: DateTime<Local>,
) -> io::Result<UploadFile> {
    let png = encode_rgba_to_png(width, height, rgba)?;
    std::fs::create_dir_all(dir)?;
    let path = dir.join(format!("paste-{}.png", uuid::Uuid::new_v4()));
    if let Err(error) = std::fs::write(&path, &png) {
        let _ = std::fs::remove_file(&path);
        return Err(error);
    }
    Ok(UploadFile { path, name: capture_name(now), mime_type: "image/png".into(), size: png.len() as u64 })
}

fn capture_name(now: DateTime<Local>) -> String {
    now.format("캡처 %Y-%m-%d %H%M%S.png").to_string()
}

/// The name itself, or `name (2).png` and so on while `taken` already has it.
pub fn free_name(name: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(name) {
        return name.to_owned();
    }
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) => (stem, format!(".{extension}")),
        None => (name, String::new()),
    };
    let mut number = 2u32;
    loop {
        let numbered = format!("{stem} ({number}){extension}");
        if !taken(&numbered) {
            return numbered;
        }
        number += 1;
    }
}

/// Clears what an earlier run left behind.
pub fn cleanup_dir(dir: &Path) {
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    fn temporary_folder() -> PathBuf {
        let folder = std::env::temp_dir().join(format!("ariel-clipboard-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        folder
    }

    /// Every pixel differs, also in how transparent it is.
    fn pixels(width: u32, height: u32) -> Vec<u8> {
        (0..width * height).flat_map(|i| [i as u8, (i * 3) as u8, (i * 7) as u8, (i * 11) as u8]).collect()
    }

    fn decode(png: &[u8]) -> (u32, u32, Vec<u8>) {
        let mut reader = png::Decoder::new(io::Cursor::new(png)).read_info().unwrap();
        let (width, height) = (reader.info().width, reader.info().height);
        let mut rgba = vec![0; width as usize * height as usize * 4];
        let frame = reader.next_frame(&mut rgba).unwrap();
        assert_eq!((frame.color_type, frame.bit_depth), (png::ColorType::Rgba, png::BitDepth::Eight));
        (width, height, rgba)
    }

    #[test]
    fn keeps_every_pixel_of_a_picture() {
        let rgba = pixels(17, 9);
        let png = encode_rgba_to_png(17, 9, &rgba).unwrap();
        assert_eq!(decode(&png), (17, 9, rgba.clone()));
        assert!(encode_rgba_to_png(17, 10, &rgba).is_err());
        assert!(encode_rgba_to_png(0, 0, &[]).is_err());
    }

    #[test]
    fn takes_only_complete_pictures() {
        let image = ClipboardContent::Image { width: 2, height: 1, rgba: vec![9; 8] };
        assert_eq!(picture(2, 1, vec![9; 8]), image);
        assert_eq!(picture(2, 1, vec![9; 7]), ClipboardContent::Empty);
        assert_eq!(picture(0, 1, Vec::new()), ClipboardContent::Empty);
    }

    #[test]
    fn takes_a_piece_of_a_text() {
        assert_eq!(text(" \n"), ClipboardContent::Empty);
        assert_eq!(text(" 글\n"), ClipboardContent::Text("글".into()));
        let ClipboardContent::Text(piece) = text(&"글".repeat(MAX_TEXT_CHARS + 1)) else { panic!("a text") };
        assert_eq!(piece.chars().count(), MAX_TEXT_CHARS);
    }

    #[test]
    fn names_captures_by_time_and_numbers_the_same_second() {
        let now = Local.with_ymd_and_hms(2026, 12, 21, 9, 5, 7).unwrap();
        let name = capture_name(now);
        assert_eq!(name, "캡처 2026-12-21 090507.png");
        let mut listed: Vec<String> = Vec::new();
        for _ in 0..3 {
            let next = free_name(&name, |name| listed.iter().any(|other| other == name));
            listed.push(next);
        }
        let expected = ["", " (2)", " (3)"].map(|number| format!("캡처 2026-12-21 090507{number}.png"));
        assert_eq!(listed, expected);
    }

    #[test]
    fn saves_captures_apart_and_clears_them() {
        let dir = temporary_folder().join(FOLDER);
        let now = Local.with_ymd_and_hms(2026, 12, 21, 9, 5, 7).unwrap();
        let rgba = pixels(4, 3);
        let first = save_clipboard_image(&dir, 4, 3, &rgba, now).unwrap();
        let second = save_clipboard_image(&dir, 4, 3, &rgba, now).unwrap();
        assert_ne!(first.path, second.path);
        assert_eq!(first.name, "캡처 2026-12-21 090507.png");
        assert_eq!(first.mime_type, "image/png");
        let content = std::fs::read(&first.path).unwrap();
        assert_eq!(first.size, content.len() as u64);
        assert_eq!(decode(&content), (4, 3, rgba));

        cleanup_dir(&dir);
        assert!(!dir.exists());
        cleanup_dir(&dir);
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn leaves_out_folders() {
        let dir = temporary_folder();
        let (file, folder) = (dir.join("a.txt"), dir.join("folder"));
        std::fs::write(&file, b"a").unwrap();
        std::fs::create_dir(&folder).unwrap();
        let mixed = vec![folder.clone(), file.clone(), dir.join("gone.txt")];
        assert_eq!(regular_files(mixed), ClipboardContent::Files(vec![file]));
        assert_eq!(regular_files(vec![folder]), ClipboardContent::Empty);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
