import type Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';
import { fetchVideoManifest } from '../api/client';
import { isDesktop, mediaSrc, playlistMediaSrc, playlistSrc } from '../desktop/bridge';
import type { FileDto, VideoManifestDto, VideoQualityId, VideoQualityOption } from '../types/api';
import {
  hlsQualities,
  resolveInitialQuality,
  resolvePlaybackTarget,
  useDefaultQuality,
  useVideoNetwork,
} from '../utils/videoQuality';

export const UPGRADE_POLL_MS = 2500;
const HLS_MIME_TYPE = 'application/vnd.apple.mpegurl';
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

/** Width by height of a picture that is taller than wide, and null for every other one. */
const portraitRatioOf = (width: number, height: number) =>
  width > 0 && width < height ? width / height : null;

const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));

/**
 * Requests of hls.js to `ariel://`, which wants its addresses escaped. Those to the local proxy of
 * the desktop app go out as they are.
 */
function openThroughApp(xhr: XMLHttpRequest, address: string) {
  const src = playlistMediaSrc(address);
  if (src === null) return;
  xhr.open('GET', src, true);
  // hls.js resolves segments against this one, and the slashes in `src` are escaped.
  Object.defineProperty(xhr, 'responseURL', { value: address });
}

/**
 * Plays one video in the `<video>` that takes `videoRef`: picks the quality, moves to a better one
 * once the server has it, and falls back when the browser cannot play what it got.
 */
export function useVideoPlayback(file: FileDto) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const manifestUrl = file.videoManifestUrl ?? null;
  const directUrl = file.videoStreamUrl ?? file.downloadUrl;

  const network = useVideoNetwork();
  const preferred = useDefaultQuality(isDesktop ? 'desktop' : network);

  const [manifest, setManifest] = useState<VideoManifestDto | null>(null);
  const [manifestSettled, setManifestSettled] = useState(manifestUrl === null);
  /** Quality picked by the user or by a fallback. Until then the default decides. */
  const [picked, setPicked] = useState<VideoQualityId | null>(null);
  /** Quality that could not be played before its encoding was done. */
  const [heldId, setHeldId] = useState<VideoQualityId | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const failedIdsRef = useRef(new Set<VideoQualityId>());
  /** Quality the server was last asked to prepare. */
  const askedRef = useRef<VideoQualityId | null>(null);

  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState<number | null>(null);
  const [mediaPortraitRatio, setMediaPortraitRatio] = useState<number | null>(null);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [rate, setRateState] = useState(1);
  const [volume, setVolumeState] = useState(1);
  const [muted, setMuted] = useState(false);

  /** Whether it should play, also while there is nothing to play yet. */
  const wantPlayRef = useRef(false);
  const rateRef = useRef(1);
  const positionRef = useRef(0);
  /** Whether the position of the element counts. It does not while a source is being replaced. */
  const loadedRef = useRef(false);
  /** Starts the current source. Null until it can. */
  const startRef = useRef<(() => void) | null>(null);

  const preferredRef = useRef(preferred);
  preferredRef.current = preferred;
  useEffect(() => {
    if (manifestUrl === null) return undefined;
    const controller = new AbortController();
    const prefer = preferredRef.current;
    void fetchVideoManifest(manifestUrl, prefer, controller.signal)
      .then((found) => {
        if (controller.signal.aborted || !Array.isArray(found?.qualities)) return;
        askedRef.current = prefer;
        setManifest(found);
      })
      // Without a manifest the original still has an address of its own.
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setManifestSettled(true);
      });
    return () => controller.abort();
  }, [manifestUrl]);

  const defaultId = manifest ? resolveInitialQuality(manifest, preferred) : 'original';
  const desiredId =
    picked ??
    (defaultId === 'original' && manifest && !manifest.canStreamOriginal
      ? (hlsQualities(manifest)[0]?.id ?? defaultId)
      : defaultId);
  const target = manifest ? resolvePlaybackTarget(manifest, desiredId) : null;
  const option: VideoQualityOption = target?.quality ?? {
    id: 'original',
    label: '원본',
    height: null,
    bitrateKbps: null,
    mode: 'direct',
    status: 'ready',
    url: directUrl,
  };
  const held = option.status !== 'ready' && heldId === option.id;
  const waiting = held || Boolean(target?.upgradingTo);
  const desiredReady =
    !manifest || manifest.qualities.find(({ id }) => id === desiredId)?.status === 'ready';
  const askFor = desiredId === 'original' || desiredReady ? null : desiredId;

  // Has the wanted quality prepared, and looks again and again while something else plays instead.
  useEffect(() => {
    if (manifestUrl === null || askFor === null) return undefined;
    const controller = new AbortController();
    let timer: number | undefined;
    let asking = false;
    const ask = async () => {
      asking = true;
      const found = await fetchVideoManifest(manifestUrl, askFor, controller.signal).catch(() => null);
      if (controller.signal.aborted) return;
      asking = false;
      if (Array.isArray(found?.qualities)) setManifest(found);
      if (waiting) timer = window.setTimeout(() => void ask(), UPGRADE_POLL_MS);
    };
    if (askedRef.current !== askFor) {
      askedRef.current = askFor;
      void ask();
    } else if (waiting) {
      timer = window.setTimeout(() => void ask(), UPGRADE_POLL_MS);
    }
    return () => {
      if (asking) askedRef.current = null;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [manifestUrl, askFor, waiting]);

  const fail = (source: VideoQualityOption, code: number) => {
    const failedIds = failedIdsRef.current;
    const originalWorks = Boolean(manifest?.canStreamOriginal) && !failedIds.has('original');
    if (source.mode === 'hls' && !originalWorks && source.status !== 'ready') {
      setHeldId(source.id);
      return;
    }
    failedIds.add(source.id);
    let next: VideoQualityId | undefined;
    if (source.mode === 'hls') {
      if (originalWorks) next = 'original';
    } else if (
      manifest?.transcodingAvailable &&
      (code === MEDIA_ERR_DECODE || code === MEDIA_ERR_SRC_NOT_SUPPORTED)
    ) {
      next = hlsQualities(manifest).find(({ id }) => !failedIds.has(id))?.id;
    }
    if (next) {
      setPicked(next);
      return;
    }
    wantPlayRef.current = false;
    setPlaying(false);
    setFailed(true);
  };

  const sourceRef = useRef({ option, fail });
  sourceRef.current = { option, fail };
  const sourceKey = manifestSettled && !held ? `${option.mode} ${option.id} ${option.url}` : null;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || sourceKey === null) return undefined;
    const source = sourceRef.current.option;
    let done = false;
    let hls: Hls | null = null;

    const giveUp = (code: number) => {
      if (!done) sourceRef.current.fail(source, code);
    };
    const start = () => {
      video.play()?.catch((error: unknown) => {
        if (done || (error as DOMException | null)?.name !== 'NotAllowedError') return;
        wantPlayRef.current = false;
        setPlaying(false);
      });
    };
    const makeStartable = () => {
      if (done) return;
      startRef.current = start;
      if (wantPlayRef.current) start();
    };
    const handleMetadata = () => {
      if (loadedRef.current) return;
      loadedRef.current = true;
      video.playbackRate = rateRef.current;
      if (Math.abs(video.currentTime - positionRef.current) > 0.25) {
        video.currentTime = positionRef.current;
      }
      if (wantPlayRef.current && video.paused) startRef.current?.();
    };
    // hls.js handles the errors of its own streams.
    const handleError = () => {
      if (!hls) giveUp(video.error?.code ?? 0);
    };

    const loadHls = async () => {
      const [{ default: HlsPlayer }, { default: workerPath }] = await Promise.all([
        import('hls.js'),
        import('hls.js/dist/hls.worker.js?url'),
      ]);
      if (done) return;
      if (!HlsPlayer.isSupported()) {
        if (video.canPlayType(HLS_MIME_TYPE) === '') {
          giveUp(MEDIA_ERR_SRC_NOT_SUPPORTED);
          return;
        }
        video.src = playlistSrc(source.url);
        makeStartable();
        return;
      }
      const player = new HlsPlayer({
        // Loaded from this site, as the desktop app allows no script made on the fly. hls.js goes
        // on without a worker when it does not start.
        enableWorker: true,
        workerPath,
        // A stream that is still being encoded would start at its newest part otherwise.
        startPosition: positionRef.current,
        xhrSetup: isDesktop ? openThroughApp : undefined,
      });
      hls = player;
      let recovered = false;
      player.on(HlsPlayer.Events.ERROR, (_event, { fatal, type }) => {
        if (!fatal || done) return;
        if (type === HlsPlayer.ErrorTypes.MEDIA_ERROR && !recovered) {
          recovered = true;
          player.recoverMediaError();
          return;
        }
        giveUp(MEDIA_ERR_SRC_NOT_SUPPORTED);
      });
      player.on(HlsPlayer.Events.MANIFEST_PARSED, makeStartable);
      player.loadSource(playlistSrc(source.url));
      player.attachMedia(video);
    };

    video.addEventListener('loadedmetadata', handleMetadata);
    video.addEventListener('error', handleError);
    video.defaultPlaybackRate = rateRef.current;
    if (source.mode === 'hls') {
      loadHls().catch(() => giveUp(MEDIA_ERR_SRC_NOT_SUPPORTED));
    } else {
      video.src = mediaSrc(source.url);
      makeStartable();
    }

    return () => {
      done = true;
      if (loadedRef.current) positionRef.current = video.currentTime;
      loadedRef.current = false;
      startRef.current = null;
      video.removeEventListener('loadedmetadata', handleMetadata);
      video.removeEventListener('error', handleError);
      hls?.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [sourceKey, attempt]);

  const knownDuration = manifest?.durationSec ?? file.durationSec ?? null;
  // The length of a stream grows while it is being encoded.
  const duration =
    (option.mode === 'hls' ? (knownDuration ?? mediaDuration) : (mediaDuration ?? knownDuration)) ?? 0;

  const forgetFailures = () => {
    failedIdsRef.current.clear();
    setHeldId(null);
    if (failed) {
      setFailed(false);
      setAttempt((current) => current + 1);
    }
  };

  const toggle = () => {
    const next = !wantPlayRef.current;
    wantPlayRef.current = next;
    setPlaying(next);
    if (!next) videoRef.current?.pause();
    else if (failed) forgetFailures();
    else startRef.current?.();
  };

  const seek = (to: number) => {
    const next = clamp(to, duration > 0 ? duration : Infinity);
    positionRef.current = next;
    setTime(next);
    if (loadedRef.current && videoRef.current) videoRef.current.currentTime = next;
  };

  const setRate = (value: number) => {
    rateRef.current = value;
    setRateState(value);
    const video = videoRef.current;
    if (!video) return;
    video.defaultPlaybackRate = value;
    video.playbackRate = value;
  };

  const applyVolume = (value: number, mute: boolean) => {
    setVolumeState(value);
    setMuted(mute);
    const video = videoRef.current;
    if (!video) return;
    video.volume = value;
    video.muted = mute;
  };

  /** Goes on `<video>`. The element tells nothing useful while its source is being replaced. */
  const events = {
    onLoadedMetadata: () => {
      const video = videoRef.current;
      if (video) setMediaPortraitRatio(portraitRatioOf(video.videoWidth, video.videoHeight));
    },
    onPlay: () => {
      wantPlayRef.current = true;
      setPlaying(true);
    },
    onPause: () => {
      if (!loadedRef.current) return;
      wantPlayRef.current = false;
      setPlaying(false);
    },
    onTimeUpdate: () => {
      const video = videoRef.current;
      if (!video || !loadedRef.current) return;
      positionRef.current = video.currentTime;
      setTime(video.currentTime);
    },
    onDurationChange: () => {
      const value = videoRef.current?.duration;
      setMediaDuration(value !== undefined && Number.isFinite(value) && value > 0 ? value : null);
    },
    onProgress: () => {
      const video = videoRef.current;
      if (!video || !loadedRef.current) return;
      const { buffered, currentTime } = video;
      for (let index = 0; index < buffered.length; index += 1) {
        if (buffered.start(index) <= currentTime + 0.5 && buffered.end(index) >= currentTime) {
          setBufferedEnd(buffered.end(index));
          return;
        }
      }
      setBufferedEnd(currentTime);
    },
  };

  return {
    videoRef,
    events,
    /** Set only for a video taller than wide. A file that is not sent yet has no size of its own. */
    portraitRatio:
      file.width && file.height ? portraitRatioOf(file.width, file.height) : mediaPortraitRatio,
    network,
    manifest,
    /** Quality on its way when `waiting`, else the one that plays. */
    qualityId: desiredId,
    waiting,
    pickQuality: (id: VideoQualityId) => {
      forgetFailures();
      setPicked(id);
    },
    failed,
    playing,
    toggle,
    time,
    duration,
    bufferedEnd,
    seek,
    /** From where the video is now, so that quick repeats add up. */
    seekBy: (seconds: number) => {
      const video = videoRef.current;
      seek((loadedRef.current && video ? video.currentTime : positionRef.current) + seconds);
    },
    rate,
    setRate,
    volume: muted ? 0 : volume,
    muted: muted || volume === 0,
    setVolume: (value: number) => {
      const next = clamp(value, 1);
      applyVolume(next, next === 0);
    },
    toggleMute: () => {
      const silent = muted || volume === 0;
      applyVolume(silent && volume === 0 ? 0.5 : volume, !silent);
    },
  };
}

export type VideoPlayback = ReturnType<typeof useVideoPlayback>;
