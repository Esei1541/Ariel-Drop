import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { MobileRings, PcRings } from '../src/components/Decor';
import { Icon } from '../src/components/Icon';
import { formatBytes, formatDateTime, isImageMimeType, isVideoMimeType } from '../src/utils/format';
import { shareCountLabel, shareHeading, shareLeftText } from '../src/utils/shares';
import { MOBILE_MEDIA_QUERY } from '../src/utils/viewport';

const TOAST_MS = 2600;

interface OpenShare {
  state: 'open';
  title: string | null;
  bundleCreatedAt: number;
  files: { name: string; size: number; mimeType: string }[];
  totalSize: number;
  expiresAt: number;
  /** Downloads that are left, null without a limit. */
  remaining: number | null;
  /** The clock of the server. */
  now: number;
}
type Share = OpenShare | { state: 'closed' } | { state: 'locked' };

const mobileViewport = window.matchMedia(MOBILE_MEDIA_QUERY);
const subscribeToViewport = (onChange: () => void) => {
  mobileViewport.addEventListener('change', onChange);
  return () => mobileViewport.removeEventListener('change', onChange);
};

/** The server names the address of the link in a `<base>`, so every path here is relative to it. */
async function request<T>(path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const response = await fetch(
    path,
    body === undefined
      ? { cache: 'no-store' }
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'X-Ariel-Share': '1' },
          body: JSON.stringify(body),
        },
  );
  return { status: response.status, data: (await response.json()) as T };
}

/** Leaves the download to the browser, which stays on the page. */
function startDownload(path: string) {
  const link = document.createElement('a');
  link.href = path;
  document.body.append(link);
  link.click();
  link.remove();
}

function fileIcon({ name, mimeType }: OpenShare['files'][number]) {
  if (isImageMimeType(mimeType)) return 'fileImage';
  return isVideoMimeType(mimeType, name) ? 'film' : 'fileText';
}

function ClosedCard() {
  return (
    <div className="public-card center" data-testid="public-closed">
      <div className="public-state-icon closed">
        <Icon name="link" size={26} />
      </div>
      <div className="public-title">받을 수 없는 링크예요</div>
      <div className="public-text">기간이 지났거나 공유가 끝났어요.</div>
    </div>
  );
}

function LockedCard({ onChange }: { onChange: (share: Share) => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const refuse = (message: string) => {
    setError(message);
    setPassword('');
    inputRef.current?.focus();
  };

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password === '') {
      refuse('비밀번호가 맞지 않아요');
      return;
    }
    setBusy(true);
    const answer = await request<Share>('unlock', { password }).catch(() => null);
    setBusy(false);
    if (answer?.status === 200) onChange(answer.data);
    else if (answer?.status === 410) onChange({ state: 'closed' });
    else if (answer?.status === 401) refuse('비밀번호가 맞지 않아요');
    else refuse('잠시 뒤에 다시 입력해 주세요');
  };

  return (
    <div className="public-card center" data-testid="public-locked">
      <div className="public-state-icon">
        <Icon name="lock" size={26} />
      </div>
      <div className="public-title">비밀번호를 입력해 주세요</div>
      <form className="public-pass" onSubmit={(event) => void unlock(event)}>
        <input
          ref={inputRef}
          className={`ariel-input ${error !== null ? 'over' : ''}`}
          type="password"
          autoComplete="off"
          aria-label="비밀번호"
          aria-invalid={error !== null}
          data-testid="public-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        {error !== null && (
          <div className="public-pass-error" role="alert">
            {error}
          </div>
        )}
        <button
          type="submit"
          className="ariel-btn royal public-download"
          data-testid="public-unlock"
          disabled={busy}
        >
          확인
        </button>
      </form>
    </div>
  );
}

function OpenCard({
  share,
  onChange,
  onToast,
}: {
  share: OpenShare;
  onChange: (share: Share) => void;
  onToast: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const used = share.remaining === 0;

  const download = async () => {
    setBusy(true);
    const answer = await request<{ path: string; remaining: number | null }>('download', {}).catch(
      () => null,
    );
    setBusy(false);
    if (answer?.status === 200) {
      startDownload(answer.data.path);
      onChange({ ...share, remaining: answer.data.remaining });
      onToast('다운로드를 시작했어요');
    } else if (answer?.status === 410) onChange({ state: 'closed' });
    else if (answer?.status === 401) onChange({ state: 'locked' });
    else onToast('다운로드를 시작하지 못했어요');
  };

  return (
    <div className="public-card" data-testid="public-open">
      <div className="public-title">{shareHeading(share)}</div>
      <div className="public-facts">
        <div>
          <div className="k">파일</div>
          <div className="v">
            {share.files.length}개, {formatBytes(share.totalSize)}
          </div>
        </div>
        <div>
          <div className="k">남은 다운로드</div>
          <div className={`v ${used ? 'over' : ''}`} data-testid="public-remaining">
            {shareCountLabel(share.remaining)}
          </div>
        </div>
        <div className="wide">
          <div className="k">만료</div>
          <div className="v">
            <span>{formatDateTime(share.expiresAt)}</span>
            <span className="public-left">{shareLeftText(share.expiresAt, share.now)}</span>
          </div>
        </div>
      </div>
      <div className="public-files">
        {share.files.map((file, index) => (
          <div className="public-file" key={index}>
            <span className="public-file-icon">
              <Icon name={fileIcon(file)} size={18} />
            </span>
            <span className="name">{file.name}</span>
            <span className="size">{formatBytes(file.size)}</span>
          </div>
        ))}
      </div>
      <button
        type="button"
        className="ariel-btn royal public-download"
        data-testid="public-download"
        disabled={used || busy}
        onClick={() => void download()}
      >
        <Icon name="download" size={18} />
        <span>다운로드</span>
      </button>
    </div>
  );
}

/** What people outside see of a link: its bundle, a question for the password, or that it is over. */
export function SharePage() {
  const isMobile = useSyncExternalStore(subscribeToViewport, () => mobileViewport.matches);
  const [share, setShare] = useState<Share | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);

  const showToast = useCallback((text: string) => {
    window.clearTimeout(toastTimerRef.current);
    setToast(text);
    toastTimerRef.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  useEffect(() => {
    let left = false;
    request<Share>('info').then(
      ({ status, data }) => {
        if (left) return;
        if (status === 200) setShare(data);
        else setToast('링크를 불러오지 못했어요');
      },
      () => {
        if (!left) setToast('링크를 불러오지 못했어요');
      },
    );
    return () => {
      left = true;
    };
  }, []);

  return (
    <div className={`${isMobile ? 'screen-mobile' : 'screen-pc'} public-page`}>
      {isMobile ? <MobileRings /> : <PcRings />}
      <div className="public-head">
        <div className="ariel-logo">
          ARIEL<span className="drop">DROP</span>
        </div>
      </div>
      <div className="public-body">
        {share?.state === 'closed' && <ClosedCard />}
        {share?.state === 'locked' && <LockedCard onChange={setShare} />}
        {share?.state === 'open' && (
          <OpenCard share={share} onChange={setShare} onToast={showToast} />
        )}
      </div>
      {toast !== null && (
        <div className="inline-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
