import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { VideoPlayback } from '../hooks/useVideoPlayback';
import { videoKeyOf } from '../utils/videoKeys';
import { VIDEO_RATES } from '../utils/videoQuality';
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

const HUD_HIDE_MS = 3000;
const DOUBLE_TAP_MS = 300;
const DRAG_THRESHOLD_PX = 10;
const SKIP_SECONDS = 10;
/** Seconds a drag across the whole width moves. */
const SEEK_SPAN_SECONDS = 120;

type Side = 'left' | 'right' | 'mid';

/** What the finger is doing, or did a moment ago. */
interface Gesture {
  left?: number;
  right?: number;
  /** A further skip the same way, which leaves the handle where it is. */
  repeat?: boolean;
  seek?: { from: number; to: number };
  vol?: boolean;
}

interface Press {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  side: Side;
  time: number;
  volume: number;
  mode: 'seek' | 'vol' | null;
  seekTo: number;
  /** The press only closed a menu. */
  dismissed: boolean;
}

interface VideoFullscreenPlayerProps {
  name: string;
  playback: VideoPlayback;
  menu: VideoMenu;
  onToggleMenu: (menu: VideoMenu) => void;
  onCloseMenu: () => void;
  scrub: number | null;
  onScrub: (seconds: number | null) => void;
  mobile: boolean;
  portrait: boolean;
  cover: boolean;
  onToggleCover: () => void;
  /** Undefined where the browser cannot turn the screen. */
  onRotate?: () => void;
  onExit: () => void;
}

/** Buttons and gestures over a video that fills the screen. */
export function VideoFullscreenPlayer({
  name,
  playback,
  menu,
  onToggleMenu,
  onCloseMenu,
  scrub,
  onScrub,
  mobile,
  portrait,
  cover,
  onToggleCover,
  onRotate,
  onExit,
}: VideoFullscreenPlayerProps) {
  const { playing, time, duration, volume, muted } = playback;
  const [hud, setHud] = useState(true);
  const [locked, setLocked] = useState(false);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  /** Counts what the user does, as each time starts the wait for hiding the buttons anew. */
  const [activity, setActivity] = useState(0);
  const pressRef = useRef<Press | null>(null);
  const lastTapRef = useRef<{ side: Side; at: number }>({ side: 'mid', at: -Infinity });
  const lastMoveRef = useRef(-Infinity);
  const tapTimerRef = useRef<number | undefined>(undefined);
  const gestureTimerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(tapTimerRef.current);
      window.clearTimeout(gestureTimerRef.current);
    },
    [],
  );

  const busy = menu !== null || locked || gesture !== null || scrub !== null;
  useEffect(() => {
    if (!hud || !playing || busy) return undefined;
    const timer = window.setTimeout(() => setHud(false), HUD_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [hud, playing, busy, activity]);

  const wakeHud = () => {
    setHud(true);
    setActivity((current) => current + 1);
  };
  const endGesture = (delay: number) => {
    window.clearTimeout(gestureTimerRef.current);
    gestureTimerRef.current = window.setTimeout(() => setGesture(null), delay);
  };
  const changeVolume = (value: number) => {
    playback.setVolume(value);
    setGesture({ vol: true });
  };
  const setLock = (next: boolean) => {
    setLocked(next);
    setHud(true);
    onCloseMenu();
  };

  const tap = (side: Side) => {
    const now = performance.now();
    const last = lastTapRef.current;
    const doubled = last.side === side && now - last.at < DOUBLE_TAP_MS;
    lastTapRef.current = { side, at: now };
    window.clearTimeout(tapTimerRef.current);
    if (side === 'mid') {
      // The second tap takes back what the first one did to the buttons.
      setHud((current) => !current);
      if (doubled) {
        playback.toggle();
        lastTapRef.current.at = -Infinity;
      }
      return;
    }
    const skipped = gesture?.[side] ?? 0;
    if (skipped > 0 || doubled) {
      playback.seekBy(side === 'left' ? -SKIP_SECONDS : SKIP_SECONDS);
      setGesture({ [side]: skipped + SKIP_SECONDS, repeat: skipped > 0 });
      endGesture(750);
      return;
    }
    // It may become a double tap, so the buttons wait for a moment.
    tapTimerRef.current = window.setTimeout(() => setHud((current) => !current), DOUBLE_TAP_MS);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (locked || event.button > 0 || pressRef.current) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const place = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
    if (event.pointerId !== undefined) event.currentTarget.setPointerCapture?.(event.pointerId);
    if (menu !== null) onCloseMenu();
    pressRef.current = {
      id: event.pointerId ?? 0,
      x: event.clientX,
      y: event.clientY,
      width: rect.width || 1,
      height: rect.height || 1,
      side: place < 0.35 ? 'left' : place > 0.65 ? 'right' : 'mid',
      time,
      volume,
      mode: null,
      seekTo: time,
      dismissed: menu !== null,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const press = pressRef.current;
    if (!press) {
      // A mouse brings the buttons back, but not right after a click that hid them.
      const now = performance.now();
      if (locked || event.pointerType !== 'mouse' || now - lastTapRef.current.at < 500) return;
      if (now - lastMoveRef.current < 200) return;
      lastMoveRef.current = now;
      wakeHud();
      return;
    }
    if (press.id !== (event.pointerId ?? 0)) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (press.mode === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_THRESHOLD_PX) return;
      press.mode = Math.abs(dx) > Math.abs(dy) ? 'seek' : 'vol';
      window.clearTimeout(tapTimerRef.current);
      window.clearTimeout(gestureTimerRef.current);
    }
    if (press.mode === 'seek') {
      const to = press.time + (dx / press.width) * SEEK_SPAN_SECONDS;
      press.seekTo = Math.max(0, duration > 0 ? Math.min(duration, to) : to);
      setGesture({ seek: { from: press.time, to: press.seekTo } });
    } else {
      changeVolume(press.volume - (dy / press.height) * 1.2);
    }
  };

  const finishPress = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const press = pressRef.current;
    if (!press || press.id !== (event.pointerId ?? 0)) return;
    pressRef.current = null;
    if (press.mode === null) {
      if (!cancelled && !press.dismissed) tap(press.side);
    } else if (press.mode === 'seek') {
      if (!cancelled) playback.seek(press.seekTo);
      setGesture(null);
    } else {
      endGesture(500);
    }
  };

  const keysRef = useRef<(event: KeyboardEvent) => boolean>(() => false);
  keysRef.current = (event) => {
    const key = videoKeyOf(event);
    if (key === null || locked) return key !== null;
    if (key === 'escape') {
      if (menu !== null) onCloseMenu();
      else onExit();
      return true;
    }
    if (key === 'fullscreen') {
      onExit();
      return true;
    }
    wakeHud();
    if (key === 'toggle') playback.toggle();
    else if (key === 'mute') playback.toggleMute();
    else if (key === 'back' || key === 'left') playback.seekBy(-SKIP_SECONDS);
    else if (key === 'forward' || key === 'right') playback.seekBy(SKIP_SECONDS);
    else {
      changeVolume(volume + (key === 'louder' ? 0.1 : -0.1));
      endGesture(500);
    }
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

  const seekBySeconds = gesture?.seek ? Math.round(gesture.seek.to - gesture.seek.from) : 0;
  const shownTime = gesture?.seek?.to ?? scrub ?? time;
  const volumePercent = `${Math.round(volume * 100)}%`;
  const layerClass = [
    'vid-full',
    !hud && 'hud-off',
    gesture !== null && 'g-on',
    gesture?.seek && 'g-seek',
    gesture?.vol && 'g-level',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={layerClass} data-testid="video-fullscreen">
      <div
        className="vid-gesture"
        data-testid="video-gesture"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishPress(event, false)}
        onPointerCancel={(event) => finishPress(event, true)}
      />

      <div className="vid-layer">
        {gesture?.left && (
          <div
            className={`vid-ripple left${gesture.repeat ? ' is-repeat' : ''}`}
            data-testid="video-ripple-left"
          >
            <Icon name="rewind" size={20} />
            <span key={gesture.left}>-{gesture.left}초</span>
          </div>
        )}
        {gesture?.right && (
          <div
            className={`vid-ripple right${gesture.repeat ? ' is-repeat' : ''}`}
            data-testid="video-ripple-right"
          >
            <span key={gesture.right}>+{gesture.right}초</span>
            <Icon name="fastForward" size={20} />
          </div>
        )}
        {gesture?.seek && (
          <div className="vid-seek-card" data-testid="video-seek-card">
            <div className="vid-seek-delta">
              {seekBySeconds < 0 ? '-' : '+'}
              {Math.abs(seekBySeconds)}초
            </div>
            <VideoTime now={gesture.seek.to} duration={duration} />
            <div className="vid-rail">
              <span
                className="vid-fill"
                style={{ width: `${duration > 0 ? (gesture.seek.to / duration) * 100 : 0}%` }}
              />
            </div>
          </div>
        )}
        {gesture?.vol && (
          <div className="vid-level right" data-testid="video-volume-level">
            <Icon name={muted ? 'volumeX' : 'volume2'} size={20} />
            <div className="vid-level-bar">
              <span style={{ height: volumePercent }} />
            </div>
            <span className="vid-level-text">{volumePercent}</span>
          </div>
        )}
      </div>

      <div className="vid-layer" onPointerDown={() => setActivity((current) => current + 1)}>
        {locked ? (
          <button
            type="button"
            className="vid-unlock"
            data-testid="video-unlock-btn"
            onClick={() => setLock(false)}
          >
            <Icon name="unlock" size={20} />
            <span>잠금 해제</span>
          </button>
        ) : (
          <>
            <div className="vid-top">
              <div className="vid-group vid-top-left">
                <button
                  type="button"
                  className="vid-btn"
                  aria-label="전체화면 나가기"
                  data-testid="video-back-btn"
                  onClick={onExit}
                >
                  <Icon name="arrowLeft" size={20} />
                </button>
                <span className="vid-name">{name}</span>
                <span className="vid-net" data-testid="video-network">
                  <Icon name={playback.network === 'wifi' ? 'wifi' : 'signal'} size={14} />
                  <span>{playback.network === 'wifi' ? 'Wi-Fi' : '셀룰러'}</span>
                </span>
              </div>
              <div className="vid-group vid-top-right">
                <button
                  type="button"
                  className="vid-btn"
                  aria-label="화질"
                  aria-expanded={menu === 'quality'}
                  data-testid="video-quality-btn"
                  onClick={() => onToggleMenu('quality')}
                >
                  <Icon name="sliders" size={17} />
                  <VideoQualityLabel playback={playback} />
                </button>
                <button
                  type="button"
                  className="vid-btn"
                  aria-label="배속"
                  aria-expanded={menu === 'rate'}
                  data-testid="video-rate-btn"
                  onClick={() => onToggleMenu('rate')}
                >
                  <Icon name="gauge" size={17} />
                  <span>{VIDEO_RATES.find(({ value }) => value === playback.rate)?.label}</span>
                </button>
                <button
                  type="button"
                  className="vid-btn"
                  aria-label="화면 잠금"
                  data-testid="video-lock-btn"
                  onClick={() => setLock(true)}
                >
                  <Icon name="lock" size={17} />
                </button>
              </div>
            </div>

            <div className="vid-center">
              <button
                type="button"
                className="vid-skip"
                aria-label="10초 뒤로"
                data-testid="video-skip-back-btn"
                onClick={() => playback.seekBy(-SKIP_SECONDS)}
              >
                <Icon name="rotateCcw" size={34} strokeWidth={1.7} />
                <span>10</span>
              </button>
              <VideoPlayButton
                playback={playback}
                className="vid-big"
                size={30}
                testId="video-play-btn"
              />
              <button
                type="button"
                className="vid-skip"
                aria-label="10초 앞으로"
                data-testid="video-skip-forward-btn"
                onClick={() => playback.seekBy(SKIP_SECONDS)}
              >
                <Icon name="rotateCw" size={34} strokeWidth={1.7} />
                <span>10</span>
              </button>
            </div>

            <div className="vid-bottom">
              <VideoTrack playback={playback} scrub={gesture?.seek?.to ?? scrub} onScrub={onScrub} />
              <div className="vid-row">
                <VideoTime now={shownTime} duration={duration} />
                <div className="vid-group">
                  <VideoVolume playback={playback} slider={!mobile} />
                  <button
                    type="button"
                    className="vid-btn"
                    aria-label="화면 비율"
                    data-testid="video-fit-btn"
                    onClick={onToggleCover}
                  >
                    <Icon name="proportions" size={17} />
                    <span>{cover ? '채우기' : '맞춤'}</span>
                  </button>
                  {mobile && onRotate && (
                    <button
                      type="button"
                      className="vid-btn vid-rotate"
                      aria-label={portrait ? '가로로 돌리기' : '세로로 돌리기'}
                      data-testid="video-rotate-btn"
                      onClick={onRotate}
                    >
                      <Icon name="smartphone" size={18} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="vid-btn"
                    aria-label="전체화면 종료"
                    data-testid="video-exit-fullscreen-btn"
                    onClick={onExit}
                  >
                    <Icon name="minimize" size={18} />
                  </button>
                </div>
              </div>
            </div>
            <VideoMenus playback={playback} menu={menu} onClose={onCloseMenu} />
          </>
        )}
      </div>
    </div>
  );
}
