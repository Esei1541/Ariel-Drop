import {
  ArrowLeft,
  ArrowRight,
  Check,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  RotateCw,
  Send,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ApiClientError,
  fetchDirectTransferTargets,
  sendDirectTransferWithProgress,
  type UploadProgress,
} from '../api/client';
import { DIRECT_PUSH_ASSETS, preloadCharacterAssets } from '../assets/ariel';
import type { DirectTransferTargetDto, FileDto } from '../types/api';
import { canBrowserRenderImageDirectly, formatBytes, withRo } from '../utils/format';
import { FiligreeCorner } from './CelestialBackdrop';
import { FileRail } from './FileRail';
import { LightboxModal } from './LightboxModal';
import type { DirectTransferPanelProps } from './panelTypes';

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

interface SelectedDirectFile {
  id: number;
  file: File;
  previewUrl: string | null;
}

type DirectScreenStatus = 'compose' | 'success' | 'failed';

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

function isPreviewableImage(file: File): boolean {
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

function DirectMimeIcon({ mimeType }: { mimeType: string }) {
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

function DeviceKindIcon({ device }: { device: DirectTransferTargetDto }) {
  const text = `${device.name} ${device.model ?? ''}`.toLowerCase();
  const isTablet = /tab|pad|sm-x|sm-t/.test(text);
  const cls = 'h-5 w-5 md:h-[calc(23px*var(--pc-scale))] md:w-[calc(23px*var(--pc-scale))]';
  return isTablet ? <Tablet className={cls} /> : <Smartphone className={cls} />;
}

function TopFullCloudSvg() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full drop-shadow-[0_12px_24px_rgba(158,109,23,0.14)]"
      viewBox="0 0 412 652"
      preserveAspectRatio="none"
      fill="none"
    >
      <defs>
        <linearGradient id="directTopCloudFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="76%" stopColor="#fffef9" />
          <stop offset="100%" stopColor="#fff8e8" />
        </linearGradient>
      </defs>
      <path
        d="M 0 0 L 412 0 L 412 598 Q 376 638, 334 612 Q 286 646, 232 616 Q 176 648, 124 614 Q 76 638, 38 604 Q 16 614, 0 590 Z"
        fill="url(#directTopCloudFill)"
      />
      <path
        d="M 0 590 Q 16 614, 38 604 Q 76 638, 124 614 Q 176 648, 232 616 Q 286 646, 334 612 Q 376 638, 412 598"
        stroke="rgba(206, 162, 78, 0.72)"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

function PcThoughtCloudSvg() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full drop-shadow-[0_18px_36px_rgba(150,108,36,0.14)]"
      viewBox="0 0 1000 780"
      preserveAspectRatio="none"
      fill="none"
    >
      <defs>
        <linearGradient id="directPcCloudFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="74%" stopColor="#fffefa" />
          <stop offset="100%" stopColor="#fff7e6" />
        </linearGradient>
      </defs>
      <path
        d="M 76 48 Q 145 10, 240 32 Q 340 4, 455 28 Q 570 4, 685 28 Q 795 8, 886 38 Q 956 36, 962 118 Q 992 198, 966 292 Q 992 390, 964 486 Q 990 584, 948 666 Q 944 740, 856 738 Q 760 772, 654 744 Q 544 774, 434 744 Q 324 772, 222 742 Q 118 766, 64 700 Q 20 658, 38 562 Q 6 474, 38 384 Q 6 292, 40 202 Q 16 102, 76 48 Z"
        fill="url(#directPcCloudFill)"
        stroke="rgba(206, 162, 78, 0.68)"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface DirectFileCardProps {
  item: SelectedDirectFile;
  readonly: boolean;
  disabled: boolean;
  onPreview: (id: number) => void;
  onRemove: (id: number) => void;
}

function DirectFileCard({
  item,
  readonly,
  disabled,
  onPreview,
  onRemove,
}: DirectFileCardProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const { id, file, previewUrl } = item;
  const isImage = isPreviewableImage(file);
  const hasThumb = Boolean(isImage && previewUrl && previewUrl !== failedUrl);
  const extLabel = extractExtensionLabel(file.name);

  const removeButton = readonly ? null : (
    <button
      type="button"
      disabled={disabled}
      data-rail-no-drag="true"
      data-testid={`direct-remove-btn-${id}`}
      aria-label={`${file.name} 제거`}
      title="제거"
      onClick={(event) => {
        event.stopPropagation();
        onRemove(id);
      }}
      className="-m-1 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="ariel-block-remove-btn inline-flex h-[26px] w-[26px] items-center justify-center rounded-full md:h-[calc(32px*var(--pc-scale))] md:w-[calc(32px*var(--pc-scale))]">
        <X className="h-3.5 w-3.5 md:h-[calc(16px*var(--pc-scale))] md:w-[calc(16px*var(--pc-scale))]" />
      </span>
    </button>
  );

  if (hasThumb && previewUrl) {
    return (
      <li
        data-testid={`direct-file-block-${id}`}
        className="ariel-file-block-photo ariel-file-card-size group relative shrink-0 overflow-hidden rounded-2xl md:rounded-[calc(20px*var(--pc-scale))]"
      >
        <button
          type="button"
          onClick={() => onPreview(id)}
          data-testid={`direct-file-preview-btn-${id}`}
          aria-label={`${file.name} 미리보기`}
          className="block h-full w-full cursor-pointer border-0 bg-transparent p-0 focus:outline-none"
        >
          <img
            src={previewUrl}
            alt={file.name}
            draggable={false}
            onError={() => setFailedUrl(previewUrl)}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
          />
        </button>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end gap-1.5 bg-gradient-to-t from-[#1B1319]/84 via-[#1B1319]/44 to-transparent px-2 pt-7 pb-2 text-left md:px-[calc(12px*var(--pc-scale))] md:pt-[calc(34px*var(--pc-scale))] md:pb-[calc(12px*var(--pc-scale))]">
          <div className="min-w-0 flex-1">
            <div
              className="line-clamp-2 break-all text-[11px] font-bold leading-tight text-[#FFFDF8] md:text-[calc(13.5px*var(--pc-scale))]"
              title={file.name}
            >
              {file.name}
            </div>
            <div className="mt-0.5 text-[10px] font-medium tabular-nums text-[#FFF8E0]/88 md:text-[calc(11.5px*var(--pc-scale))]">
              {formatBytes(file.size)}
            </div>
          </div>
          {removeButton && <div className="pointer-events-auto shrink-0">{removeButton}</div>}
        </div>
      </li>
    );
  }

  return (
    <li
      data-testid={`direct-file-block-${id}`}
      className="ariel-file-block-doc ariel-file-card-size relative flex shrink-0 flex-col justify-between gap-1.5 overflow-hidden rounded-2xl p-3 text-left md:rounded-[calc(20px*var(--pc-scale))] md:p-[calc(16px*var(--pc-scale))]"
    >
      {isImage && (
        <button
          type="button"
          onClick={() => onPreview(id)}
          data-testid={`direct-file-preview-btn-${id}`}
          aria-label={`${file.name} 미리보기`}
          className="absolute inset-0 z-10 cursor-pointer border-0 bg-transparent p-0 focus:outline-none"
        />
      )}

      <div className="flex shrink-0 items-center justify-between gap-1.5">
        <div className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] bg-[rgba(197,143,46,0.14)] md:h-[calc(48px*var(--pc-scale))] md:w-[calc(48px*var(--pc-scale))] md:rounded-[calc(13px*var(--pc-scale))]">
          <DirectMimeIcon mimeType={file.type} />
        </div>
        <span className="rounded-full bg-[rgba(206,162,78,0.18)] px-2 py-0.5 text-[10px] font-extrabold tracking-wider text-[#9E6D17] md:px-[calc(9px*var(--pc-scale))] md:py-[calc(4px*var(--pc-scale))] md:text-[calc(11.5px*var(--pc-scale))]">
          {extLabel}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <div
          className="line-clamp-2 break-all text-[12px] font-bold leading-[1.3] text-[#2E232B] md:text-[calc(14px*var(--pc-scale))]"
          title={file.name}
        >
          {file.name}
        </div>
      </div>

      <div className="flex shrink-0 items-end justify-between gap-1.5">
        <span className="truncate pb-0.5 text-[11px] font-semibold tabular-nums text-[#6F5F6B] md:text-[calc(12.5px*var(--pc-scale))]">
          {formatBytes(file.size)}
        </span>
        {removeButton && <div className="relative z-20 shrink-0">{removeButton}</div>}
      </div>
    </li>
  );
}

export function DirectTransferPanel({
  onBackHome,
  onOpenDevices,
  onTriggerDialogue,
}: DirectTransferPanelProps) {
  const isMobile = useIsMobileViewport();
  const [step, setStep] = useState<1 | 2>(1);
  const [status, setStatus] = useState<DirectScreenStatus>('compose');
  const [selectedFiles, setSelectedFiles] = useState<SelectedDirectFile[]>([]);
  const [targets, setTargets] = useState<DirectTransferTargetDto[]>([]);
  const [targetsLoading, setTargetsLoading] = useState(true);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const [draggingDrop, setDraggingDrop] = useState(false);
  const [pickerSheetOpen, setPickerSheetOpen] = useState(false);
  const [previewFileId, setPreviewFileId] = useState<number | null>(null);

  // Swipe gesture state
  const [swipeDeltaPx, setSwipeDeltaPx] = useState(0);
  const [swiping, setSwiping] = useState(false);
  const swipeStartXRef = useRef<number | null>(null);
  const swipeStartYRef = useRef<number | null>(null);
  const swipeAxisRef = useRef<'x' | 'y' | null>(null);
  const swipeViewportRef = useRef<HTMLDivElement>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const nextIdRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const objectUrlsRef = useRef<Set<string>>(new Set());

  const sending = progress !== null;

  useEffect(() => {
    preloadCharacterAssets();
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

  const loadTargets = useCallback(async () => {
    setTargetsLoading(true);
    setTargetsError(null);
    try {
      const res = await fetchDirectTransferTargets();
      if (!mountedRef.current) return;
      setTargets(res.items);
      setSelectedDeviceId((prev) => {
        if (prev && res.items.some((d) => d.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setTargetsError(
        err instanceof ApiClientError ? err.message : '수신 가능한 기기 목록을 불러오지 못했습니다.',
      );
    } finally {
      if (mountedRef.current) setTargetsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTargets();
  }, [loadTargets]);

  useEffect(() => {
    if (!pickerSheetOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPickerSheetOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickerSheetOpen]);

  const revokeUrl = (url: string | null) => {
    if (!url) return;
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current.delete(url);
  };

  const addFiles = (files: File[]) => {
    if (sending || files.length === 0) return;
    const added = files.map((file) => {
      nextIdRef.current += 1;
      let previewUrl: string | null = null;
      if (isPreviewableImage(file) && typeof URL.createObjectURL === 'function') {
        previewUrl = URL.createObjectURL(file);
        objectUrlsRef.current.add(previewUrl);
      }
      return { id: nextIdRef.current, file, previewUrl };
    });
    setSelectedFiles((prev) => [...prev, ...added]);
    setFailureMessage(null);
  };

  const removeFile = (id: number, fromLightbox = false) => {
    if (sending) return;
    const target = selectedFiles.find((item) => item.id === id);
    if (target) revokeUrl(target.previewUrl);
    if (fromLightbox || previewFileId === id) {
      const remainingImages = previewableImages.filter((item) => item.id !== id);
      const removedIndex = previewableImages.findIndex((item) => item.id === id);
      if (remainingImages.length === 0) {
        setPreviewFileId(null);
      } else {
        const nextIdx = Math.min(Math.max(removedIndex, 0), remainingImages.length - 1);
        setPreviewFileId(remainingImages[nextIdx]?.id ?? null);
      }
    }
    setSelectedFiles((prev) => prev.filter((item) => item.id !== id));
  };

  const clearFiles = () => {
    if (sending) return;
    for (const item of selectedFiles) revokeUrl(item.previewUrl);
    setPreviewFileId(null);
    setSelectedFiles([]);
  };

  const selectedTotalBytes = selectedFiles.reduce((sum, item) => sum + item.file.size, 0);
  const selectedDevice = useMemo(
    () => targets.find((d) => d.id === selectedDeviceId) ?? null,
    [targets, selectedDeviceId],
  );

  const previewableImages = useMemo(
    () => selectedFiles.filter((item) => isPreviewableImage(item.file)),
    [selectedFiles],
  );

  const lightboxFiles = useMemo<FileDto[]>(
    () =>
      previewableImages.map((item, idx) => ({
        id: String(item.id),
        bundleId: 'local-direct',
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

  const startSend = async () => {
    if (controllerRef.current || selectedFiles.length === 0 || !selectedDevice) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setFailureMessage(null);
    setProgress({ loaded: 0, total: selectedTotalBytes, percent: 0 });

    try {
      await sendDirectTransferWithProgress({
        targetDeviceId: selectedDevice.id,
        files: selectedFiles.map((item) => item.file),
        signal: controller.signal,
        onProgress: (next) => {
          if (!mountedRef.current || controllerRef.current !== controller) return;
          setProgress({ ...next, total: next.total > 0 ? next.total : selectedTotalBytes });
        },
      });
      if (!mountedRef.current) return;
      setStatus('success');
      onTriggerDialogue('uploadSuccess');
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError && err.code === 'UPLOAD_ABORTED') {
        // Stay on step 2 when user manually cancels upload.
        setStatus('compose');
        setStep(2);
      } else {
        setFailureMessage(
          err instanceof ApiClientError
            ? err.message
            : '네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.',
        );
        setStatus('failed');
        onTriggerDialogue('uploadFail');
      }
    } finally {
      controllerRef.current = null;
      if (mountedRef.current) setProgress(null);
    }
  };

  const handleConfirmFinish = () => {
    clearFiles();
    setStatus('compose');
    setStep(1);
    onBackHome();
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!sending && status === 'compose') setDraggingDrop(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setDraggingDrop(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDraggingDrop(false);
    if (status === 'compose') {
      addFiles(Array.from(event.dataTransfer.files));
    }
  };

  // Horizontal swipe gesture inside cloud (separated from FileRail scrolling)
  const swipePointerIdRef = useRef<number | null>(null);
  const swipeDeltaRef = useRef(0);
  const finishSwipeRef = useRef<() => void>(() => {});

  const handleSwipePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (status !== 'compose' || sending) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-file-rail="true"], button, a, input, textarea')) return;
    swipePointerIdRef.current = event.pointerId ?? 0;
    swipeStartXRef.current = event.clientX;
    swipeStartYRef.current = event.clientY;
    swipeAxisRef.current = null;
    swipeDeltaRef.current = 0;
    setSwipeDeltaPx(0);
    setSwiping(false);
    if (typeof event.pointerId === 'number') {
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore synthetic or unsupported pointer capture errors.
      }
    }
  };

  const handleSwipePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (swipeStartXRef.current === null || swipeStartYRef.current === null) return;
    if (swipePointerIdRef.current !== null && (event.pointerId ?? 0) !== swipePointerIdRef.current) {
      return;
    }
    const dx = event.clientX - swipeStartXRef.current;
    const dy = event.clientY - swipeStartYRef.current;
    if (swipeAxisRef.current === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      swipeAxisRef.current = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    }
    if (swipeAxisRef.current !== 'x') return;
    setSwiping(true);
    // Dampen overscroll past edges
    const nextDelta = (step === 1 && dx > 0) || (step === 2 && dx < 0) ? dx * 0.22 : dx;
    swipeDeltaRef.current = nextDelta;
    setSwipeDeltaPx(nextDelta);
  };

  const finishSwipe = () => {
    if (swipeStartXRef.current === null) return;
    const width = swipeViewportRef.current?.clientWidth || 320;
    const threshold = Math.min(80, Math.max(44, width * 0.15));
    const finalDelta = swipeDeltaRef.current;
    if (swipeAxisRef.current === 'x') {
      if (step === 1 && finalDelta < -threshold) {
        setStep(2);
      } else if (step === 2 && finalDelta > threshold) {
        setStep(1);
      }
    }
    swipePointerIdRef.current = null;
    swipeStartXRef.current = null;
    swipeStartYRef.current = null;
    swipeAxisRef.current = null;
    swipeDeltaRef.current = 0;
    setSwiping(false);
    setSwipeDeltaPx(0);
  };

  finishSwipeRef.current = finishSwipe;

  useEffect(() => {
    const onWindowPointerEnd = (event: globalThis.PointerEvent) => {
      if (swipeStartXRef.current === null) return;
      if (
        swipePointerIdRef.current !== null &&
        typeof event.pointerId === 'number' &&
        event.pointerId !== swipePointerIdRef.current
      ) {
        return;
      }
      finishSwipeRef.current();
    };
    window.addEventListener('pointerup', onWindowPointerEnd);
    window.addEventListener('pointercancel', onWindowPointerEnd);
    return () => {
      window.removeEventListener('pointerup', onWindowPointerEnd);
      window.removeEventListener('pointercancel', onWindowPointerEnd);
    };
  }, []);

  const openFilePicker = () => {
    if (sending) return;
    if (isMobile) {
      setPickerSheetOpen(true);
    } else {
      fileInputRef.current?.click();
    }
  };

  const hiddenInputs = (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        data-testid="direct-file-input"
        disabled={sending}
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
        data-testid="direct-media-input"
        disabled={sending}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          addFiles(files);
        }}
      />
    </>
  );

  const trackTransform = `translateX(calc(${step === 1 ? '0%' : '-50%'} + ${swipeDeltaPx}px))`;

  const step1Content = (
    <div className="flex h-full w-1/2 shrink-0 flex-col px-2.5">
      <div className="flex flex-1 flex-col justify-center gap-3 py-1.5">
        <h2 className="m-0 mb-1 text-center text-[22px] font-extrabold tracking-tight text-[#2E232B] md:mb-[calc(14px*var(--pc-scale))] md:text-[calc(25px*var(--pc-scale))]">
          어떤 파일을 보낼까요?
        </h2>

        {selectedFiles.length === 0 ? (
          <button
            type="button"
            data-testid="direct-empty-dropzone"
            disabled={sending}
            onClick={openFilePicker}
            className={`flex h-[136px] w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-[1.4px] border-dashed px-4 transition-colors disabled:cursor-not-allowed disabled:opacity-55 md:h-[calc(196px*var(--pc-scale))] md:gap-[calc(10px*var(--pc-scale))] md:rounded-[calc(20px*var(--pc-scale))] ${
              draggingDrop
                ? 'border-[#C6902C] bg-[#FFF8E7]'
                : 'border-[rgba(206,162,78,0.56)] bg-[#FFFAEE]/65 hover:bg-[#FFF8E7]/85'
            }`}
          >
            <span className="flex h-[38px] w-[38px] items-center justify-center rounded-full bg-[rgba(206,162,78,0.16)] text-[#9E6D17] md:h-[calc(50px*var(--pc-scale))] md:w-[calc(50px*var(--pc-scale))]">
              <FileImage className="h-5 w-5 md:h-[calc(26px*var(--pc-scale))] md:w-[calc(26px*var(--pc-scale))]" />
            </span>
            <span className="text-[12.5px] font-semibold text-[#6F5F6B] md:text-[calc(13.5px*var(--pc-scale))]">
              {isMobile ? '선택한 파일이 여기에 표시됩니다' : '여기를 클릭하거나 파일을 끌어다 놓으세요'}
            </span>
          </button>
        ) : (
          <div data-testid="direct-file-list">
            <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
              <div className="flex items-center gap-2.5 text-xs font-bold tabular-nums text-[#6F5F6B] md:gap-[calc(12px*var(--pc-scale))] md:text-[calc(13.5px*var(--pc-scale))]">
                <span>{selectedFiles.length}개</span>
                <span>{formatBytes(selectedTotalBytes)}</span>
              </div>
              <button
                type="button"
                data-testid="direct-clear-btn"
                onClick={clearFiles}
                disabled={sending}
                className="cursor-pointer border-0 bg-transparent px-1 py-0.5 text-xs font-bold text-[#C83E5D] hover:underline disabled:opacity-50 md:text-[calc(13.5px*var(--pc-scale))]"
              >
                전체 비우기
              </button>
            </div>
            <FileRail testId="direct-file-rail" itemCount={selectedFiles.length}>
              {selectedFiles.map((item) => (
                <DirectFileCard
                  key={item.id}
                  item={item}
                  readonly={false}
                  disabled={sending}
                  onPreview={(id) => setPreviewFileId(id)}
                  onRemove={(id) => removeFile(id)}
                />
              ))}
            </FileRail>
          </div>
        )}

        <button
          type="button"
          data-testid="direct-pick-files-btn"
          disabled={sending}
          onClick={openFilePicker}
          className="ariel-tile-champagne inline-flex h-[44px] w-full cursor-pointer items-center justify-center rounded-full text-sm font-bold transition-all disabled:cursor-not-allowed disabled:opacity-50 md:h-[calc(44px*var(--pc-scale))] md:text-[calc(14px*var(--pc-scale))]"
        >
          파일 선택
        </button>
      </div>

      <div className="flex shrink-0 items-center justify-end px-1.5 pt-1.5 pb-5">
        <button
          type="button"
          data-testid="direct-next-step-btn"
          onClick={() => setStep(2)}
          className="inline-flex cursor-pointer items-center gap-2 border-0 bg-transparent py-1 text-[13.5px] font-bold whitespace-nowrap text-[#2E232B] md:text-[calc(14px*var(--pc-scale))]"
        >
          <span>보낼 곳 선택하기</span>
          <span className="ariel-tile-royal inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full md:h-[calc(38px*var(--pc-scale))] md:w-[calc(38px*var(--pc-scale))]">
            <ArrowRight className="h-[18px] w-[18px]" />
          </span>
        </button>
      </div>
    </div>
  );

  const step2Content = (
    <div className="flex h-full w-1/2 shrink-0 flex-col px-2.5">
      <div className="flex min-h-0 flex-1 flex-col justify-center gap-3 py-1.5">
        <div className="flex items-center justify-center gap-2">
          <h2 className="m-0 text-center text-[22px] font-extrabold tracking-tight text-[#2E232B] md:text-[calc(25px*var(--pc-scale))]">
            어디로 보낼까요?
          </h2>
          <button
            type="button"
            data-testid="direct-refresh-targets-btn"
            aria-label="기기 목록 새로고침"
            title="새로고침"
            disabled={targetsLoading || sending}
            onClick={() => void loadTargets()}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#9E6D17] transition-colors hover:bg-[rgba(206,162,78,0.14)] disabled:opacity-45"
          >
            <RotateCw className={`h-4 w-4 ${targetsLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {targetsError !== null ? (
          <div
            role="alert"
            className="rounded-2xl border border-[#D64E6D]/35 bg-[#FFF4F6] px-4 py-3 text-center text-xs font-semibold text-[#C83E5D]"
          >
            {targetsError}
          </div>
        ) : targetsLoading && targets.length === 0 ? (
          <div role="status" className="py-8 text-center text-sm text-[#948590]">
            승인된 기기를 불러오는 중
          </div>
        ) : targets.length === 0 ? (
          <div className="ariel-card flex flex-col items-center gap-2.5 rounded-2xl px-4 py-6 text-center">
            <p className="m-0 text-sm font-semibold text-[#6F5F6B]">
              직접 전송을 받을 수 있는 승인된 기기가 아직 없어요.
            </p>
            <button
              type="button"
              onClick={onOpenDevices}
              className="ariel-tile-champagne inline-flex h-10 cursor-pointer items-center justify-center rounded-full px-4 text-xs font-bold"
            >
              기기 관리로 이동
            </button>
          </div>
        ) : (
          <div
            data-testid="direct-device-list"
            className="flex max-h-[220px] flex-col gap-2 overflow-y-auto pr-0.5 md:max-h-[calc(310px*var(--pc-scale))]"
          >
            {targets.map((device) => {
              const selected = device.id === selectedDeviceId;
              const statusLabel = device.directReceiveEnabled ? '자동 수신 켜짐' : '알림으로 수신';
              const subLine = device.model ? `${device.model}, ${statusLabel}` : statusLabel;
              return (
                <button
                  key={device.id}
                  type="button"
                  disabled={sending}
                  data-testid={`direct-target-${device.id}`}
                  aria-pressed={selected}
                  onClick={() => setSelectedDeviceId(device.id)}
                  className={`flex w-full cursor-pointer items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left transition-all disabled:cursor-not-allowed disabled:opacity-60 md:rounded-[calc(18px*var(--pc-scale))] md:px-[calc(18px*var(--pc-scale))] md:py-[calc(14px*var(--pc-scale))] ${
                    selected
                      ? 'border-[1.5px] border-[#C6902C] bg-gradient-to-br from-[#FFFAF0] to-[#FCF1D8] shadow-[0_6px_16px_rgba(197,143,46,0.14)]'
                      : 'border border-[rgba(206,162,78,0.36)] bg-[#FFFEFA] hover:border-[rgba(206,162,78,0.65)]'
                  }`}
                >
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl md:h-[calc(46px*var(--pc-scale))] md:w-[calc(46px*var(--pc-scale))] md:rounded-[calc(13px*var(--pc-scale))] ${
                      selected
                        ? 'bg-gradient-to-br from-[#DBAA47] to-[#9E6D17] text-[#FFFDF8]'
                        : 'bg-[rgba(206,162,78,0.14)] text-[#9E6D17]'
                    }`}
                  >
                    <DeviceKindIcon device={device} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14.5px] font-bold text-[#2E232B] md:text-[calc(16px*var(--pc-scale))]">
                      {device.name}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-[#6F5F6B] md:text-[calc(13px*var(--pc-scale))]">
                      {subLine}
                    </span>
                  </span>
                  <span
                    className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border-[1.5px] ${
                      selected
                        ? 'border-[#C6902C] bg-[#C6902C] text-[#FFFDF8]'
                        : 'border-[rgba(206,162,78,0.5)] bg-transparent'
                    }`}
                  >
                    {selected && <Check className="h-3.5 w-3.5" strokeWidth={2.5} />}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="px-0.5 text-xs font-medium text-[#6F5F6B] md:text-[calc(12.5px*var(--pc-scale))]">
          보낼 파일 {selectedFiles.length}개 ({formatBytes(selectedTotalBytes)})
        </div>

        {progress !== null && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs font-semibold tabular-nums text-[#6F5F6B]">
              <span>전송 중 {progress.percent}%</span>
              <span>
                {formatBytes(progress.loaded)} / {formatBytes(progress.total)}
              </span>
            </div>
            <div
              data-testid="direct-progress-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.percent}
              className="h-2 w-full overflow-hidden rounded-full bg-[#EFE5D2]"
            >
              <div
                className="ariel-gauge-fill h-full rounded-full transition-[width] duration-150"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2.5 px-1.5 pt-1.5 pb-5">
        <button
          type="button"
          disabled={sending}
          data-testid="direct-prev-step-btn"
          onClick={() => setStep(1)}
          className="inline-flex cursor-pointer items-center gap-2 border-0 bg-transparent py-1 text-[13.5px] font-bold whitespace-nowrap text-[#6F5F6B] disabled:opacity-45 md:text-[calc(14px*var(--pc-scale))]"
        >
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[rgba(206,162,78,0.56)] bg-[#FFFEFA] text-[#9E6D17] md:h-[calc(38px*var(--pc-scale))] md:w-[calc(38px*var(--pc-scale))]">
            <ArrowLeft className="h-[17px] w-[17px]" />
          </span>
          <span>파일 선택</span>
        </button>

        {sending ? (
          <button
            type="button"
            data-testid="direct-cancel-btn"
            onClick={() => controllerRef.current?.abort()}
            className="inline-flex h-[44px] min-w-[118px] cursor-pointer items-center justify-center rounded-full border border-[#D64E6D]/40 bg-[#FFF4F6] px-5 text-sm font-bold whitespace-nowrap text-[#C83E5D] md:h-[calc(44px*var(--pc-scale))]"
          >
            취소
          </button>
        ) : (
          <button
            type="button"
            data-testid="direct-send-btn"
            disabled={selectedFiles.length === 0 || !selectedDevice}
            onClick={() => void startSend()}
            className="ariel-tile-royal inline-flex h-[44px] min-w-[118px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-5 text-sm font-bold whitespace-nowrap transition-all disabled:cursor-not-allowed disabled:opacity-45 md:h-[calc(44px*var(--pc-scale))] md:min-w-[130px] md:text-[calc(14px*var(--pc-scale))]"
          >
            <Send className="h-4 w-4" />
            <span>전송</span>
          </button>
        )}
      </div>
    </div>
  );

  const resultContent =
    status === 'success' ? (
      <div
        data-testid="direct-success-view"
        className="flex min-h-0 flex-1 flex-col px-2.5"
      >
        <div className="flex flex-1 flex-col justify-center gap-3 py-1.5">
          <h2
            data-testid="direct-success-title"
            className="m-0 mb-1 text-center text-[22px] font-extrabold tracking-tight text-[#2E232B] md:mb-[calc(14px*var(--pc-scale))] md:text-[calc(25px*var(--pc-scale))]"
          >
            {withRo(selectedDevice?.name ?? '기기')} 파일을 보냈어요.
          </h2>
          <div>
            <div className="mb-2 flex items-center justify-between px-0.5">
              <div className="flex items-center gap-2.5 text-xs font-bold tabular-nums text-[#6F5F6B] md:text-[calc(13.5px*var(--pc-scale))]">
                <span>{selectedFiles.length}개</span>
                <span>{formatBytes(selectedTotalBytes)}</span>
              </div>
              <span className="text-xs font-bold text-[#2F9E66]">전송 완료</span>
            </div>
            <FileRail testId="direct-sent-rail" itemCount={selectedFiles.length}>
              {selectedFiles.map((item) => (
                <DirectFileCard
                  key={item.id}
                  item={item}
                  readonly
                  disabled={false}
                  onPreview={(id) => setPreviewFileId(id)}
                  onRemove={() => {}}
                />
              ))}
            </FileRail>
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-center px-1.5 pt-1.5 pb-5">
          <button
            type="button"
            data-testid="direct-success-confirm-btn"
            onClick={handleConfirmFinish}
            className="ariel-tile-royal inline-flex h-[44px] w-full cursor-pointer items-center justify-center rounded-full text-sm font-bold transition-all md:h-[calc(44px*var(--pc-scale))] md:w-auto md:min-w-[220px] md:text-[calc(14px*var(--pc-scale))]"
          >
            확인
          </button>
        </div>
      </div>
    ) : (
      <div
        data-testid="direct-failed-view"
        className="flex min-h-0 flex-1 flex-col px-2.5"
      >
        <div className="flex flex-1 flex-col justify-center gap-3 py-1.5">
          <h2
            data-testid="direct-failed-title"
            className="m-0 mb-1 text-center text-[22px] font-extrabold tracking-tight text-[#2E232B] md:mb-[calc(14px*var(--pc-scale))] md:text-[calc(25px*var(--pc-scale))]"
          >
            전송 요청이 실패했어요...
          </h2>
          <div className="flex flex-col gap-2 rounded-2xl border border-[#C83E5D]/30 bg-[#FFF4F6] p-4">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#C83E5D]/12 text-[#C83E5D]">
                {selectedDevice ? <DeviceKindIcon device={selectedDevice} /> : <Smartphone className="h-4 w-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14.5px] font-bold text-[#2E232B]">
                  {selectedDevice?.name ?? '선택한 기기'}
                </div>
                <div className="mt-0.5 text-xs text-[#6F5F6B]">
                  보낼 파일 {selectedFiles.length}개 ({formatBytes(selectedTotalBytes)})
                </div>
              </div>
            </div>
            <p className="m-0 text-[12.5px] leading-relaxed text-[#8E344B]">
              {failureMessage ?? '네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2.5 px-1.5 pt-1.5 pb-5">
          <button
            type="button"
            data-testid="direct-failed-back-devices-btn"
            disabled={sending}
            onClick={() => {
              setStatus('compose');
              setStep(2);
            }}
            className="inline-flex cursor-pointer items-center gap-2 border-0 bg-transparent py-1 text-[13.5px] font-bold whitespace-nowrap text-[#6F5F6B] disabled:cursor-not-allowed disabled:opacity-50 md:text-[calc(14px*var(--pc-scale))]"
          >
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[rgba(206,162,78,0.56)] bg-[#FFFEFA] text-[#9E6D17] md:h-[calc(38px*var(--pc-scale))] md:w-[calc(38px*var(--pc-scale))]">
              <ArrowLeft className="h-[17px] w-[17px]" />
            </span>
            <span>기기 선택</span>
          </button>
          <button
            type="button"
            data-testid="direct-retry-btn"
            disabled={sending}
            onClick={() => void startSend()}
            className="ariel-tile-royal inline-flex h-[44px] min-w-[128px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-5 text-sm font-bold whitespace-nowrap transition-all disabled:opacity-50 md:h-[calc(44px*var(--pc-scale))] md:text-[calc(14px*var(--pc-scale))]"
          >
            <RotateCw className={`h-4 w-4 ${sending ? 'animate-spin' : ''}`} />
            <span>{sending ? '재시도 중...' : '재시도'}</span>
          </button>
        </div>
      </div>
    );

  const cloudBody =
    status === 'compose' ? (
      <div
        ref={swipeViewportRef}
        data-testid="direct-swipe-viewport"
        onPointerDown={handleSwipePointerDown}
        onPointerMove={handleSwipePointerMove}
        onPointerUp={finishSwipe}
        onPointerCancel={finishSwipe}
        style={{ touchAction: 'pan-y' }}
        className={`min-h-0 flex-1 overflow-hidden select-none ${swiping ? 'cursor-grabbing' : 'cursor-grab'}`}
      >
        <div
          style={{ transform: trackTransform }}
          className={`flex h-full w-[200%] ${
            swiping ? '' : 'transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]'
          }`}
        >
          {step1Content}
          {step2Content}
        </div>
      </div>
    ) : (
      resultContent
    );

  const headerDots =
    status === 'compose' ? (
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="1단계 파일 선택"
          onClick={() => setStep(1)}
          className={`h-[7px] cursor-pointer rounded-full border-0 p-0 transition-all ${
            step === 1 ? 'w-[22px] bg-[#C6902C]' : 'w-[7px] bg-[rgba(206,162,78,0.34)]'
          }`}
        />
        <button
          type="button"
          aria-label="2단계 기기 선택"
          onClick={() => setStep(2)}
          className={`h-[7px] cursor-pointer rounded-full border-0 p-0 transition-all ${
            step === 2 ? 'w-[22px] bg-[#C6902C]' : 'w-[7px] bg-[rgba(206,162,78,0.34)]'
          }`}
        />
      </div>
    ) : null;

  const mobileCharSrc = DIRECT_PUSH_ASSETS.mobile[status];
  const desktopCharSrc = DIRECT_PUSH_ASSETS.desktop[status];

  return (
    <>
      {hiddenInputs}

      {isMobile ? (
        /* Mobile full-bleed cloud thought bubble layout */
        <section
          data-testid="direct-panel-mobile"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className="relative flex min-h-screen w-full flex-col overflow-hidden"
        >
        {/* Full-bleed top cloud thought bubble extending down to ~70% of viewport */}
        <div className="relative z-10 h-[min(72vh,652px)] min-h-[540px] w-full shrink-0">
          <TopFullCloudSvg />
          <div className="relative z-10 flex h-[min(58vh,516px)] min-h-[430px] flex-col px-3.5 pt-4 pb-1">
            <div className="mb-0.5 flex shrink-0 items-center justify-between border-b border-[rgba(206,162,78,0.22)] px-1.5 pb-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="direct-back-home-btn"
                  aria-label="홈으로 돌아가기"
                  onClick={onBackHome}
                  className="-ml-1.5 inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-[10px] border-0 bg-transparent text-[#9E6D17] hover:bg-[rgba(206,162,78,0.12)]"
                >
                  <ArrowLeft className="h-5 w-5" />
                </button>
                <h1 className="m-0 text-[18px] font-extrabold tracking-tight text-[#2E232B]">
                  직접 전송
                </h1>
              </div>
              {headerDots}
            </div>
            {cloudBody}
          </div>
        </div>

        {/* 3 thought dots (hidden on failure so storm cloud effect doesn't collide) */}
        {status !== 'failed' && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-[min(69vh,625px)] left-[28%] z-20"
          >
            <span className="ariel-thought-dot absolute top-0 left-0.5 h-[17px] w-[17px]" />
            <span className="ariel-thought-dot absolute top-[19px] left-[22px] h-3 w-3" />
            <span className="ariel-thought-dot absolute top-[34px] left-[37px] h-[7.5px] w-[7.5px]" />
          </div>
        )}

        {/* Handwritten '전송마법 구상중...' text (hidden on success/failure) */}
        {status === 'compose' && (
          <div className="ariel-hand-font pointer-events-none absolute top-[min(73vh,660px)] left-5 z-20 text-[19px] leading-[1.22] text-[#2F232C]">
            전송마법
            <br />
            구상중...
          </div>
        )}

        {/* Foreground large Ariel overlapping cloud bottom-right */}
        <img
          src={mobileCharSrc}
          alt="아리엘 직접 전송"
          data-testid="direct-char-mobile"
          data-status={status}
          draggable={false}
          className="pointer-events-none absolute -right-24 -bottom-4 z-20 h-[min(47vh,432px)] w-auto select-none"
        />
        </section>
      ) : (
        /* PC wide layout: Left non-floating Ariel + face-left text + non-overlapping thought dots + Right cloud */
        <section
          data-testid="direct-panel-pc"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className="grid min-h-0 flex-1 grid-cols-[minmax(400px,35%)_minmax(620px,1fr)] items-stretch gap-[calc(56px*var(--pc-scale))] pt-1 pb-[calc(28px*var(--pc-scale))]"
        >
        {/* Left: NO floating animation on PC direct transfer character */}
        <div className="relative flex min-h-[560px] flex-col items-center justify-end">
          <div className="relative inline-flex items-end justify-center">
            {status === 'compose' && (
              <div className="ariel-hand-font pointer-events-none absolute top-[29%] left-[8%] z-20 text-[calc(22px*var(--pc-scale))] leading-[1.24] whitespace-nowrap text-[#2F232C]">
                전송마법
                <br />
                구상중...
              </div>
            )}
            <img
              src={desktopCharSrc}
              alt="아리엘 직접 전송"
              data-testid="direct-char-pc"
              data-status={status}
              draggable={false}
              className="pointer-events-none -mb-[calc(18px*var(--pc-scale))] h-[clamp(480px,66vh,calc(680px*var(--pc-scale)))] w-auto select-none"
            />
          </div>
        </div>

        {/* Right: Spacious cloud thought bubble with % padding & non-overlapping left thought dots */}
        <div className="relative flex min-w-0 items-center justify-center">
          <div className="relative flex h-[clamp(640px,80vh,calc(820px*var(--pc-scale)))] w-full flex-col">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-[38%] left-[calc(-80px*var(--pc-scale))] z-20 h-[calc(68px*var(--pc-scale))] w-[calc(76px*var(--pc-scale))]"
            >
              <span className="ariel-thought-dot absolute top-[68%] left-0 h-[calc(12px*var(--pc-scale))] w-[calc(12px*var(--pc-scale))]" />
              <span className="ariel-thought-dot absolute top-[42%] left-[26%] h-[calc(18px*var(--pc-scale))] w-[calc(18px*var(--pc-scale))]" />
              <span className="ariel-thought-dot absolute top-[10%] left-[60%] h-[calc(25px*var(--pc-scale))] w-[calc(25px*var(--pc-scale))]" />
            </div>

            <PcThoughtCloudSvg />

            <div className="relative z-10 flex min-h-0 flex-1 flex-col pt-[9.5%] pr-[11.5%] pb-[8.5%] pl-[11.5%]">
              <div className="flex shrink-0 items-center justify-between border-b border-[rgba(206,162,78,0.22)] pb-3.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="direct-pc-back-home-btn"
                    aria-label="홈으로 돌아가기"
                    onClick={onBackHome}
                    className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-[10px] border-0 bg-transparent text-[#9E6D17] hover:bg-[rgba(206,162,78,0.12)]"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                  <h1 className="m-0 text-[calc(21px*var(--pc-scale))] font-extrabold text-[#2E232B]">
                    직접 전송
                  </h1>
                </div>
                {headerDots}
              </div>

              {cloudBody}
            </div>
          </div>
        </div>
        </section>
      )}
      {pickerSheetOpen &&
        createPortal(
          <div
            data-testid="direct-picker-sheet-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="파일 선택 방식"
            onClick={(event) => {
              if (event.target === event.currentTarget) setPickerSheetOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-end bg-[#181217]/45 backdrop-blur-[2px] md:hidden"
          >
            <div className="w-full rounded-t-[28px] border-t border-[rgba(206,162,78,0.4)] bg-[#FFFEFB] px-5 pt-3 pb-7 shadow-2xl">
              <div className="mx-auto mb-4 h-1 w-9 rounded-full bg-[#E2D4B7]" />
              <div className="mb-4 text-center text-base font-bold text-[#2E232B]">
                어떤 파일을 올릴래요?
              </div>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  data-testid="direct-sheet-file-card"
                  onClick={() => {
                    setPickerSheetOpen(false);
                    fileInputRef.current?.click();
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
                  data-testid="direct-sheet-photo-card"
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

      {/* Lightbox preview for selected or sent images */}
      {previewIndex >= 0 && (
        <LightboxModal
          files={lightboxFiles}
          initialIndex={previewIndex}
          onClose={() => setPreviewFileId(null)}
          readOnly={status !== 'compose'}
          onRemoveFile={
            status === 'compose'
              ? (file) => {
                  const id = Number(file.id);
                  if (Number.isFinite(id)) removeFile(id, true);
                }
              : undefined
          }
          removeDisabled={sending}
        />
      )}
    </>
  );
}
