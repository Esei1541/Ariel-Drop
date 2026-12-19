import {
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { ApiClientError, uploadBundleWithProgress, type UploadProgress } from '../api/client';
import { MANY_FILES_THRESHOLD } from '../character/dialogueEngine';
import type { FileDto } from '../types/api';
import { canBrowserRenderImageDirectly, formatBytes } from '../utils/format';
import { FiligreeCorner } from './CelestialBackdrop';
import { FileRail } from './FileRail';
import { LightboxModal } from './LightboxModal';
import { PanelHeader } from './PanelHeader';
import type { UploadPanelProps } from './panelTypes';

const MOBILE_MEDIA_QUERY = '(max-width: 767px)';
const RASTER_IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'avif',
  'bmp',
  'ico',
]);

interface SelectedFile {
  id: number;
  file: File;
  previewUrl: string | null;
}

function readIsMobileViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(readIsMobileViewport);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => setIsMobile(mql.matches);
    update();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update);
      return () => mql.removeEventListener('change', update);
    }
    mql.addListener(update);
    return () => mql.removeListener(update);
  }, []);

  return isMobile;
}

function isPreviewableUploadImage(file: File): boolean {
  const mime = file.type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/svg+xml') return false;
  if (mime.length > 0) return canBrowserRenderImageDirectly(mime);
  const dot = file.name.lastIndexOf('.');
  if (dot <= 0 || dot === file.name.length - 1) return false;
  return RASTER_IMAGE_EXTENSIONS.has(file.name.slice(dot + 1).trim().toLowerCase());
}

function extractExtensionLabel(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) return 'FILE';
  const ext = fileName.slice(dotIndex + 1).trim();
  if (ext.length === 0 || ext.length > 5 || !/^[a-zA-Z0-9]+$/.test(ext)) return 'FILE';
  return ext.toUpperCase();
}

function UploadMimeIcon({ mimeType }: { mimeType: string }) {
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

interface MobileFileCardProps {
  item: SelectedFile;
  uploading: boolean;
  onPreview: (id: number) => void;
  onRemove: (id: number) => void;
}

function MobileUploadFileCard({ item, uploading, onPreview, onRemove }: MobileFileCardProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const { id, file, previewUrl } = item;
  const isImage = isPreviewableUploadImage(file);
  const hasThumb = Boolean(isImage && previewUrl && previewUrl !== failedUrl);
  const extLabel = extractExtensionLabel(file.name);

  const removeButton = (
    <button
      type="button"
      disabled={uploading}
      data-testid={`upload-remove-btn-${id}`}
      aria-label={`${file.name} 제거`}
      title="제거"
      onClick={(event) => {
        event.stopPropagation();
        onRemove(id);
      }}
      className="-m-1 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="ariel-block-remove-btn inline-flex h-[30px] w-[30px] items-center justify-center rounded-full md:h-[calc(32px*var(--pc-scale))] md:w-[calc(32px*var(--pc-scale))]">
        <X className="h-3.5 w-3.5 md:h-[calc(16px*var(--pc-scale))] md:w-[calc(16px*var(--pc-scale))]" />
      </span>
    </button>
  );

  if (hasThumb && previewUrl) {
    return (
      <li
        data-testid={`upload-file-block-${id}`}
        className="ariel-file-block-photo ariel-file-card-size group relative shrink-0 snap-start overflow-hidden rounded-2xl md:rounded-[calc(20px*var(--pc-scale))]"
      >
        <button
          type="button"
          onClick={() => onPreview(id)}
          data-testid={`upload-file-preview-btn-${id}`}
          aria-label={`${file.name} 미리보기`}
          className="block h-full w-full cursor-pointer border-0 bg-transparent p-0 focus:outline-none"
        >
          <img
            src={previewUrl}
            alt={file.name}
            draggable={false}
            onError={() => setFailedUrl(previewUrl)}
            className="h-full w-full object-cover"
          />
        </button>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end gap-1 bg-gradient-to-t from-[#1B1319]/88 via-[#1B1319]/52 to-transparent px-2.5 pt-8 pb-1.5 text-left">
          <div className="min-w-0 flex-1 pb-0.5">
            <div
              className="line-clamp-2 break-all text-[11px] font-semibold leading-tight text-[#FFFDF9] md:text-[calc(13.5px*var(--pc-scale))]"
              title={file.name}
            >
              {file.name}
            </div>
            <div className="mt-0.5 text-[10px] font-medium tabular-nums text-[#F4E3BC] md:text-[calc(11.5px*var(--pc-scale))]">
              {formatBytes(file.size)}
            </div>
          </div>
          <div className="pointer-events-auto shrink-0">{removeButton}</div>
        </div>
      </li>
    );
  }

  return (
    <li
      data-testid={`upload-file-block-${id}`}
      className="ariel-file-block-doc ariel-file-card-size relative flex shrink-0 snap-start flex-col justify-between gap-1.5 overflow-hidden rounded-2xl p-2.5 text-left md:rounded-[calc(20px*var(--pc-scale))] md:p-[calc(16px*var(--pc-scale))]"
    >
      {isImage && (
        <button
          type="button"
          onClick={() => onPreview(id)}
          data-testid={`upload-file-preview-btn-${id}`}
          aria-label={`${file.name} 미리보기`}
          className="absolute inset-0 z-10 cursor-pointer border-0 bg-transparent p-0 focus:outline-none"
        />
      )}

      <div className="flex shrink-0 items-center justify-between gap-1.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#DFC48A]/70 bg-white/85 md:h-[calc(48px*var(--pc-scale))] md:w-[calc(48px*var(--pc-scale))] md:rounded-[calc(13px*var(--pc-scale))]">
          <UploadMimeIcon mimeType={file.type} />
        </div>
        <span className="rounded-md border border-[#DFC48A]/75 bg-[#FFF8E7]/90 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#8A5E14] md:px-[calc(9px*var(--pc-scale))] md:py-[calc(4px*var(--pc-scale))] md:text-[calc(11.5px*var(--pc-scale))]">
          {extLabel}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <div
          className="line-clamp-2 break-all text-[12px] font-semibold leading-[1.32] text-[#2E232B] md:text-[calc(14px*var(--pc-scale))]"
          title={file.name}
        >
          {file.name}
        </div>
      </div>

      <div className="flex shrink-0 items-end justify-between gap-1.5">
        <span className="truncate pb-0.5 text-[11px] font-medium tabular-nums text-[#7A6A76] md:text-[calc(12.5px*var(--pc-scale))]">
          {formatBytes(file.size)}
        </span>
        <div className="relative z-20 shrink-0">{removeButton}</div>
      </div>
    </li>
  );
}

export function UploadPanel({
  storage,
  onBackHome,
  onTriggerDialogue,
  onAnnounceStatus,
  onUploadComplete,
}: UploadPanelProps) {
  const isMobileViewport = useIsMobileViewport();
  const [selected, setSelected] = useState<SelectedFile[]>([]);
  const [title, setTitle] = useState('');
  const [memo, setMemo] = useState('');
  const [dragging, setDragging] = useState(false);
  const [emptyWarning, setEmptyWarning] = useState(false);
  const [confirmingFifo, setConfirmingFifo] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pickerSheetOpen, setPickerSheetOpen] = useState(false);
  const [previewFileId, setPreviewFileId] = useState<number | null>(null);
  const [dockHeight, setDockHeight] = useState(83);
  const [actionBarHeight, setActionBarHeight] = useState(66);

  const inputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const actionBarRef = useRef<HTMLDivElement>(null);
  const nextIdRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const objectUrlsRef = useRef<Set<string>>(new Set());

  const revokeUrl = (url: string | null) => {
    if (!url) return;
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current.delete(url);
  };

  useEffect(() => {
    mountedRef.current = true;
    const urls = objectUrlsRef.current;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
      for (const url of urls) {
        if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      }
      urls.clear();
    };
  }, []);

  const uploading = progress !== null;

  useEffect(() => {
    if (!isMobileViewport) {
      setPickerSheetOpen(false);
    } else if (uploading) {
      setPickerSheetOpen(false);
    }
  }, [isMobileViewport, uploading]);

  useEffect(() => {
    if (!isMobileViewport || typeof document === 'undefined') return;
    const dockEl = document.querySelector<HTMLElement>('[data-testid="mobile-portrait-dock"]');
    const barEl = actionBarRef.current;

    const measure = () => {
      if (dockEl) {
        const nextDock = Math.ceil(dockEl.getBoundingClientRect().height);
        if (nextDock > 0) setDockHeight(nextDock);
      }
      if (barEl) {
        const nextBar = Math.ceil(barEl.getBoundingClientRect().height);
        if (nextBar > 0) setActionBarHeight(nextBar);
      }
    };
    measure();

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      if (dockEl) observer.observe(dockEl);
      if (barEl) observer.observe(barEl);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [isMobileViewport, confirmingFifo, uploading]);

  useEffect(() => {
    if (!pickerSheetOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPickerSheetOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickerSheetOpen]);

  const selectedTotalBytes = selected.reduce((sum, item) => sum + item.file.size, 0);
  const exceedsMax = storage !== null && selectedTotalBytes > storage.maxBytes;
  const needsEviction =
    storage !== null && !exceedsMax && storage.usedBytes + selectedTotalBytes > storage.maxBytes;

  const previewableImages = useMemo(
    () => selected.filter((item) => isPreviewableUploadImage(item.file)),
    [selected],
  );

  const lightboxFiles = useMemo<FileDto[]>(
    () =>
      previewableImages.map((item, idx) => ({
        id: String(item.id),
        bundleId: 'local-upload',
        originalName: item.file.name,
        mimeType: item.file.type || 'image/jpeg',
        size: item.file.size,
        sha256: String(item.id),
        hasThumbnail: Boolean(item.previewUrl),
        width: null,
        height: null,
        sortOrder: idx,
        createdAt: item.file.lastModified || 0,
        downloadUrl: item.previewUrl ?? '',
        thumbnailUrl: item.previewUrl,
        previewUrl: item.previewUrl,
      })),
    [previewableImages],
  );

  const previewIndex = useMemo(
    () =>
      previewFileId === null
        ? -1
        : previewableImages.findIndex((item) => item.id === previewFileId),
    [previewFileId, previewableImages],
  );

  const addFiles = (files: File[]) => {
    if (controllerRef.current || files.length === 0) return;
    const added = files.map((file) => {
      nextIdRef.current += 1;
      let previewUrl: string | null = null;
      if (isPreviewableUploadImage(file) && typeof URL.createObjectURL === 'function') {
        previewUrl = URL.createObjectURL(file);
        objectUrlsRef.current.add(previewUrl);
      }
      return { id: nextIdRef.current, file, previewUrl };
    });
    const next = [...selected, ...added];
    setSelected(next);
    setEmptyWarning(false);
    setConfirmingFifo(false);
    setErrorMessage(null);
    if (next.length >= MANY_FILES_THRESHOLD) {
      onTriggerDialogue('manyFiles');
    }
  };

  const removeFile = (id: number, fromLightbox = false) => {
    const target = selected.find((item) => item.id === id);
    if (target) revokeUrl(target.previewUrl);
    if (fromLightbox || previewFileId === id) {
      const remainingImages = previewableImages.filter((item) => item.id !== id);
      const removedIndex = previewableImages.findIndex((item) => item.id === id);
      if (remainingImages.length === 0) {
        setPreviewFileId(null);
      } else {
        const nextIndex = Math.min(Math.max(removedIndex, 0), remainingImages.length - 1);
        setPreviewFileId(remainingImages[nextIndex]?.id ?? null);
      }
    }
    setSelected((prev) => prev.filter((item) => item.id !== id));
    setConfirmingFifo(false);
    setErrorMessage(null);
  };

  const clearFiles = () => {
    for (const item of selected) revokeUrl(item.previewUrl);
    setPreviewFileId(null);
    setSelected([]);
    setConfirmingFifo(false);
    setErrorMessage(null);
  };

  const startUpload = async () => {
    if (controllerRef.current) return;

    if (selected.length === 0) {
      setEmptyWarning(true);
      setConfirmingFifo(false);
      onTriggerDialogue('emptyUpload');
      return;
    }
    if (exceedsMax) {
      setConfirmingFifo(false);
      onTriggerDialogue('uploadFail');
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setConfirmingFifo(false);
    setPickerSheetOpen(false);
    setErrorMessage(null);
    setProgress({ loaded: 0, total: selectedTotalBytes, percent: 0 });

    try {
      const filesToUpload = selected;
      const result = await uploadBundleWithProgress({
        files: filesToUpload.map((item) => item.file),
        title,
        memo,
        signal: controller.signal,
        onProgress: (next) => {
          if (!mountedRef.current || controllerRef.current !== controller) return;
          setProgress({ ...next, total: next.total > 0 ? next.total : selectedTotalBytes });
        },
      });
      onUploadComplete(result);
      if (!mountedRef.current) return;
      const uploadedCount = filesToUpload.length;
      for (const item of filesToUpload) revokeUrl(item.previewUrl);
      setPreviewFileId(null);
      setSelected([]);
      setTitle('');
      setMemo('');
      onTriggerDialogue('uploadSuccess');
      onAnnounceStatus?.(
        result.evictedBundleIds.length > 0
          ? `${uploadedCount}개의 파일을 업로드했어요. 오래된 묶음 ${result.evictedBundleIds.length}개를 정리했어요.`
          : `${uploadedCount}개의 파일을 업로드했어요.`,
        'smile',
      );
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError && err.code === 'UPLOAD_ABORTED') {
        onTriggerDialogue('returnHome');
        onAnnounceStatus?.('업로드를 취소했어요.', 'default');
      } else {
        setErrorMessage(err instanceof ApiClientError ? err.message : '업로드에 실패했습니다.');
        onTriggerDialogue('uploadFail');
      }
    } finally {
      controllerRef.current = null;
      if (mountedRef.current) setProgress(null);
    }
  };

  const handleSubmitClick = () => {
    if (selected.length > 0 && needsEviction) {
      setConfirmingFifo(true);
      return;
    }
    void startUpload();
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!uploading) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    addFiles(Array.from(event.dataTransfer.files));
  };

  const hiddenInputs = (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        data-testid="upload-file-input"
        disabled={uploading}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          addFiles(files);
        }}
      />
      <input
        ref={mediaInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        data-testid="upload-media-input"
        disabled={uploading}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          addFiles(files);
        }}
      />
    </>
  );

  if (isMobileViewport) {
    return (
      <>
        <section
          data-testid="upload-panel"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          style={{ marginBottom: `${actionBarHeight + Math.max(0, dockHeight - 83) + 12}px` }}
          className="ariel-panel flex flex-col gap-3 rounded-[24px] p-4"
        >
          <PanelHeader title="업로드" onBackHome={onBackHome} />
          {hiddenInputs}

          {/* 1) File list section: Plan B empty placeholder or horizontal 136px card rail */}
          {selected.length === 0 ? (
            <button
              type="button"
              data-testid="upload-empty-file-placeholder"
              disabled={uploading}
              onClick={() => setPickerSheetOpen(true)}
              className="flex h-[136px] w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[rgba(206,162,78,0.58)] bg-[#FFFDF8]/80 px-4 transition-colors hover:bg-[#FFF8E7]/65 disabled:cursor-not-allowed disabled:opacity-55"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[rgba(206,162,78,0.38)] bg-white">
                <FileImage className="h-5 w-5 text-[#9E6D17]" />
              </span>
              <span className="text-xs font-semibold text-[#6F5F6B]">
                선택한 파일이 여기에 표시됩니다
              </span>
            </button>
          ) : (
            <div data-testid="upload-file-list" className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3 px-0.5">
                <div className="flex items-center gap-3 text-xs font-semibold tabular-nums text-[#6F5F6B]">
                  <span>{selected.length}개</span>
                  <span>{formatBytes(selectedTotalBytes)}</span>
                </div>
                <button
                  type="button"
                  data-testid="upload-clear-btn"
                  onClick={clearFiles}
                  disabled={uploading}
                  className="min-h-9 cursor-pointer rounded-lg px-2.5 text-xs font-semibold text-[#C83E5D] transition-colors hover:bg-[#FFF1F4] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  전체 비우기
                </button>
              </div>
              <FileRail testId="upload-file-rail" itemCount={selected.length}>
                {selected.map((item) => (
                  <MobileUploadFileCard
                    key={item.id}
                    item={item}
                    uploading={uploading}
                    onPreview={(id) => setPreviewFileId(id)}
                    onRemove={removeFile}
                  />
                ))}
              </FileRail>
            </div>
          )}

          {/* 2) Title */}
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-[#6F5F6B]">제목</span>
            <input
              type="text"
              value={title}
              maxLength={200}
              disabled={uploading}
              onChange={(event) => setTitle(event.target.value)}
              data-testid="upload-title-input"
              className="min-h-11 rounded-xl border border-[rgba(206,162,78,0.42)] bg-white px-3 text-sm text-[#2E232B] outline-none transition-colors focus:border-[#C6902C] disabled:opacity-60"
            />
          </label>

          {/* 3) Memo */}
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-[#6F5F6B]">메모</span>
            <textarea
              value={memo}
              maxLength={4000}
              rows={3}
              disabled={uploading}
              onChange={(event) => setMemo(event.target.value)}
              data-testid="upload-memo-input"
              className="resize-y rounded-xl border border-[rgba(206,162,78,0.42)] bg-white px-3 py-2.5 text-sm text-[#2E232B] outline-none transition-colors focus:border-[#C6902C] disabled:opacity-60"
            />
          </label>

          {/* 4) File Pick Button at bottom of card */}
          <button
            type="button"
            data-testid="upload-dropzone"
            disabled={uploading}
            onClick={() => setPickerSheetOpen(true)}
            className="ariel-tile-champagne inline-flex min-h-12 w-full cursor-pointer items-center justify-center rounded-full text-sm font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-55"
          >
            <span>파일 선택</span>
          </button>

          {emptyWarning && selected.length === 0 && (
            <p role="alert" className="m-0 text-xs font-semibold text-[#C83E5D]">
              파일을 먼저 선택해 주세요.
            </p>
          )}

          {exceedsMax && storage !== null && (
            <div
              role="alert"
              data-testid="upload-error-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D64E6D]/40 bg-[#FFF1F4] px-3 py-2.5 text-xs font-semibold text-[#C83E5D]"
            >
              <span>단일 묶음 상한을 초과했습니다 (413)</span>
              <span className="tabular-nums">
                {formatBytes(selectedTotalBytes)} / {formatBytes(storage.maxBytes)}
              </span>
            </div>
          )}

          {errorMessage !== null && (
            <div
              role="alert"
              data-testid="upload-error-banner"
              className="rounded-xl border border-[#D64E6D]/40 bg-[#FFF1F4] px-3 py-2.5 text-xs font-semibold text-[#C83E5D]"
            >
              {errorMessage}
            </div>
          )}

          {progress !== null && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs font-semibold tabular-nums text-[#6F5F6B]">
                <span>{progress.percent}%</span>
                <span>
                  {formatBytes(progress.loaded)} / {formatBytes(progress.total)}
                </span>
              </div>
              <div
                data-testid="upload-progress-bar"
                role="progressbar"
                aria-label="업로드 진행률"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percent}
                className="h-2.5 w-full overflow-hidden rounded-full bg-[#EFE5D2]"
              >
                <div
                  className="ariel-gauge-fill h-full rounded-full transition-[width] duration-200"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
            </div>
          )}
        </section>

        {/* Pinned Bottom Upload Action Bar (Directly above MobilePortraitDock) */}
        {createPortal(
          <div
            ref={actionBarRef}
            data-testid="upload-bottom-action-bar"
            style={{ bottom: `${dockHeight}px` }}
            className="fixed inset-x-0 z-20 bg-gradient-to-t from-[#FFFEFD] via-[#FFFEFD]/95 to-transparent px-4 pt-2 pb-2.5 md:hidden"
          >
            <div className="mx-auto max-w-xl">
              {confirmingFifo && needsEviction && !uploading ? (
                <div
                  role="alert"
                  className="flex flex-col gap-2.5 rounded-2xl border border-[rgba(206,162,78,0.55)] bg-[#FFF8E7] p-3 shadow-md"
                >
                  <p className="m-0 text-xs font-semibold text-[#7D5714]">
                    용량 상한을 넘어 오래된 묶음이 자동 삭제됩니다.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmingFifo(false)}
                      className="ariel-tile-champagne min-h-10 flex-1 cursor-pointer rounded-full px-4 text-xs font-semibold transition-all"
                    >
                      취소
                    </button>
                    <button
                      type="button"
                      data-testid="upload-fifo-confirm-btn"
                      onClick={() => void startUpload()}
                      className="ariel-tile-royal min-h-10 flex-1 cursor-pointer rounded-full px-4 text-xs font-semibold transition-all"
                    >
                      확인 후 업로드
                    </button>
                  </div>
                </div>
              ) : progress !== null ? (
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled
                    data-testid="upload-submit-btn"
                    className="ariel-tile-royal inline-flex min-h-12 flex-1 items-center justify-center rounded-full text-sm font-bold opacity-55"
                  >
                    업로드 중
                  </button>
                  <button
                    type="button"
                    data-testid="upload-cancel-btn"
                    onClick={() => controllerRef.current?.abort()}
                    className="min-h-12 cursor-pointer rounded-full border border-[#D64E6D]/45 bg-[#FFF1F4] px-5 text-sm font-semibold text-[#C83E5D] transition-colors hover:border-[#D64E6D]"
                  >
                    취소
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="upload-submit-btn"
                  onClick={handleSubmitClick}
                  className="ariel-tile-royal inline-flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-full text-sm font-bold transition-all"
                >
                  <Upload className="h-4 w-4" />
                  <span>업로드</span>
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}

        {/* Mobile Bottom Sheet: '어떤 파일을 올릴래요?' with Lobby-style centered filigree cards */}
        {pickerSheetOpen &&
          createPortal(
            <div
              data-testid="upload-picker-sheet-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label="파일 선택 방식"
              onClick={(event) => {
                if (event.target === event.currentTarget) setPickerSheetOpen(false);
              }}
              className="fixed inset-0 z-50 flex items-end bg-[#181217]/45 backdrop-blur-[2px] md:hidden"
            >
              <div
                data-testid="upload-picker-sheet"
                className="w-full rounded-t-[28px] border-t border-[rgba(206,162,78,0.4)] bg-[#FFFEFB] px-5 pt-3 pb-7 shadow-2xl"
              >
                <div className="mx-auto mb-4 h-1 w-9 rounded-full bg-[#E2D4B7]" />
                <div
                  data-testid="upload-sheet-title"
                  className="mb-4 text-center text-base font-bold text-[#2E232B]"
                >
                  어떤 파일을 올릴래요?
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    data-testid="upload-sheet-file-card"
                    onClick={() => {
                      setPickerSheetOpen(false);
                      inputRef.current?.click();
                    }}
                    className="ariel-tile-royal relative flex h-[116px] cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-[22px] px-4 text-center transition-all active:scale-[0.98]"
                  >
                    <FiligreeCorner position="top-left" tone="light" />
                    <FiligreeCorner position="bottom-right" tone="light" />
                    <FileText className="mb-0.5 h-6 w-6 text-[#FFFDF8]" />
                    <span className="text-[10px] font-semibold tracking-[0.18em] text-[#FFFDF8]/80">
                      FILES
                    </span>
                    <span className="text-lg font-bold leading-tight text-[#FFFDF8]">파일</span>
                  </button>

                  <button
                    type="button"
                    data-testid="upload-sheet-photo-card"
                    onClick={() => {
                      setPickerSheetOpen(false);
                      mediaInputRef.current?.click();
                    }}
                    className="ariel-tile-champagne relative flex h-[116px] cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-[22px] px-4 text-center transition-all active:scale-[0.98]"
                  >
                    <FiligreeCorner position="top-left" tone="gold" />
                    <FiligreeCorner position="bottom-right" tone="gold" />
                    <FileImage className="mb-0.5 h-6 w-6 text-[#9E6D17]" />
                    <span className="text-[10px] font-semibold tracking-[0.18em] text-[#9E6C18]">
                      PHOTOS
                    </span>
                    <span className="text-lg font-bold leading-tight text-[#2E232B]">사진</span>
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )}

        {previewIndex >= 0 && (
          <LightboxModal
            files={lightboxFiles}
            initialIndex={previewIndex}
            onClose={() => setPreviewFileId(null)}
            onRemoveFile={(file) => {
              const id = Number(file.id);
              if (Number.isFinite(id)) removeFile(id, true);
            }}
            removeDisabled={uploading}
          />
        )}
      </>
    );
  }

  // PC viewport (>= 768px): keep existing layout and drag-and-drop flow unchanged
  return (
    <section
      data-testid="upload-panel"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="ariel-panel flex flex-col gap-3 rounded-[28px] p-5 md:min-h-[520px] lg:p-6"
    >
      <PanelHeader title="업로드" onBackHome={onBackHome} />

      <button
        type="button"
        data-testid="upload-dropzone"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
        className={`flex min-h-[116px] cursor-pointer flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed px-4 py-4 transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
          dragging
            ? 'border-[#C6902C] bg-[#FFF8E7]'
            : 'border-[rgba(206,162,78,0.55)] bg-white/70 hover:bg-[#FFFBF2]'
        }`}
      >
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[rgba(206,162,78,0.42)] bg-[#FFF8E7]">
          <Upload className="h-6 w-6 text-[#9E6D17]" />
        </span>
        <span className="text-sm font-semibold text-[#2E232B]">
          {dragging ? '여기에 놓기' : '파일 선택'}
        </span>
      </button>
      {hiddenInputs}

      {selected.length > 0 && (
        <div data-testid="upload-file-list" className="ariel-card rounded-2xl px-4 py-3">
          <div className="mb-2 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs font-semibold tabular-nums text-[#6F5F6B] md:text-[calc(13.5px*var(--pc-scale))]">
              <span>{selected.length}개</span>
              <span>{formatBytes(selectedTotalBytes)}</span>
            </div>
            <button
              type="button"
              data-testid="upload-clear-btn"
              onClick={clearFiles}
              disabled={uploading}
              className="min-h-9 cursor-pointer rounded-lg px-2.5 text-xs font-semibold text-[#C83E5D] transition-colors hover:bg-[#FFF1F4] disabled:cursor-not-allowed disabled:opacity-50 md:text-[calc(13.5px*var(--pc-scale))]"
            >
              전체 비우기
            </button>
          </div>
          <FileRail testId="upload-file-rail" itemCount={selected.length}>
            {selected.map((item) => (
              <MobileUploadFileCard
                key={item.id}
                item={item}
                uploading={uploading}
                onPreview={(id) => setPreviewFileId(id)}
                onRemove={removeFile}
              />
            ))}
          </FileRail>
        </div>
      )}

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold text-[#6F5F6B]">제목</span>
        <input
          type="text"
          value={title}
          maxLength={200}
          disabled={uploading}
          onChange={(event) => setTitle(event.target.value)}
          data-testid="upload-title-input"
          className="min-h-11 rounded-xl border border-[rgba(206,162,78,0.42)] bg-white px-3 text-sm text-[#2E232B] outline-none transition-colors focus:border-[#C6902C] disabled:opacity-60"
        />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold text-[#6F5F6B]">메모</span>
        <textarea
          value={memo}
          maxLength={4000}
          rows={2}
          disabled={uploading}
          onChange={(event) => setMemo(event.target.value)}
          data-testid="upload-memo-input"
          className="resize-y rounded-xl border border-[rgba(206,162,78,0.42)] bg-white px-3 py-2.5 text-sm text-[#2E232B] outline-none transition-colors focus:border-[#C6902C] disabled:opacity-60"
        />
      </label>

      {emptyWarning && selected.length === 0 && (
        <p role="alert" className="m-0 text-xs font-semibold text-[#C83E5D]">
          파일을 먼저 선택해 주세요.
        </p>
      )}

      {exceedsMax && storage !== null && (
        <div
          role="alert"
          data-testid="upload-error-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D64E6D]/40 bg-[#FFF1F4] px-3 py-2.5 text-xs font-semibold text-[#C83E5D]"
        >
          <span>단일 묶음 상한을 초과했습니다 (413)</span>
          <span className="tabular-nums">
            {formatBytes(selectedTotalBytes)} / {formatBytes(storage.maxBytes)}
          </span>
        </div>
      )}

      {confirmingFifo && needsEviction && !uploading && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl border border-[rgba(206,162,78,0.55)] bg-[#FFF8E7] p-3"
        >
          <p className="m-0 text-xs font-semibold text-[#7D5714]">
            용량 상한을 넘어 오래된 묶음이 자동 삭제됩니다.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmingFifo(false)}
              className="ariel-tile-champagne min-h-10 cursor-pointer rounded-xl px-4 text-xs font-semibold transition-all"
            >
              취소
            </button>
            <button
              type="button"
              data-testid="upload-fifo-confirm-btn"
              onClick={() => void startUpload()}
              className="ariel-tile-royal min-h-10 cursor-pointer rounded-xl px-4 text-xs font-semibold transition-all"
            >
              확인 후 업로드
            </button>
          </div>
        </div>
      )}

      {errorMessage !== null && (
        <div
          role="alert"
          data-testid="upload-error-banner"
          className="rounded-xl border border-[#D64E6D]/40 bg-[#FFF1F4] px-3 py-2.5 text-xs font-semibold text-[#C83E5D]"
        >
          {errorMessage}
        </div>
      )}

      {progress !== null ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between text-xs font-semibold tabular-nums text-[#6F5F6B]">
            <span>{progress.percent}%</span>
            <span>
              {formatBytes(progress.loaded)} / {formatBytes(progress.total)}
            </span>
          </div>
          <div
            data-testid="upload-progress-bar"
            role="progressbar"
            aria-label="업로드 진행률"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
            className="h-2.5 w-full overflow-hidden rounded-full bg-[#EFE5D2]"
          >
            <div
              className="ariel-gauge-fill h-full rounded-full transition-[width] duration-200"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <button
            type="button"
            data-testid="upload-cancel-btn"
            onClick={() => controllerRef.current?.abort()}
            className="min-h-11 cursor-pointer rounded-2xl border border-[#D64E6D]/40 bg-[#FFF1F4] text-sm font-semibold text-[#C83E5D] transition-colors hover:border-[#D64E6D]"
          >
            취소
          </button>
        </div>
      ) : (
        !confirmingFifo && (
          <button
            type="button"
            data-testid="upload-submit-btn"
            onClick={handleSubmitClick}
            className="ariel-tile-royal inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-2xl text-sm font-bold transition-all"
          >
            <Upload className="h-4 w-4" />
            <span>업로드</span>
          </button>
        )
      )}
      {previewIndex >= 0 && (
        <LightboxModal
          files={lightboxFiles}
          initialIndex={previewIndex}
          onClose={() => setPreviewFileId(null)}
          onRemoveFile={(file) => {
            const id = Number(file.id);
            if (Number.isFinite(id)) removeFile(id, true);
          }}
          removeDisabled={uploading}
        />
      )}
    </section>
  );
}
