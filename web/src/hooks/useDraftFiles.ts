import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  desktop,
  isDesktopFile,
  localImageSrc,
  localVideoSrc,
  type DesktopFile,
} from '../desktop/bridge';
import type { LightboxFile } from '../components/LightboxModal';
import { documentKindOf } from '../document/documentTypes';
import type { DocumentKind } from '../types/api';
import { canBrowserRenderImageDirectly, isVideoMimeType } from '../utils/format';

const RASTER_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'ico']);

export interface DraftFile {
  id: number;
  file: File | DesktopFile;
  /** Address of a browser-renderable image, or null for every other file. */
  previewUrl: string | null;
  isImage: boolean;
  /** Address a player can load. It stays apart from `previewUrl`, which goes into an `<img>`. */
  videoUrl: string | null;
  isVideo: boolean;
  /** How the document viewer shows this file. Null for anything but a document. */
  documentKind: DocumentKind | null;
  durationSec: number | null;
}

const LOCAL_VIDEO_THUMB_MAX = 320;
const LOCAL_VIDEO_PROBE_TIMEOUT_MS = 4000;

function probeLocalVideo(url: string): Promise<{ previewUrl: string | null; durationSec: number | null }> {
  if (typeof document === 'undefined' || typeof HTMLVideoElement === 'undefined') {
    return Promise.resolve({ previewUrl: null, durationSec: null });
  }
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;
    let durationSec: number | null = null;
    const finish = (previewUrl: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      resolve({ previewUrl, durationSec });
    };
    const captureFrame = () => {
      try {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        if (vw > 0 && vh > 0) {
          const scale = Math.min(1, LOCAL_VIDEO_THUMB_MAX / Math.max(vw, vh));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vw * scale));
          canvas.height = Math.max(1, Math.round(vh * scale));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
            if (dataUrl.startsWith('data:image/')) {
              finish(dataUrl);
              return;
            }
          }
        }
      } catch {
        // Ignore canvas capture errors (e.g. unsupported codec or jsdom).
      }
      finish(null);
    };
    const timer = window.setTimeout(() => finish(null), LOCAL_VIDEO_PROBE_TIMEOUT_MS);
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        durationSec = video.duration;
      }
      const targetTime = durationSec !== null ? Math.min(0.5, durationSec / 2) : 0;
      if (targetTime > 0) {
        video.onseeked = captureFrame;
        try {
          video.currentTime = targetTime;
        } catch {
          captureFrame();
        }
      } else {
        captureFrame();
      }
    };
    video.onerror = () => finish(null);
    if (!url.startsWith('blob:')) {
      video.crossOrigin = 'anonymous';
    }
    video.src = url;
  });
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
 * Files picked on this device before they are sent, with their previews and lightbox position.
 * `onDraftChange` learns whether leaving the screen would drop any.
 */
export function useDraftFiles(onDraftChange?: (hasDraft: boolean) => void) {
  const [items, setItems] = useState<DraftFile[]>([]);
  const [previewFileId, setPreviewFileId] = useState<number | null>(null);
  const nextIdRef = useRef(0);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const desktopFilesRef = useRef<Set<DesktopFile>>(new Set());

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const urls = objectUrlsRef.current;
    const desktopFiles = desktopFilesRef.current;
    return () => {
      mountedRef.current = false;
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

  const release = ({ file, previewUrl, videoUrl }: DraftFile) => {
    if (isDesktopFile(file)) {
      void desktop.forgetFiles([file]);
      desktopFilesRef.current.delete(file);
      return;
    }
    for (const url of [previewUrl, videoUrl]) {
      if (!url || !url.startsWith('blob:')) continue;
      revokeObjectUrl(url);
      objectUrlsRef.current.delete(url);
    }
  };

  const media = useMemo(() => items.filter((item) => item.isImage || item.isVideo || item.documentKind), [items]);

  const lightboxFiles = useMemo<LightboxFile[]>(
    () =>
      media.map((item, index) => ({
        id: String(item.id),
        bundleId: 'local-draft',
        originalName: item.file.name,
        mimeType:
          item.file.type ||
          (item.isVideo ? 'video/mp4' : item.documentKind ? 'application/octet-stream' : 'image/jpeg'),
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
        durationSec: item.durationSec,
        videoStreamUrl: item.videoUrl,
        documentKind: item.documentKind,
        localFile: item.documentKind ? item.file : undefined,
      })),
    [media],
  );

  /** Appends files and returns the resulting count. */
  const add = (files: (File | DesktopFile)[]): number => {
    const added = files.map((file) => {
      nextIdRef.current += 1;
      const isImage = isPreviewableImage(file);
      const isVideo = !isImage && isVideoMimeType(file.type || 'application/octet-stream', file.name);
      let url: string | null = null;
      if (isDesktopFile(file)) {
        desktopFilesRef.current.add(file);
        if (isVideo) url = localVideoSrc(file);
        else if (isImage) url = localImageSrc(file);
      } else if ((isImage || isVideo) && typeof URL.createObjectURL === 'function') {
        url = URL.createObjectURL(file);
        objectUrlsRef.current.add(url);
      }
      return {
        id: nextIdRef.current,
        file,
        previewUrl: isImage ? url : null,
        isImage,
        videoUrl: isVideo ? url : null,
        isVideo,
        documentKind: isImage || isVideo ? null : documentKindOf(file.type, file.name),
        durationSec: null,
      };
    });
    setItems((prev) => [...prev, ...added]);
    for (const item of added) {
      if (!item.isVideo || !item.videoUrl) continue;
      void probeLocalVideo(item.videoUrl).then(({ previewUrl, durationSec }) => {
        if (!mountedRef.current || (previewUrl === null && durationSec === null)) return;
        setItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  previewUrl: previewUrl ?? entry.previewUrl,
                  durationSec: durationSec ?? entry.durationSec,
                }
              : entry,
          ),
        );
      });
    }
    return items.length + added.length;
  };

  const remove = (id: number) => {
    const target = items.find((item) => item.id === id);
    if (!target) return;
    release(target);
    if (previewFileId !== null) {
      const removedIndex = media.findIndex((item) => item.id === id);
      const remaining = media.filter((item) => item.id !== id);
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
      previewFileId === null ? -1 : media.findIndex((item) => item.id === previewFileId),
    openPreview: setPreviewFileId,
    closePreview: useCallback(() => setPreviewFileId(null), []),
    add,
    remove,
    clear,
  };
}
