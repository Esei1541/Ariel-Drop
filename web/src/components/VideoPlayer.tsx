import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import { imageSrc, isDesktop } from '../desktop/bridge';
import { useHasFinePointer, useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { useVideoPlayback } from '../hooks/useVideoPlayback';
import type { FileDto } from '../types/api';
import { videoKeyOf } from '../utils/videoKeys';
import { Icon } from './Icon';
import {
  VideoMenus,
  VideoPlayButton,
  VideoQualityLabel,
  VideoTime,
  VideoTrack,
  VideoVolume,
  type VideoMenu,
} from './VideoControls';
import { VideoFullscreenPlayer } from './VideoFullscreenPlayer';

/** `lock` is missing in the DOM types and in Safari. */
type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: 'landscape' | 'portrait') => Promise<void>;
};
const orientationOf = () => window.screen?.orientation as LockableOrientation | undefined;

function lockOrientation(orientation: 'landscape' | 'portrait') {
  void orientationOf()?.lock?.(orientation)?.catch(() => {});
}

function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener('change', listener);
      return () => list?.removeEventListener('change', listener);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? false);
}

/**
 * Video of the lightbox. Full screen restyles the same element instead of opening another one, so
 * the picture goes on without loading again.
 */
export function VideoPlayer({ file }: { file: FileDto }) {
  const playback = useVideoPlayback(file);
  const [menu, setMenu] = useState<VideoMenu>(null);
  const [full, setFull] = useState(false);
  const [cover, setCover] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef(false);
  const leftFullAtRef = useRef(-Infinity);

  const hasTouch = useMediaQuery('(pointer: coarse)');
  const isMobileViewport = useIsMobileViewport();
  const hasFinePointer = useHasFinePointer();
  const narrowVideo = useMediaQuery('(max-width: 599px)');
  const mobile = !isDesktop && (hasTouch || (isMobileViewport && !hasFinePointer));
  const portrait = useMediaQuery('(orientation: portrait)');
  const upright = playback.portraitRatio !== null;
  const tallRatio = mobile ? playback.portraitRatio : null;
  const lockToVideoRef = useRef(() => {});
  lockToVideoRef.current = () => {
    if (mobile) lockOrientation(upright ? 'portrait' : 'landscape');
  };

  const closeMenu = () => setMenu(null);
  const toggleMenu = (name: VideoMenu) => setMenu((current) => (current === name ? null : name));

  const exitFull = useCallback(() => {
    if (!fullRef.current) return;
    fullRef.current = false;
    leftFullAtRef.current = performance.now();
    setFull(false);
    setMenu(null);
    setScrub(null);
    try {
      orientationOf()?.unlock?.();
    } catch {
      // Nothing was locked.
    }
    if (document.fullscreenElement) void document.exitFullscreen?.()?.catch(() => {});
  }, []);

  const enterFull = async () => {
    fullRef.current = true;
    setFull(true);
    setMenu(null);
    setScrub(null);
    try {
      // iPhones have no such call and some windows refuse it. The player covers the page anyway.
      await rootRef.current?.requestFullscreen?.();
    } catch {
      return;
    }
    if (!fullRef.current) {
      if (document.fullscreenElement) void document.exitFullscreen?.()?.catch(() => {});
      return;
    }
    lockToVideoRef.current();
  };

  useEffect(() => {
    // The size of a file that is not sent yet may only arrive in full screen.
    if (fullRef.current) lockToVideoRef.current();
  }, [upright]);

  useEffect(() => {
    // The browser leaves full screen by itself on Escape and on the back gesture.
    const onChange = () => {
      if (!document.fullscreenElement) exitFull();
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      exitFull();
    };
  }, [exitFull]);

  const keysRef = useRef<(event: KeyboardEvent) => boolean>(() => false);
  keysRef.current = (event) => {
    if (full) return false;
    const key = videoKeyOf(event);
    if (key === 'escape') {
      // Some browsers still report the Escape that closed the full screen.
      if (performance.now() - leftFullAtRef.current < 300) return true;
      if (menu === null) return false;
      closeMenu();
    } else if (key === 'toggle') playback.toggle();
    else if (key === 'back') playback.seekBy(-10);
    else if (key === 'forward') playback.seekBy(10);
    else if (key === 'louder') playback.setVolume(playback.volume + 0.1);
    else if (key === 'quieter') playback.setVolume(playback.volume - 0.1);
    else if (key === 'mute') playback.toggleMute();
    else if (key === 'fullscreen') void enterFull();
    // The arrows to the sides turn the slides here.
    else return false;
    return true;
  };
  useEffect(() => {
    // Captured, because the lightbox listens on the window as well.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!keysRef.current(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  const rootClass = [
    full ? 'vid-player' : 'video-inline-stage',
    mobile || (!full && narrowVideo) ? 'mobile' : 'wide',
    full && mobile && (portrait ? 'port' : 'land'),
    !full && tallRatio !== null && 'tall',
    cover && full && 'is-cover',
    menu !== null && 'menu-on',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={rootRef}
      className={rootClass}
      style={tallRatio === null ? undefined : ({ '--ratio': tallRatio } as CSSProperties)}
      data-testid="video-player"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        // Only a finger on the picture itself may turn the slide.
        const onPicture = event.target instanceof Element && event.target.closest('.vid-frame');
        if (full || event.pointerType === 'mouse' || !onPicture) event.stopPropagation();
      }}
    >
      <div
        className="vid-frame"
        data-testid="video-frame"
        onClick={full ? undefined : menu !== null ? closeMenu : playback.toggle}
      >
        <video
          ref={playback.videoRef}
          className="vid-video"
          data-testid="lightbox-video"
          aria-label={file.originalName}
          poster={file.thumbnailUrl ? imageSrc(file.thumbnailUrl) : undefined}
          preload="metadata"
          playsInline
          {...playback.events}
        />
        {playback.failed && (
          <div className="vid-failed" role="status">
            재생할 수 없는 동영상입니다.
          </div>
        )}
      </div>

      {full ? (
        <VideoFullscreenPlayer
          name={file.originalName}
          playback={playback}
          menu={menu}
          onToggleMenu={toggleMenu}
          onCloseMenu={closeMenu}
          scrub={scrub}
          onScrub={setScrub}
          mobile={mobile}
          portrait={portrait}
          cover={cover}
          onToggleCover={() => setCover((current) => !current)}
          onRotate={
            orientationOf()?.lock
              ? () => lockOrientation(portrait ? 'landscape' : 'portrait')
              : undefined
          }
          onExit={exitFull}
        />
      ) : (
        <>
          {!playback.playing && !playback.failed && (
            <VideoPlayButton
              playback={playback}
              className="vid-big"
              size={22}
              testId="video-big-play-btn"
            />
          )}
          <div className="vid-controls">
            <VideoTrack playback={playback} scrub={scrub} onScrub={setScrub} />
            <div className="vid-row">
              <div className="vid-group">
                <VideoPlayButton
                  playback={playback}
                  className="vid-btn solid"
                  size={16}
                  testId="video-play-btn"
                />
                <VideoTime now={scrub ?? playback.time} duration={playback.duration} />
                <VideoVolume playback={playback} slider={!mobile && !narrowVideo} />
              </div>
              <div className="vid-group">
                <button
                  type="button"
                  className="vid-btn"
                  aria-label="화질"
                  aria-expanded={menu === 'quality'}
                  data-testid="video-quality-btn"
                  onClick={() => toggleMenu('quality')}
                >
                  <VideoQualityLabel playback={playback} />
                </button>
                <button
                  type="button"
                  className="vid-btn"
                  aria-label="전체화면"
                  data-testid="video-fullscreen-btn"
                  onClick={() => void enterFull()}
                >
                  <Icon name="maximize" size={17} />
                </button>
              </div>
            </div>
          </div>
          <VideoMenus playback={playback} menu={menu} onClose={closeMenu} />
        </>
      )}
    </div>
  );
}
