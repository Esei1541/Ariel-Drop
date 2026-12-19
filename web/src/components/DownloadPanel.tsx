import {
  Archive,
  Download,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, deleteBundle } from '../api/client';
import type { ArielExpression } from '../assets/ariel';
import type { WebDialogueAction } from '../character/dialogueEngine';
import type { BundleDto, FileDto, StorageStats } from '../types/api';
import { formatBytes, formatDateTime, isImageMimeType } from '../utils/format';
import { FileRail } from './FileRail';
import { LightboxModal } from './LightboxModal';
import { PanelHeader } from './PanelHeader';
import type { DownloadPanelProps } from './panelTypes';

const SAVE_ALL_INTERVAL_MS = 200;

function extractExtensionLabel(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) return 'FILE';
  const ext = fileName.slice(dotIndex + 1).trim();
  if (ext.length === 0 || ext.length > 5 || !/^[a-zA-Z0-9]+$/.test(ext)) return 'FILE';
  return ext.toUpperCase();
}

function MimeIcon({ mimeType }: { mimeType: string }) {
  const mime = mimeType.toLowerCase();
  const className =
    'h-[19px] w-[19px] text-[#9E6D17] md:h-[calc(26px*var(--pc-scale))] md:w-[calc(26px*var(--pc-scale))]';
  if (mime.startsWith('image/')) return <FileImage className={className} />;
  if (mime.startsWith('video/')) return <FileVideo className={className} />;
  if (mime.startsWith('audio/')) return <FileAudio className={className} />;
  if (mime.startsWith('text/') || mime === 'application/pdf') {
    return <FileText className={className} />;
  }
  if (/zip|x-tar|x-7z|x-rar|vnd\.rar|compressed/.test(mime)) {
    return <FileArchive className={className} />;
  }
  return <FileIcon className={className} />;
}

function triggerFileDownload(file: FileDto) {
  const anchor = document.createElement('a');
  anchor.href = file.downloadUrl;
  anchor.download = file.originalName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

interface FileBlockProps {
  file: FileDto;
  onPreview: (fileId: string) => void;
  onTriggerDialogue: (action: WebDialogueAction) => void;
  onAnnounceStatus?: (text: string, expr?: ArielExpression) => void;
}

function FileBlock({ file, onPreview, onTriggerDialogue, onAnnounceStatus }: FileBlockProps) {
  const [failedThumbnailUrl, setFailedThumbnailUrl] = useState<string | null>(null);
  const isImage = isImageMimeType(file.mimeType);
  const thumbnailUrl = file.thumbnailUrl;
  const hasPhotoThumb = Boolean(isImage && thumbnailUrl && thumbnailUrl !== failedThumbnailUrl);
  const extLabel = extractExtensionLabel(file.originalName);

  const downloadButton = (
    <a
      href={file.downloadUrl}
      download={file.originalName}
      data-testid={`file-download-link-${file.id}`}
      aria-label={`${file.originalName} 다운로드`}
      title="개별 다운로드"
      onClick={(event) => {
        event.stopPropagation();
        onTriggerDialogue('dlOne');
        onAnnounceStatus?.(`${file.originalName} 다운로드를 시작했어요.`, 'smile');
      }}
      className="-m-1 inline-flex h-10 w-10 shrink-0 items-center justify-center no-underline"
    >
      <span className="ariel-block-dl-btn inline-flex h-8 w-8 items-center justify-center rounded-full md:h-[calc(32px*var(--pc-scale))] md:w-[calc(32px*var(--pc-scale))]">
        <Download className="h-3.5 w-3.5 md:h-[calc(16px*var(--pc-scale))] md:w-[calc(16px*var(--pc-scale))]" />
      </span>
    </a>
  );

  if (hasPhotoThumb && thumbnailUrl) {
    return (
      <li
        data-testid={`file-block-${file.id}`}
        className="ariel-file-block-photo ariel-file-card-size group relative shrink-0 snap-start overflow-hidden rounded-2xl md:rounded-[calc(20px*var(--pc-scale))]"
      >
        <button
          type="button"
          onClick={() => onPreview(file.id)}
          data-testid={`file-preview-btn-${file.id}`}
          aria-label={`${file.originalName} 미리보기`}
          className="block h-full w-full cursor-pointer border-0 bg-transparent p-0 focus:outline-none"
        >
          <img
            src={thumbnailUrl}
            alt={file.originalName}
            loading="lazy"
            draggable={false}
            onError={() => setFailedThumbnailUrl(thumbnailUrl)}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
          />
        </button>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end gap-1.5 bg-gradient-to-t from-[#1B1319]/88 via-[#1B1319]/52 to-transparent px-2.5 pt-8 pb-2 text-left">
          <div className="min-w-0 flex-1">
            <div
              className="line-clamp-2 break-all text-[11px] font-semibold leading-tight text-[#FFFDF9] md:text-[calc(13.5px*var(--pc-scale))]"
              title={file.originalName}
            >
              {file.originalName}
            </div>
            <div className="mt-0.5 text-[10px] font-medium tabular-nums text-[#F4E3BC] md:text-[calc(11.5px*var(--pc-scale))]">
              {formatBytes(file.size)}
            </div>
          </div>
          <div className="pointer-events-auto shrink-0">{downloadButton}</div>
        </div>
      </li>
    );
  }

  return (
    <li
      data-testid={`file-block-${file.id}`}
      className="ariel-file-block-doc ariel-file-card-size relative flex shrink-0 snap-start flex-col justify-between gap-1.5 overflow-hidden rounded-2xl p-2.5 text-left transition-colors md:rounded-[calc(20px*var(--pc-scale))] md:p-[calc(16px*var(--pc-scale))]"
    >
      {isImage && (
        <button
          type="button"
          onClick={() => onPreview(file.id)}
          data-testid={`file-preview-btn-${file.id}`}
          aria-label={`${file.originalName} 미리보기`}
          className="absolute inset-0 z-10 cursor-pointer border-0 bg-transparent p-0 focus:outline-none"
        />
      )}

      <div className="flex shrink-0 items-center justify-between gap-1.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#DFC48A]/70 bg-white/85 md:h-[calc(48px*var(--pc-scale))] md:w-[calc(48px*var(--pc-scale))] md:rounded-[calc(13px*var(--pc-scale))]">
          <MimeIcon mimeType={file.mimeType} />
        </div>
        <span
          data-testid={`file-ext-${file.id}`}
          className="rounded-md border border-[#DFC48A]/75 bg-[#FFF8E7]/90 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#8A5E14] md:px-[calc(9px*var(--pc-scale))] md:py-[calc(4px*var(--pc-scale))] md:text-[calc(11.5px*var(--pc-scale))]"
        >
          {extLabel}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <div
          className="line-clamp-2 break-all text-[12px] font-semibold leading-[1.32] text-[#2E232B] md:text-[calc(14px*var(--pc-scale))]"
          title={file.originalName}
        >
          {file.originalName}
        </div>
      </div>

      <div className="flex shrink-0 items-end justify-between gap-1.5">
        <span className="truncate pb-0.5 text-[11px] font-medium tabular-nums text-[#7A6A76] md:text-[calc(12.5px*var(--pc-scale))]">
          {formatBytes(file.size)}
        </span>
        <div className="relative z-20 shrink-0">{downloadButton}</div>
      </div>
    </li>
  );
}

interface BundleCardProps {
  bundle: BundleDto;
  onBundleDeleted: (bundleId: string, nextStorage: StorageStats) => void;
  onTriggerDialogue: (action: WebDialogueAction) => void;
  onAnnounceStatus?: (text: string, expr?: ArielExpression) => void;
}

function BundleCard({
  bundle,
  onBundleDeleted,
  onTriggerDialogue,
  onAnnounceStatus,
}: BundleCardProps) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);

  const timersRef = useRef<number[]>([]);
  const deletingRef = useRef(false);

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const closePreview = useCallback(() => setPreviewFileId(null), []);

  const imageFiles = bundle.files.filter((file) => isImageMimeType(file.mimeType));
  const previewIndex = imageFiles.findIndex((file) => file.id === previewFileId);

  const saveAll = () => {
    onTriggerDialogue('dlAll');
    clearTimers();
    if (bundle.files.length === 0) return;
    onAnnounceStatus?.(`${bundle.files.length}개의 파일 다운로드를 시작했어요.`, 'smile');
    setSavingAll(true);
    timersRef.current = bundle.files.map((file, index) =>
      window.setTimeout(() => {
        triggerFileDownload(file);
        if (index === bundle.files.length - 1) {
          timersRef.current = [];
          setSavingAll(false);
        }
      }, index * SAVE_ALL_INTERVAL_MS),
    );
  };

  const openDeleteConfirm = () => {
    setDeleteError(null);
    setConfirmingDelete(true);
    onTriggerDialogue('askDelete');
  };

  const cancelDelete = () => {
    setDeleteError(null);
    setConfirmingDelete(false);
    onTriggerDialogue('cancelDelete');
  };

  const confirmDelete = async () => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await deleteBundle(bundle.id);
      clearTimers();
      onBundleDeleted(bundle.id, res.storage);
      onTriggerDialogue('doneDelete');
      onAnnounceStatus?.('묶음을 삭제했어요.', 'smile');
    } catch (err) {
      setDeleteError(err instanceof ApiClientError ? err.message : '묶음을 삭제하지 못했습니다.');
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  return (
    <article data-testid={`bundle-card-${bundle.id}`} className="ariel-card rounded-2xl p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 min-w-0 flex-1 break-words text-base font-bold leading-snug text-[#2E232B]">
          {bundle.title ?? formatDateTime(bundle.createdAt)}
        </h3>
        <button
          type="button"
          data-testid={`bundle-delete-btn-${bundle.id}`}
          onClick={openDeleteConfirm}
          disabled={confirmingDelete}
          aria-label="묶음 삭제"
          title="삭제"
          className="-my-2.5 -mr-2 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#C83E5D] transition-colors hover:bg-[#FFF1F4] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums text-[#948590]">
        {bundle.title !== null && <span>{formatDateTime(bundle.createdAt)}</span>}
        <span>{bundle.fileCount}개</span>
        <span>{formatBytes(bundle.totalSize)}</span>
      </div>
      {bundle.memo && (
        <p className="m-0 mt-2 whitespace-pre-wrap break-words text-sm text-[#6F5F6B]">
          {bundle.memo}
        </p>
      )}

      {confirmingDelete && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 rounded-xl bg-[#FFF1F4] px-3 py-2">
          <span className="mr-auto text-xs font-semibold text-[#C83E5D]">
            이 묶음을 삭제할까요?
          </span>
          <button
            type="button"
            data-testid={`bundle-delete-cancel-btn-${bundle.id}`}
            onClick={cancelDelete}
            disabled={deleting}
            className="ariel-tile-champagne min-h-10 cursor-pointer rounded-xl px-4 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50"
          >
            취소
          </button>
          <button
            type="button"
            data-testid={`bundle-delete-confirm-btn-${bundle.id}`}
            onClick={() => void confirmDelete()}
            disabled={deleting}
            className="min-h-10 cursor-pointer rounded-xl bg-[#C83E5D] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#D64E6D] disabled:cursor-not-allowed disabled:opacity-50"
          >
            삭제 확인
          </button>
        </div>
      )}
      {deleteError !== null && (
        <p role="alert" className="m-0 mt-2 text-xs font-semibold text-[#C83E5D]">
          {deleteError}
        </p>
      )}

      {bundle.files.length > 0 && (
        <FileRail
          testId={`bundle-file-rail-${bundle.id}`}
          itemCount={bundle.files.length}
          className="-mx-1 mt-3 px-1"
        >
          {bundle.files.map((file) => (
            <FileBlock
              key={file.id}
              file={file}
              onPreview={setPreviewFileId}
              onTriggerDialogue={onTriggerDialogue}
              onAnnounceStatus={onAnnounceStatus}
            />
          ))}
        </FileRail>
      )}

      <div
        data-testid={`bundle-actions-${bundle.id}`}
        className="mt-3 flex items-center gap-2"
      >
        <a
          href={bundle.archiveUrl}
          download
          data-testid={`bundle-zip-link-${bundle.id}`}
          onClick={() => {
            onTriggerDialogue('dlZip');
            onAnnounceStatus?.('ZIP 파일 다운로드를 시작했어요.', 'smile');
          }}
          className="ariel-tile-royal inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold no-underline transition-all sm:flex-none"
        >
          <Archive className="h-4 w-4 text-[#FFFDF8]" />
          <span>ZIP으로 다운로드</span>
        </a>
        <button
          type="button"
          data-testid={`bundle-save-all-btn-${bundle.id}`}
          onClick={saveAll}
          disabled={savingAll || deleting}
          className="ariel-tile-champagne inline-flex min-h-10 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
        >
          <Download className="h-4 w-4 text-[#9E6D17]" />
          <span>한 번에 다운로드</span>
        </button>
      </div>

      {previewIndex >= 0 && (
        <LightboxModal
          files={imageFiles}
          initialIndex={previewIndex}
          onClose={closePreview}
          onDownloadFile={(file) => {
            onTriggerDialogue('dlOne');
            onAnnounceStatus?.(`${file.originalName} 다운로드를 시작했어요.`, 'smile');
          }}
        />
      )}
    </article>
  );
}

export function DownloadPanel({
  bundles,
  totalBundles,
  loading,
  loadingMore,
  errorMessage,
  onBackHome,
  onTriggerDialogue,
  onAnnounceStatus,
  onRefresh,
  onLoadMore,
  onBundleDeleted,
}: DownloadPanelProps) {
  return (
    <section
      data-testid="download-panel"
      className="ariel-panel flex flex-col gap-4 rounded-[28px] p-5 md:min-h-[520px] lg:p-7"
    >
      <PanelHeader
        title="다운로드"
        onBackHome={onBackHome}
        onRefresh={() => void onRefresh()}
        refreshing={loading}
        badge={
          <span className="ariel-badge-download inline-flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-xs font-bold leading-none tabular-nums">
            {totalBundles}
          </span>
        }
      />

      {errorMessage !== null && (
        <div
          role="alert"
          className="rounded-xl border border-[#D64E6D]/40 bg-[#FFF1F4] px-3 py-2.5 text-xs font-semibold text-[#C83E5D]"
        >
          {errorMessage}
        </div>
      )}

      {bundles.length === 0 ? (
        loading ? (
          <div role="status" className="py-12 text-center text-sm text-[#948590]">
            불러오는 중
          </div>
        ) : (
          errorMessage === null && (
            <div className="ariel-card rounded-2xl px-4 py-12 text-center text-sm text-[#948590]">
              보관된 묶음이 없습니다.
            </div>
          )
        )
      ) : (
        <div className="flex flex-col gap-3">
          {bundles.map((bundle) => (
            <BundleCard
              key={bundle.id}
              bundle={bundle}
              onBundleDeleted={onBundleDeleted}
              onTriggerDialogue={onTriggerDialogue}
              onAnnounceStatus={onAnnounceStatus}
            />
          ))}
        </div>
      )}

      {bundles.length < totalBundles && (
        <button
          type="button"
          data-testid="download-load-more-btn"
          onClick={() => void onLoadMore()}
          disabled={loading || loadingMore}
          className="ariel-tile-champagne min-h-11 cursor-pointer rounded-2xl text-sm font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50"
        >
          더 보기
        </button>
      )}
    </section>
  );
}
