use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    client::{disk_error, OnProgress, Session},
    names,
    store::SavedReceipt,
    ArielError, Result,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferFile {
    pub id: String,
    pub original_name: String,
    pub size: u64,
    pub sha256: String,
    pub sort_order: i64,
    /// Whatever else the server says about the file, for the screens.
    #[serde(flatten)]
    pub rest: serde_json::Map<String, Value>,
}

/// A direct transfer waiting for this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub id: String,
    pub sender_name: String,
    pub status: String,
    pub total_size: u64,
    pub file_count: u32,
    pub created_at: i64,
    pub files: Vec<TransferFile>,
    #[serde(flatten)]
    pub rest: serde_json::Map<String, Value>,
}

pub type Receipts = BTreeMap<String, SavedReceipt>;

/// Where finished files are recorded, so that a crash never saves one twice.
pub trait Ledger: Sync {
    fn receipts(&self, transfer_id: &str) -> Receipts;
    fn record(&self, transfer_id: &str, file_id: &str, receipt: SavedReceipt) -> Result<()>;
    fn clear(&self, transfer_id: &str);
}

fn transfer_path(id: &str, rest: &str) -> String {
    format!("/api/v1/direct-transfers/{id}{rest}")
}

pub async fn pending(session: &Session) -> Result<Vec<Transfer>> {
    let body = session.json(Method::GET, "/api/v1/direct-transfers/pending", None).await?;
    let mut items: Vec<Transfer> = serde_json::from_value(body["items"].clone())
        .map_err(|_| ArielError::http(200, "INVALID_RESPONSE"))?;
    items.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    Ok(items)
}

pub async fn reject(session: &Session, id: &str) -> Result<()> {
    session.json(Method::POST, &transfer_path(id, "/reject"), Some(json!({}))).await.map(drop)
}

/// Finishes a rename that a crash interrupted. False when the file has to be downloaded again.
fn settle(receipt: &SavedReceipt) -> Result<bool> {
    let folder = receipt.path.parent().unwrap_or(Path::new(""));
    if receipt.partial.try_exists().map_err(disk_error)? {
        let name = receipt.path.file_name().unwrap_or_default().to_string_lossy();
        names::place(&receipt.partial, folder, &name, |_| Ok(()))?;
        return Ok(true);
    }
    // Without the partial file the rename happened, and the user may have moved the result since.
    // Without the folder nothing can be said, for example after its drive was taken out.
    Ok(folder.is_dir())
}

/// Saves every file of the transfer into `folder`, verified, then tells the server to drop it.
pub async fn receive(
    session: &Session,
    transfer: &Transfer,
    folder: &Path,
    ledger: &impl Ledger,
    on_progress: OnProgress,
) -> Result<()> {
    let mut files: Vec<&TransferFile> = transfer.files.iter().collect();
    files.sort_by_key(|file| file.sort_order);
    if files.is_empty() {
        return Err(ArielError::http(410, "EMPTY_TRANSFER"));
    }
    let receipts = ledger.receipts(&transfer.id);
    let mut done = 0u64;
    for file in files {
        if let Some(receipt) = receipts.get(&file.id) {
            if settle(receipt)? {
                done += file.size;
                continue;
            }
        }
        let partial = folder.join(format!(".arieldrop-{}.part", uuid::Uuid::new_v4()));
        let before = done;
        let total = transfer.total_size;
        let report = on_progress.clone();
        let saved = save_file(
            session,
            transfer,
            file,
            folder,
            &partial,
            ledger,
            std::sync::Arc::new(move |moved, _| report(before + moved, total)),
        )
        .await;
        if saved.is_err() && !ledger.receipts(&transfer.id).contains_key(&file.id) {
            let _ = tokio::fs::remove_file(&partial).await;
        }
        saved?;
        done += file.size;
    }
    acknowledge(session, transfer).await?;
    ledger.clear(&transfer.id);
    Ok(())
}

async fn save_file(
    session: &Session,
    transfer: &Transfer,
    file: &TransferFile,
    folder: &Path,
    partial: &Path,
    ledger: &impl Ledger,
    on_progress: OnProgress,
) -> Result<()> {
    let path = transfer_path(&transfer.id, &format!("/files/{}/download", file.id));
    let (sha256, _) = session.download(&path, partial, on_progress).await?;
    if !sha256.eq_ignore_ascii_case(&file.sha256) {
        return Err(ArielError::local(
            "HASH_MISMATCH",
            format!("파일 무결성 검증(SHA-256)에 실패했습니다: {}", file.original_name),
        ));
    }
    names::place(partial, folder, &file.original_name, |target| {
        // Recorded before the rename: whichever of the two a crash cuts off, the next run can tell.
        let receipt = SavedReceipt { sha256, partial: partial.to_owned(), path: target.to_owned() };
        ledger.record(&transfer.id, &file.id, receipt)
    })
    .map(drop)
}

async fn acknowledge(session: &Session, transfer: &Transfer) -> Result<()> {
    let verified: Vec<Value> =
        transfer.files.iter().map(|file| json!({ "fileId": file.id, "sha256": file.sha256 })).collect();
    let body = json!({ "verifiedFiles": verified });
    session.json(Method::POST, &transfer_path(&transfer.id, "/ack"), Some(body)).await.map(drop)
}

/// The folder to save into, created when it is the default one.
pub async fn ready_folder(chosen: Option<PathBuf>, default: PathBuf) -> Result<PathBuf> {
    match chosen {
        Some(folder) => match tokio::fs::metadata(&folder).await {
            Ok(metadata) if metadata.is_dir() => Ok(folder),
            _ => Err(disk_error(std::io::Error::other("missing folder"))),
        },
        None => {
            tokio::fs::create_dir_all(&default).await.map_err(disk_error)?;
            Ok(default)
        }
    }
}
