import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiClientError, deleteShare, fetchShares } from '../api/client';
import type { DialogueEntry } from '../assets/ariel';
import type { ShareDto } from '../types/api';
import { formatBytes } from '../utils/format';
import { isUsedUp, shareHeading, shareLeftText } from '../utils/shares';
import { AlertDialog } from './AlertDialog';
import { Icon } from './Icon';
import { ListCenter } from './ListCenter';
import { PanelFrame } from './PanelFrame';
import type { PanelCommonProps } from './panelTypes';
import { EditShareDialog } from './ShareDialog';
import { CopyButton, ShareFacts } from './ShareParts';

const messageOf = (err: unknown, fallback: string) =>
  err instanceof ApiClientError ? err.message : fallback;

/** The links that are open to the outside. Without `canLoad` there are none. */
export function useShares(canLoad: boolean, online: boolean) {
  const [items, setItems] = useState<ShareDto[]>([]);
  /** How far the clock of the server is ahead. */
  const [clockOffset, setClockOffset] = useState(0);
  const [loading, setLoading] = useState(canLoad);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Counts the loads and changes, so that a slow answer cannot bring an old list back. */
  const generationRef = useRef(0);

  const load = useCallback(async () => {
    generationRef.current += 1;
    const generation = generationRef.current;
    setRefreshing(true);
    setError(null);
    try {
      const answer = await fetchShares();
      if (generation !== generationRef.current) return;
      setItems(answer.items);
      setClockOffset(answer.now - Date.now());
    } catch (err) {
      if (generation !== generationRef.current) return;
      setError(messageOf(err, '공유 목록을 불러오지 못했습니다.'));
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  const triedRef = useRef(false);
  useEffect(() => {
    if (!canLoad) {
      generationRef.current += 1;
      triedRef.current = false;
      setItems([]);
      setLoading(false);
      setRefreshing(false);
      setError(null);
      return;
    }
    // Losing the connection keeps the list, and getting it back brings the list up to date.
    if (!online && triedRef.current) return;
    if (!triedRef.current) setLoading(true);
    triedRef.current = true;
    void load();
  }, [canLoad, load, online]);

  useEffect(
    () => () => {
      generationRef.current += 1;
    },
    [],
  );

  const change = (update: (items: ShareDto[]) => ShareDto[]) => {
    generationRef.current += 1;
    setLoading(false);
    setRefreshing(false);
    setItems(update);
  };

  return { items, clockOffset, loading, refreshing, error, setError, load, change };
}

export type SharesState = ReturnType<typeof useShares>;

export function sharesDialogue({ items, loading, error }: SharesState): DialogueEntry {
  if (loading) return { expr: 'default', text: '잠깐만요, 목록을 확인하고 있어요.' };
  if (items.length > 0) {
    return { expr: 'default', text: '지금 밖으로 열어 둔 링크예요. 다 썼으면 닫아요.' };
  }
  if (error !== null) {
    return { expr: 'surprised', text: '목록을 불러오지 못했어요. 잠시 후 다시 시도해 봐요.' };
  }
  return { expr: 'default', text: '밖으로 열어 둔 링크가 없어요.' };
}

function ShareCard({
  share,
  now,
  onEdit,
  onRevoke,
}: {
  share: ShareDto;
  now: number;
  onEdit: () => void;
  onRevoke: () => void;
}) {
  const usedUp = isUsedUp(share);
  return (
    <article
      className={`inner-card share-card ${usedUp ? 'used-up' : ''}`}
      data-testid={`share-card-${share.id}`}
    >
      <div className="inbox-top">
        <div className="device-icon-tile">
          <Icon name="link" size={20} />
        </div>
        <div className="inbox-info">
          <div className="inbox-name-row">
            <div className="inbox-name">{shareHeading(share)}</div>
            <span className={`inbox-state ${usedUp ? 'expired' : 'received'}`}>
              <span className={`status-dot ${usedUp ? 'grey' : ''}`} />
              <span>{usedUp ? '횟수 소진' : '공개 중'}</span>
            </span>
          </div>
          <div className="inbox-meta">
            <span>
              {share.fileCount}개 파일, {formatBytes(share.totalSize)}
            </span>
            <span className="inbox-left-time">{shareLeftText(share.expiresAt, now)}</span>
          </div>
        </div>
      </div>
      <ShareFacts share={share} />
      <div className="share-link-row">
        <span className="url">{share.url?.replace('https://', '') ?? '외부 공유 주소 없음'}</span>
        <CopyButton text={share.url} label="링크 복사" testId={`share-copy-${share.id}`} />
      </div>
      <div className="inbox-actions">
        <button
          type="button"
          className="ariel-btn danger"
          data-testid={`share-revoke-${share.id}`}
          onClick={onRevoke}
        >
          회수
        </button>
        <button
          type="button"
          className="ariel-btn pearl"
          data-testid={`share-edit-${share.id}`}
          onClick={onEdit}
        >
          수정
        </button>
      </div>
    </article>
  );
}

/** The links to bundles: the body of their list, and the dialogs to show over it. */
export function useShareList({
  shares,
  onAnnounceStatus,
}: Pick<PanelCommonProps, 'onAnnounceStatus'> & { shares: SharesState }) {
  const { items, clockOffset, loading, error, setError, load, change } = shares;
  const [editing, setEditing] = useState<ShareDto | null>(null);
  const [revoking, setRevoking] = useState<ShareDto | null>(null);
  const [busy, setBusy] = useState(false);

  const revoke = async (share: ShareDto) => {
    setBusy(true);
    setError(null);
    try {
      await deleteShare(share.id);
      change((prev) => prev.filter(({ id }) => id !== share.id));
      onAnnounceStatus?.('링크를 닫았어요. 이제 아무도 못 열어요.', 'smile');
    } catch (err) {
      // Someone else closed it, or its bundle is gone.
      if (err instanceof ApiClientError && err.code === 'SHARE_NOT_FOUND') await load();
      setError(messageOf(err, '링크를 회수하지 못했습니다.'));
    }
    setBusy(false);
    setRevoking(null);
  };

  return {
    body: (
      <>
        {error !== null && (
          <div role="alert" className="notice-banner rose">
            {error}
          </div>
        )}
        {loading ? (
          <ListCenter title="공유 목록을 불러오는 중이에요..." loading testId="shares-loading" />
        ) : items.length === 0 ? (
          error === null && <ListCenter title="공유 중인 링크가 없어요" testId="shares-empty" />
        ) : (
          items.map((share) => (
            <ShareCard
              key={share.id}
              share={share}
              now={Date.now() + clockOffset}
              onEdit={() => setEditing(share)}
              onRevoke={() => setRevoking(share)}
            />
          ))
        )}
      </>
    ),
    dialogs: (
      <>
        {editing && (
          <EditShareDialog
            share={editing}
            clockOffset={clockOffset}
            onClose={() => setEditing(null)}
            onSaved={(saved) => {
              change((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
              setEditing(null);
              onAnnounceStatus?.('바꿔 뒀어요. 링크는 그대로 쓰면 돼요.', 'smile');
            }}
          />
        )}
        {revoking && (
          <AlertDialog
            title={`'${shareHeading(revoking)}' 링크를 회수할까요?`}
            text="이 링크로는 더 이상 받을 수 없게 됩니다."
            confirmLabel="회수"
            busy={busy}
            onConfirm={() => void revoke(revoking)}
            onCancel={() => setRevoking(null)}
          />
        )}
      </>
    ),
  };
}

/** Transfer list with the links to bundles. `tabs` go above them. */
export function ShareListPanel({
  shares,
  canLoad,
  tabs,
  onBackHome,
  onAnnounceStatus,
}: Pick<PanelCommonProps, 'onBackHome' | 'onAnnounceStatus'> & {
  shares: SharesState;
  canLoad: boolean;
  tabs?: ReactNode;
}) {
  const { body, dialogs } = useShareList({ shares, onAnnounceStatus });
  return (
    <>
      <PanelFrame
        testId="transfer-panel"
        title="전송 목록"
        onBackHome={onBackHome}
        onRefresh={canLoad ? () => void shares.load() : undefined}
        refreshing={shares.refreshing}
        beforeScroll={tabs}
        bodyClass="inbox-list"
      >
        {body}
      </PanelFrame>
      {dialogs}
    </>
  );
}
