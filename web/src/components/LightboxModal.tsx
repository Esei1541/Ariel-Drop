import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { imageSrc, isDesktop, type DesktopFile } from '../desktop/bridge';
import type { DocumentFile } from '../document/source';
import type { FileDto } from '../types/api';
import { canBrowserRenderImageDirectly, formatBytes, isVideoMimeType } from '../utils/format';
import { DocumentViewer } from './DocumentViewer';
import { Icon } from './Icon';
import { VideoPlayer } from './VideoPlayer';

export interface LightboxFile extends FileDto {
  isNew?: boolean;
  markedForDelete?: boolean;
  /** Content of a file that is not on the server yet. Only documents need it. */
  localFile?: File | DesktopFile;
}

interface LightboxModalProps {
  files: LightboxFile[];
  initialIndex: number;
  onClose: () => void;
  onDownloadFile?: (file: LightboxFile) => void;
  /** Shown next to the download button. */
  renderStatus?: (file: LightboxFile) => ReactNode;
  onRemoveFile?: (file: LightboxFile) => void;
  onToggleDeleteFile?: (file: LightboxFile) => void;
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
  return sources.map(imageSrc);
}

const isVideoFile = (file: FileDto) => isVideoMimeType(file.mimeType, file.originalName);

const isDocumentFile = (file: LightboxFile): file is LightboxFile & DocumentFile =>
  Boolean(file.documentKind && (file.documentUrl || file.localFile));

/** Picture to fetch ahead for a neighbour. Videos and documents load only once they are open. */
function preloadSource(file: LightboxFile | undefined): string | undefined {
  return file && !isVideoFile(file) && !isDocumentFile(file) ? buildPreviewSources(file)[0] : undefined;
}

/**
 * Whether a drag from here may show another file. On a document a mouse selects text, and a finger
 * scrolls what is wider than its frame.
 */
function swipesFrom(target: Element, pointerType: string): boolean {
  const viewer = target.closest('.docv');
  if (!viewer) return true;
  if (pointerType === 'mouse' || viewer.classList.contains('full') || target.closest('input, button')) {
    return false;
  }
  const scroller = target.closest('.docv-scroll');
  return !scroller || scroller.scrollWidth <= scroller.clientWidth;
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
    !isLoaded && Boolean(file.thumbnailUrl && imageSrc(file.thumbnailUrl) !== src);

  if (src === undefined) {
    return (
      <div data-testid="lightbox-image" role="status" className="lightbox-title">
        미리 볼 수 없는 이미지입니다.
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
          src={imageSrc(file.thumbnailUrl)}
          alt=""
          aria-hidden="true"
          data-testid="lightbox-thumb-placeholder"
          draggable={false}
          className="pointer-events-none"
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
        className={`transition-opacity duration-150 ${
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
  renderStatus,
  onRemoveFile,
  onToggleDeleteFile,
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
  const safeIndex = Math.min(Math.max(index, 0), Math.max(count - 1, 0));
  const file = files[safeIndex];
  const open = file !== undefined;

  const prevNeighborSrc = preloadSource(files[safeIndex - 1]);
  const nextNeighborSrc = preloadSource(files[safeIndex + 1]);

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

  const move = (delta: number) =>
    setIndex((current) => Math.min(Math.max(current + delta, 0), Math.max(count - 1, 0)));

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        // There they move the cursor.
        if (event.target instanceof HTMLInputElement) return;
        event.preventDefault();
        const delta = event.key === 'ArrowLeft' ? -1 : 1;
        setIndex((current) => Math.min(Math.max(current + delta, 0), count - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, count, onClose]);

  // Prefetch adjacent slides so swipe/arrow navigation renders immediately.
  // Keep URL strings as deps so parent re-renders do not re-trigger, and avoid clearing img.src.
  useEffect(() => {
    if (!open) return;
    const preloaded: HTMLImageElement[] = [];
    for (const url of new Set([prevNeighborSrc, nextNeighborSrc])) {
      if (!url) continue;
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

  const atStart = safeIndex <= 0;
  const atEnd = safeIndex >= count - 1;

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
    if (event.target instanceof Element && !swipesFrom(event.target, event.pointerType)) return;
    const pointerId = event.pointerId ?? 0;
    activePointerIdRef.current = pointerId;
    dragStartXRef.current = event.clientX;
    dragMovedRef.current = false;
    setIsDragging(true);
    setDragOffsetX(0);
    // Capturing would take the tap away from a player. Touches stay with their target anyway.
    const onPlayer =
      event.target instanceof Element && event.target.closest('.video-inline-stage, .docv');
    if (typeof event.pointerId === 'number' && !onPlayer) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const pointerId = event.pointerId ?? 0;
    if (activePointerIdRef.current !== pointerId || dragStartXRef.current === null) return;
    if (!Number.isFinite(event.clientX)) return;
    const delta = event.clientX - dragStartXRef.current;
    if (Math.abs(delta) > 8) dragMovedRef.current = true;
    const pastEdge = (atStart && delta > 0) || (atEnd && delta < 0);
    setDragOffsetX(pastEdge ? delta * 0.22 : delta);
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

    if (delta < -threshold) move(1);
    else if (delta > threshold) move(-1);
  };

  // Portal to body so no ancestor stacking context sits above the overlay.
  return createPortal(
    <div
      className="lightbox-overlay"
      data-testid="lightbox-modal"
      role="dialog"
      aria-modal="true"
      aria-label={file.originalName}
      onClick={closeOnBackdrop}
    >
      <div className="lightbox-top">
        <div className="min-w-0">
          <div className="lightbox-title" data-testid="lightbox-filename" title={file.originalName}>
            {file.originalName}
          </div>
          <div className="lightbox-counter" data-testid="lightbox-counter">
            {safeIndex + 1} / {count}
            {file.markedForDelete && (
              <span className="lightbox-removed-badge" data-testid="lightbox-removed-badge">
                삭제 예정
              </span>
            )}
          </div>
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          className="lightbox-close"
          data-testid="lightbox-close-btn"
          aria-label="닫기"
          title="닫기"
          onClick={onClose}
        >
          <Icon name="x" size={22} />
        </button>
      </div>

      <div className="lightbox-stage" onClick={closeOnBackdrop}>
        <button
          type="button"
          className="lightbox-nav"
          data-testid="lightbox-prev-btn"
          aria-label="이전 이미지"
          title="이전 이미지"
          disabled={atStart}
          onClick={() => move(-1)}
        >
          <Icon name="chevronLeft" size={28} />
        </button>

        <div
          ref={viewportRef}
          className="lightbox-img-wrap overflow-hidden"
          data-testid="lightbox-viewport"
          onClick={closeOnBackdrop}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishDrag(event.pointerId ?? 0, event.clientX)}
          onPointerCancel={(event) => finishDrag(event.pointerId ?? 0, null)}
          style={{ touchAction: count > 1 ? 'pan-y' : 'auto' }}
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
            {isVideoFile(file) ? (
              <VideoPlayer key={file.id} file={file} />
            ) : isDocumentFile(file) ? (
              <DocumentViewer key={file.id} file={file} />
            ) : (
              <LightboxImage key={file.id} file={file} onBackdropClick={closeOnBackdrop} />
            )}
          </div>
        </div>

        <button
          type="button"
          className="lightbox-nav"
          data-testid="lightbox-next-btn"
          aria-label="다음 이미지"
          title="다음 이미지"
          disabled={atEnd}
          onClick={() => move(1)}
        >
          <Icon name="chevronRight" size={28} />
        </button>
      </div>

      <div className="lightbox-bottom">
        <span className="lightbox-size">{formatBytes(file.size)}</span>
        {renderStatus?.(file)}
        {readOnly ? null : onToggleDeleteFile && !file.isNew ? (
          file.markedForDelete ? (
            <button
              type="button"
              className="ariel-btn pearl"
              data-testid="edit-lightbox-restore-btn"
              onClick={() => onToggleDeleteFile(file)}
            >
              <Icon name="rotateCcw" size={15} />
              <span>삭제 취소</span>
            </button>
          ) : (
            <button
              type="button"
              className="ariel-btn danger"
              data-testid="edit-lightbox-mark-delete-btn"
              onClick={() => onToggleDeleteFile(file)}
            >
              <Icon name="trash" size={15} />
              <span>삭제 예정으로 표시</span>
            </button>
          )
        ) : onRemoveFile ? (
          <button
            type="button"
            className="ariel-btn danger"
            data-testid="upload-lightbox-remove-btn"
            onClick={() => {
              setIndex(Math.min(safeIndex, Math.max(count - 2, 0)));
              onRemoveFile(file);
            }}
          >
            <Icon name="trash" size={15} />
            <span>목록에서 제거</span>
          </button>
        ) : (
          <a
            className="ariel-btn royal"
            href={file.downloadUrl}
            download={file.originalName}
            data-testid="lightbox-download-link"
            onClick={(event) => {
              if (isDesktop) event.preventDefault();
              onDownloadFile?.(file);
            }}
          >
            <Icon name="download" size={15} />
            <span>다운로드</span>
          </a>
        )}
      </div>
    </div>,
    document.body,
  );
}
