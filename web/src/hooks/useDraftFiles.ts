import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { desktop, isDesktopFile, localImageSrc, type DesktopFile } from '../desktop/bridge';
import type { FileDto } from '../types/api';
import { canBrowserRenderImageDirectly } from '../utils/format';

const RASTER_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'ico']);

export interface DraftFile {
  id: number;
  file: File | DesktopFile;
  /** Address of a browser-renderable image, or null for every other file. */
  previewUrl: string | null;
  isImage: boolean;
}

function isPreviewableImage(file: File | DesktopFile): boolean {
  const mime = file.type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/svg+xml') return false;
  if (mime.length > 0) return canBrowserRenderImageDirectly(mime);
  const dot = file.name.lastIndexOf('.');
  if (dot <= 0 || dot === file.name.length - 1) return false;
  return RASTER_IMAGE_EXTENSIONS.has(file.name.slice(dot + 1).trim().toLowerCase());
}

function revokeObjectUrl(url: string) {
  if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
}

/**
 * Files picked on this device before they are sent, with their image previews and lightbox position.
 * `onDraftChange` learns whether leaving the screen would drop any.
 */
export function useDraftFiles(onDraftChange?: (hasDraft: boolean) => void) {
  const [items, setItems] = useState<DraftFile[]>([]);
  const [previewFileId, setPreviewFileId] = useState<number | null>(null);
  const nextIdRef = useRef(0);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const desktopFilesRef = useRef<Set<DesktopFile>>(new Set());

  useEffect(() => {
    const urls = objectUrlsRef.current;
    const desktopFiles = desktopFilesRef.current;
    return () => {
      urls.forEach(revokeObjectUrl);
      urls.clear();
      if (desktopFiles.size > 0) void desktop.forgetFiles([...desktopFiles]);
      desktopFiles.clear();
    };
  }, []);

  const hasDraft = items.length > 0;
  useEffect(() => {
    if (!hasDraft) return undefined;
    onDraftChange?.(true);
    return () => onDraftChange?.(false);
  }, [hasDraft, onDraftChange]);

  const release = ({ file, previewUrl }: DraftFile) => {
    if (isDesktopFile(file)) {
      void desktop.forgetFiles([file]);
      desktopFilesRef.current.delete(file);
    } else if (previewUrl) {
      revokeObjectUrl(previewUrl);
      objectUrlsRef.current.delete(previewUrl);
    }
  };

  const images = useMemo(() => items.filter((item) => item.isImage), [items]);

  const lightboxFiles = useMemo<FileDto[]>(
    () =>
      images.map((item, index) => ({
        id: String(item.id),
        bundleId: 'local-draft',
        originalName: item.file.name,
        mimeType: item.file.type || 'image/jpeg',
        size: item.file.size,
        sha256: String(item.id),
        hasThumbnail: Boolean(item.previewUrl),
        width: null,
        height: null,
        sortOrder: index,
        createdAt: item.file.lastModified || 0,
        downloadUrl: item.previewUrl ?? '',
        thumbnailUrl: item.previewUrl,
        previewUrl: item.previewUrl,
      })),
    [images],
  );

  /** Appends files and returns the resulting count. */
  const add = (files: (File | DesktopFile)[]): number => {
    const added = files.map((file) => {
      nextIdRef.current += 1;
      const isImage = isPreviewableImage(file);
      let previewUrl: string | null = null;
      if (isDesktopFile(file)) {
        desktopFilesRef.current.add(file);
        if (isImage) previewUrl = localImageSrc(file);
      } else if (isImage && typeof URL.createObjectURL === 'function') {
        previewUrl = URL.createObjectURL(file);
        objectUrlsRef.current.add(previewUrl);
      }
      return { id: nextIdRef.current, file, previewUrl, isImage };
    });
    setItems((prev) => [...prev, ...added]);
    return items.length + added.length;
  };

  const remove = (id: number) => {
    const target = items.find((item) => item.id === id);
    if (!target) return;
    release(target);
    if (previewFileId !== null) {
      const removedIndex = images.findIndex((item) => item.id === id);
      const remaining = images.filter((item) => item.id !== id);
      const next = remaining[Math.min(Math.max(removedIndex, 0), remaining.length - 1)];
      setPreviewFileId(next?.id ?? null);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  };

  const clear = () => {
    items.forEach(release);
    setPreviewFileId(null);
    setItems([]);
  };

  return {
    items,
    totalBytes: items.reduce((sum, item) => sum + item.file.size, 0),
    lightboxFiles,
    previewIndex:
      previewFileId === null ? -1 : images.findIndex((item) => item.id === previewFileId),
    openPreview: setPreviewFileId,
    closePreview: useCallback(() => setPreviewFileId(null), []),
    add,
    remove,
    clear,
  };
}
