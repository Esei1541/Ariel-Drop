import { createContext, use, useRef, type PointerEvent } from 'react';
import { isDesktop } from '../desktop/bridge';
import type { VideoPlayback } from '../hooks/useVideoPlayback';
import { formatVideoDuration } from '../utils/format';
import {
  setDefaultQuality,
  useDefaultQuality,
  VIDEO_QUALITIES,
  VIDEO_RATES,
  videoQualityLabel,
  type VideoNetwork,
} from '../utils/videoQuality';
import { Icon } from './Icon';

export type VideoMenu = 'quality' | 'rate' | null;

/** Opens the settings of the desktop app. Undefined where leaving the screen is not possible. */
export const VideoSettingsContext = createContext<(() => void) | undefined>(undefined);

const clock = (seconds: number) => formatVideoDuration(seconds) ?? '00:00';
const percent = (ratio: number) => `${Math.min(1, Math.max(0, ratio)) * 100}%`;

/** Bar that follows a pressed pointer. */
function Bar({
  className,
  label,
  valueText,
  testId,
  ratio,
  buffered,
  onDrag,
  onDrop,
}: {
  className: string;
  label: string;
  valueText: string;
  testId: string;
  ratio: number;
  buffered?: number;
  onDrag: (ratio: number) => void;
  /** Gets the last position, or null when the system took the pointer away. */
  onDrop?: (ratio: number | null) => void;
}) {
  const pointerRef = useRef<number | null>(null);
  const ratioAt = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return width > 0 ? Math.min(1, Math.max(0, (event.clientX - left) / width)) : 0;
  };
  const isMine = (event: PointerEvent) => pointerRef.current === (event.pointerId ?? 0);

  return (
    <div
      className={className}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(Math.min(1, Math.max(0, ratio)) * 100)}
      aria-valuetext={valueText}
      data-testid={testId}
      onPointerDown={(event) => {
        if (event.button > 0 || pointerRef.current !== null) return;
        event.preventDefault();
        pointerRef.current = event.pointerId ?? 0;
        if (event.pointerId !== undefined) {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        onDrag(ratioAt(event));
      }}
      onPointerMove={(event) => {
        if (isMine(event)) onDrag(ratioAt(event));
      }}
      onPointerUp={(event) => {
        if (!isMine(event)) return;
        pointerRef.current = null;
        onDrop?.(ratioAt(event));
      }}
      onPointerCancel={(event) => {
        if (!isMine(event)) return;
        pointerRef.current = null;
        onDrop?.(null);
      }}
    >
      <div className="vid-rail">
        {buffered !== undefined && (
          <span className="vid-buf" style={{ width: percent(buffered) }} />
        )}
        <span className="vid-fill" style={{ width: percent(ratio) }} />
      </div>
      <span className="vid-thumb" style={{ left: percent(ratio) }} />
    </div>
  );
}

/** Seek bar. The video jumps once the bar is let go, so that a drag loads only one place. */
export function VideoTrack({
  playback,
  scrub,
  onScrub,
}: {
  playback: VideoPlayback;
  /** Position under the finger, null while the bar is not dragged. */
  scrub: number | null;
  onScrub: (seconds: number | null) => void;
}) {
  const { duration, bufferedEnd, time, seek } = playback;
  const shown = scrub ?? time;
  const ratioOf = (seconds: number) => (duration > 0 ? seconds / duration : 0);
  return (
    <Bar
      className="vid-track"
      label="재생 위치"
      valueText={`${clock(shown)} / ${clock(duration)}`}
      testId="video-track"
      ratio={ratioOf(shown)}
      buffered={ratioOf(Math.max(bufferedEnd, shown))}
      onDrag={(ratio) => onScrub(ratio * duration)}
      onDrop={(ratio) => {
        if (ratio !== null && duration > 0) seek(ratio * duration);
        onScrub(null);
      }}
    />
  );
}

export function VideoTime({ now, duration }: { now: number; duration: number }) {
  return (
    <span className="vid-time" data-testid="video-time">
      {clock(now)} / {clock(duration)}
    </span>
  );
}

export function VideoVolume({ playback, slider }: { playback: VideoPlayback; slider: boolean }) {
  const { muted, volume, toggleMute, setVolume } = playback;
  return (
    <>
      <button
        type="button"
        className="vid-btn"
        aria-label={muted ? '음소거 해제' : '음소거'}
        data-testid="video-mute-btn"
        onClick={toggleMute}
      >
        <Icon name={muted ? 'volumeX' : 'volume2'} size={18} />
      </button>
      {slider && (
        <Bar
          className="vid-vol"
          label="볼륨"
          valueText={`${Math.round(volume * 100)}%`}
          testId="video-volume"
          ratio={volume}
          onDrag={setVolume}
        />
      )}
    </>
  );
}

export function VideoPlayButton({
  playback,
  className,
  size,
  testId,
}: {
  playback: VideoPlayback;
  className: string;
  size: number;
  testId: string;
}) {
  return (
    <button
      type="button"
      className={className}
      aria-label={playback.playing ? '일시정지' : '재생'}
      data-testid={testId}
      onClick={playback.toggle}
    >
      <Icon name={playback.playing ? 'pause' : 'play'} size={size} />
    </button>
  );
}

const WaitingMark = () => <span className="vid-wait" role="status" aria-label="준비 중" />;

export function VideoQualityLabel({ playback }: { playback: VideoPlayback }) {
  return (
    <>
      <span>{videoQualityLabel(playback.qualityId)}</span>
      {playback.waiting && <WaitingMark />}
    </>
  );
}

function MenuItem({
  label,
  active,
  waiting = false,
  testId,
  onPick,
}: {
  label: string;
  active: boolean;
  waiting?: boolean;
  testId: string;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className={`vid-menu-item ${active ? 'active' : ''}`}
      aria-pressed={active}
      data-testid={testId}
      onClick={onPick}
    >
      <span>{label}</span>
      {active && (waiting ? <WaitingMark /> : <Icon name="check" size={15} strokeWidth={2.4} />)}
    </button>
  );
}

function NetworkDefault({ network, label }: { network: VideoNetwork; label: string }) {
  const current = useDefaultQuality(network);
  return (
    <div className="vid-default">
      <div className="vid-default-label">{label}</div>
      <div className="vid-default-chips" role="group" aria-label={label}>
        {VIDEO_QUALITIES.map((quality) => (
          <button
            key={quality.id}
            type="button"
            className={`vid-chip ${quality.id === current ? 'active' : ''}`}
            aria-pressed={quality.id === current}
            data-testid={`video-default-${network}-${quality.id}`}
            onClick={() => setDefaultQuality(network, quality.id)}
          >
            {quality.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function DesktopDefault() {
  const current = useDefaultQuality('desktop');
  const openSettings = use(VideoSettingsContext);
  return (
    <>
      <div className="vid-default-row" data-testid="video-default-desktop">
        <span>기본 스트리밍 화질</span>
        <strong>{videoQualityLabel(current)}</strong>
      </div>
      {openSettings && (
        <button
          type="button"
          className="vid-menu-item"
          data-testid="video-settings-btn"
          onClick={openSettings}
        >
          <span>기본 화질 설정</span>
          <Icon name="chevronRight" size={15} />
        </button>
      )}
    </>
  );
}

export function VideoMenus({
  playback,
  menu,
  onClose,
}: {
  playback: VideoPlayback;
  menu: VideoMenu;
  onClose: () => void;
}) {
  if (menu === null) return null;
  const { manifest, qualityId, waiting, rate } = playback;
  const source = manifest?.sourceQualityLabel;
  const offered = VIDEO_QUALITIES.filter(
    ({ id }) => id === 'original' || manifest?.qualities.some((quality) => quality.id === id),
  );
  return (
    <div className="vid-menus" data-testid="video-menus">
      {menu === 'quality' ? (
        <div className={`vid-menu quality ${isDesktop ? '' : 'web'}`}>
          {offered.map(({ id, label }) => (
            <MenuItem
              key={id}
              label={id === 'original' && source ? `원본 (${source})` : label}
              active={id === qualityId}
              waiting={waiting}
              testId={`video-quality-${id}`}
              onPick={() => {
                playback.pickQuality(id);
                onClose();
              }}
            />
          ))}
          <div className="vid-menu-foot">
            {isDesktop ? (
              <DesktopDefault />
            ) : (
              <>
                <NetworkDefault network="wifi" label="Wi-Fi / 유선 기본" />
                <NetworkDefault network="cellular" label="셀룰러 기본" />
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="vid-menu rate">
          {VIDEO_RATES.map(({ value, label }) => (
            <MenuItem
              key={value}
              label={label}
              active={value === rate}
              testId={`video-rate-${value}`}
              onPick={() => {
                playback.setRate(value);
                onClose();
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
