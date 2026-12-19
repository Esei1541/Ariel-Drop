import { ChevronLeft, ChevronRight, Download, ImageOff, X } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { FileDto } from '../types/api';
import { canBrowserRenderImageDirectly, formatBytes } from '../utils/format';

interface LightboxModalProps {
  files: FileDto[];
  initialIndex: number;
  onClose: () => void;
  onDownloadFile?: (file: FileDto) => void;
  onRemoveFile?: (file: FileDto) => void;
  removeDisabled?: boolean;
  readOnly?: boolean;
}

function buildPreviewSources(file: FileDto): string[] {
  const sources: string[] = [];
  if (file.previewUrl) sources.push(file.previewUrl);
  if (canBrowserRenderImageDirectly(file.mimeType) && !sources.includes(file.downloadUrl)) {
    sources.push(file.downloadUrl);
  }
  if (file.thumbnailUrl && !sources.includes(file.thumbnailUrl)) {
    sources.push(file.thumbnailUrl);
  }
  return sources;
}

function LightboxImage({
  file,
  onBackdropClick,
}: {
  file: FileDto;
  onBackdropClick: (event: MouseEvent<HTMLElement>) => void;
}) {
  const sources = buildPreviewSources(file);
  const [sourceIndex, setSourceIndex] = useState(0);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  const src = sources[sourceIndex];
  const isLoaded = src !== undefined && loadedSrc === src;
  const showThumbPlaceholder =
    !isLoaded && Boolean(file.thumbnailUrl && file.thumbnailUrl !== src);

  if (src === undefined) {
    return (
      <div
        data-testid="lightbox-image"
        role="status"
        className="ariel-card flex flex-col items-center gap-3 rounded-2xl px-8 py-10 text-sm font-semibold text-[#6F5F6B]"
      >
        <ImageOff className="h-10 w-10 text-[#C6902C]" />
        <span>미리 볼 수 없는 이미지입니다.</span>
      </div>
    );
  }

  return (
    <div
      data-testid="lightbox-image-frame"
      onClick={onBackdropClick}
      className="relative flex h-full w-full items-center justify-center"
    >
      {showThumbPlaceholder && file.thumbnailUrl && (
        <img
          src={file.thumbnailUrl}
          alt=""
          aria-hidden="true"
          data-testid="lightbox-thumb-placeholder"
          draggable={false}
          className="pointer-events-none max-h-full max-w-full object-contain opacity-90 select-none"
        />
      )}
      <img
        key={src}
        src={src}
        alt={file.originalName}
        data-testid="lightbox-image"
        draggable={false}
        onLoad={() => setLoadedSrc(src)}
        onError={() => setSourceIndex((prev) => prev + 1)}
        className={`max-h-full max-w-full object-contain select-none transition-opacity duration-150 ${
          showThumbPlaceholder ? 'absolute inset-0 m-auto opacity-0' : 'opacity-100'
        }`}
      />
    </div>
  );
}

export function LightboxModal({
  files,
  initialIndex,
  onClose,
  onDownloadFile,
  onRemoveFile,
  removeDisabled = false,
  readOnly = false,
}: LightboxModalProps) {
  const [index, setIndex] = useState(initialIndex);
  const [prevInitialIndex, setPrevInitialIndex] = useState(initialIndex);
  if (prevInitialIndex !== initialIndex) {
    setPrevInitialIndex(initialIndex);
    setIndex(initialIndex);
  }

  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const activePointerIdRef = useRef<number | null>(null);
  const dragStartXRef = useRef<number | null>(null);
  const dragMovedRef = useRef(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const count = files.length;
  const safeIndex = count > 0 ? Math.min(Math.max(index, 0), count - 1) : 0;
  const file = files[safeIndex];
  const open = file !== undefined;

  const prevNeighborFile = open && count > 1 ? files[(safeIndex - 1 + count) % count] : undefined;
  const nextNeighborFile = open && count > 1 ? files[(safeIndex + 1) % count] : undefined;
  const prevNeighborSrc = prevNeighborFile ? (buildPreviewSources(prevNeighborFile)[0] ?? null) : null;
  const nextNeighborSrc = nextNeighborFile ? (buildPreviewSources(nextNeighborFile)[0] ?? null) : null;

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      } else if (event.key === 'ArrowLeft' && count > 1) {
        event.preventDefault();
        setIndex((current) => {
          const clamped = Math.min(Math.max(current, 0), count - 1);
          return (clamped - 1 + count) % count;
        });
      } else if (event.key === 'ArrowRight' && count > 1) {
        event.preventDefault();
        setIndex((current) => {
          const clamped = Math.min(Math.max(current, 0), count - 1);
          return (clamped + 1) % count;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, count, onClose]);

  // Prefetch adjacent slides so swipe/arrow navigation renders immediately.
  // Keep URL strings as deps so parent re-renders do not re-trigger, and avoid clearing img.src.
  useEffect(() => {
    if (!open) return;
    const urls = new Set<string>();
    if (prevNeighborSrc) urls.add(prevNeighborSrc);
    if (nextNeighborSrc) urls.add(nextNeighborSrc);
    const preloaded: HTMLImageElement[] = [];
    for (const url of urls) {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      preloaded.push(img);
    }
    return () => {
      preloaded.length = 0;
    };
  }, [open, prevNeighborSrc, nextNeighborSrc]);

  if (file === undefined) return null;

  const goPrev = () =>
    setIndex((current) => {
      const clamped = Math.min(Math.max(current, 0), count - 1);
      return (clamped - 1 + count) % count;
    });
  const goNext = () =>
    setIndex((current) => {
      const clamped = Math.min(Math.max(current, 0), count - 1);
      return (clamped + 1) % count;
    });

  const closeOnBackdrop = (event: MouseEvent<HTMLElement>) => {
    if (dragMovedRef.current) {
      dragMovedRef.current = false;
      return;
    }
    if (event.target === event.currentTarget) onClose();
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (count <= 1) return;
    if (activePointerIdRef.current !== null) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (!Number.isFinite(event.clientX)) return;
    const pointerId = event.pointerId ?? 0;
    activePointerIdRef.current = pointerId;
    dragStartXRef.current = event.clientX;
    dragMovedRef.current = false;
    setIsDragging(true);
    setDragOffsetX(0);
    if (typeof event.pointerId === 'number') {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const pointerId = event.pointerId ?? 0;
    if (activePointerIdRef.current !== pointerId || dragStartXRef.current === null) return;
    if (!Number.isFinite(event.clientX)) return;
    const delta = event.clientX - dragStartXRef.current;
    if (Math.abs(delta) > 8) dragMovedRef.current = true;
    setDragOffsetX(delta);
  };

  const finishDrag = (pointerId: number, clientX: number | null) => {
    if (activePointerIdRef.current !== pointerId || dragStartXRef.current === null) return;
    const delta =
      clientX !== null && Number.isFinite(clientX) ? clientX - dragStartXRef.current : dragOffsetX;
    const width = viewportRef.current?.clientWidth || 320;
    const threshold = Math.min(72, Math.max(36, width * 0.16));
    activePointerIdRef.current = null;
    dragStartXRef.current = null;
    setIsDragging(false);
    setDragOffsetX(0);

    if (dragMovedRef.current) {
      // Clear on the next macrotask so a synthetic click right after pointerup is ignored,
      // while touch swipes that emit no click do not swallow the next backdrop tap.
      window.setTimeout(() => {
        dragMovedRef.current = false;
      }, 0);
    }

    if (delta < -threshold) {
      goNext();
    } else if (delta > threshold) {
      goPrev();
    }
  };

  // Portal to body: .ariel-panel uses backdrop-filter, which would otherwise contain fixed children.
  return createPortal(
    <div
      data-testid="lightbox-modal"
      role="dialog"
      aria-modal="true"
      aria-label={file.originalName}
      onClick={closeOnBackdrop}
      className="fixed inset-0 z-50 flex flex-col bg-[#181217]/95 backdrop-blur-sm select-none"
    >
      {/* Frameless Top Bar: Title directly on top-left + X icon on top-right */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3.5 pb-2 sm:px-6">
        <span
          data-testid="lightbox-filename"
          className="min-w-0 flex-1 truncate text-sm font-semibold text-[#FFFDF9]"
          title={file.originalName}
        >
          {file.originalName}
        </span>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={onClose}
          data-testid="lightbox-close-btn"
          aria-label="닫기"
          title="닫기"
          className="-mr-2 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#FFFDF9] transition-colors hover:bg-white/15"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* 3-Column Non-Overlapping Image Stage */}
      <div
        onClick={closeOnBackdrop}
        className="flex min-h-0 flex-1 items-center gap-1 px-1 sm:gap-2 sm:px-3"
      >
        {count > 1 && (
          <button
            type="button"
            onClick={goPrev}
            data-testid="lightbox-prev-btn"
            aria-label="이전 이미지"
            title="이전 이미지"
            className="inline-flex h-11 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl text-[#FFFDF9]/88 transition-colors hover:bg-white/10 hover:text-white sm:w-11"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}

        <div
          ref={viewportRef}
          data-testid="lightbox-viewport"
          onClick={closeOnBackdrop}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishDrag(event.pointerId ?? 0, event.clientX)}
          onPointerCancel={(event) => finishDrag(event.pointerId ?? 0, null)}
          style={{ touchAction: count > 1 ? 'pan-y' : 'auto' }}
          className="flex h-full min-w-0 flex-1 items-center justify-center overflow-hidden px-1"
        >
          <div
            onClick={closeOnBackdrop}
            style={{
              transform: dragOffsetX !== 0 ? `translate3d(${dragOffsetX}px, 0, 0)` : undefined,
            }}
            className={`flex h-full w-full items-center justify-center ${
              isDragging ? '' : 'transition-transform duration-200 ease-out'
            }`}
          >
            <LightboxImage key={file.id} file={file} onBackdropClick={closeOnBackdrop} />
          </div>
        </div>

        {count > 1 && (
          <button
            type="button"
            onClick={goNext}
            data-testid="lightbox-next-btn"
            aria-label="다음 이미지"
            title="다음 이미지"
            className="inline-flex h-11 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl text-[#FFFDF9]/88 transition-colors hover:bg-white/10 hover:text-white sm:w-11"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>

      {/* Sleek Bottom Scrim Bar (Metadata + Save Original) */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-4 pt-3 pb-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium tabular-nums text-[#F4ECE0]">
          {file.width !== null && file.height !== null && (
            <span>
              {file.width} x {file.height}
            </span>
          )}
          <span>{formatBytes(file.size)}</span>
          <span data-testid="lightbox-counter" className="font-bold text-[#FCE6A6]">
            {safeIndex + 1} / {count}
          </span>
        </div>
        {readOnly ? null : onRemoveFile ? (
          <button
            type="button"
            disabled={removeDisabled}
            data-testid="upload-lightbox-remove-btn"
            onClick={() => {
              const nextIdx = count > 1 ? Math.min(safeIndex, count - 2) : 0;
              setIndex(nextIdx);
              onRemoveFile(file);
            }}
            className="inline-flex min-h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-[#C83E5D] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#D64E6D] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X className="h-4 w-4" />
            <span>목록에서 제거</span>
          </button>
        ) : (
          <a
            href={file.downloadUrl}
            download={file.originalName}
            data-testid="lightbox-download-link"
            onClick={() => onDownloadFile?.(file)}
            className="ariel-tile-royal inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl px-4 text-xs font-semibold no-underline transition-all"
          >
            <Download className="h-4 w-4" />
            <span>다운로드</span>
          </a>
        )}
      </div>
    </div>,
    document.body,
  );
}
