import { useEffect, useRef, useState } from 'react';
import type { ShareDto } from '../types/api';
import { copyText } from '../utils/clipboard';
import { formatDateTime } from '../utils/format';
import { isUsedUp, shareCountLabel } from '../utils/shares';
import { Icon } from './Icon';

const COPIED_MS = 1600;

/** Copies a text and says so for a moment: a round icon button, or a golden one with a label. */
export function CopyButton({
  text,
  label,
  withLabel = false,
  testId,
}: {
  /** Null leaves nothing to copy. */
  text: string | null;
  label: string;
  withLabel?: boolean;
  testId: string;
}) {
  const [copied, setCopied] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    if (text === null) return;
    const done = await copyText(Promise.resolve(text)).then(
      () => true,
      () => false,
    );
    if (mountedRef.current) setCopied(done);
  };

  return (
    <button
      type="button"
      className={withLabel ? 'ariel-btn royal' : 'icon-btn-frameless'}
      aria-label={withLabel ? undefined : label}
      title={withLabel ? undefined : label}
      disabled={text === null}
      data-testid={testId}
      onClick={() => void copy()}
    >
      <Icon name={copied ? 'check' : 'copy'} size={16} />
      {withLabel && <span>{copied ? '복사됨' : label}</span>}
    </button>
  );
}

export function ShareFacts({ share }: { share: ShareDto }) {
  const { maxDownloads, usedDownloads } = share;
  return (
    <div className="share-facts">
      <div>
        <div className="k">만료</div>
        <div className="v">{formatDateTime(share.expiresAt)}</div>
      </div>
      <div>
        <div className="k">남은 횟수</div>
        <div className={`v ${isUsedUp(share) ? 'over' : ''}`}>
          {maxDownloads === null
            ? shareCountLabel(null)
            : `${Math.max(0, maxDownloads - usedDownloads)} / ${shareCountLabel(maxDownloads)}`}
        </div>
      </div>
      <div>
        <div className="k">비밀번호</div>
        <div className="v">{share.hasPassword ? '있음' : '없음'}</div>
      </div>
    </div>
  );
}
