import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { fetchDirectTransferInbox } from '../api/client';
import type { DialogueEntry } from '../assets/ariel';
import { FileCard } from '../components/FileCard';
import { FileRail } from '../components/FileRail';
import { deviceIconName, Icon } from '../components/Icon';
import { LightboxModal } from '../components/LightboxModal';
import { isPreviewableFile } from '../document/documentTypes';
import { ListCenter } from '../components/ListCenter';
import { PanelFrame } from '../components/PanelFrame';
import type { PanelCommonProps } from '../components/panelTypes';
import type {
  DirectTransferDto,
  DirectTransferInboxResponse,
  DirectTransferStatus,
} from '../types/api';
import {
  formatBytes,
  formatDateTime,
  getStoragePercent,
} from '../utils/format';
import { desktop, desktopErrorMessage, type DesktopError, type DesktopState } from './bridge';
import { RoseNotice } from './DeskFrame';

interface InboxPanelProps extends Pick<PanelCommonProps, 'onBackHome' | 'onAnnounceStatus'> {
  state: DesktopState;
  /** Row with the tabs of the transfer list. */
  tabs?: ReactNode;
  /** Last answer, with which the inbox opens again at once. */
  answerRef?: RefObject<DirectTransferInboxResponse | null>;
  onDialogueChange?: (line: DialogueEntry) => void;
  onLoadingChange?: (loading: boolean) => void;
}

interface InboxOptions extends Omit<InboxPanelProps, 'tabs' | 'onBackHome'> {
  /** The inbox is on the screen, not behind another tab. */
  active?: boolean;
}

const STATUS_META: Record<
  DirectTransferStatus,
  { label: string; cls: string; dot: string }
> = {
  PENDING: { label: '대기 중', cls: 'pending', dot: 'gold' },
  RECEIVED: { label: '수신 완료', cls: 'received', dot: '' },
  REJECTED: { label: '거절됨', cls: 'rejected', dot: 'rose' },
  EXPIRED: { label: '만료됨', cls: 'expired', dot: 'grey' },
};

function formatRemainingTime(expiresAt: number, nowMs: number): string {
  const diffMs = expiresAt - nowMs;
  if (diffMs <= 60_000) return '곧 만료';
  if (diffMs < 3_600_000) return `${Math.ceil(diffMs / 60_000)}분 남음`;
  return `${Math.floor(diffMs / 3_600_000)}시간 남음`;
}

function inboxDialogueFor(
  loading: boolean,
  hasError: boolean,
  pendingCount: number,
  historyCount: number,
): DialogueEntry {
  if (loading) {
    return { expr: 'default', text: '잠깐만요, 목록을 확인하고 있어요.' };
  }
  if (hasError && pendingCount === 0 && historyCount === 0) {
    return { expr: 'surprised', text: '목록을 불러오지 못했어요. 잠시 후 다시 시도해 봐요.' };
  }
  if (pendingCount > 0) {
    return { expr: 'surprised', text: '아직 안 받은 파일이 있어요. 여기서 바로 받을 수 있어요.' };
  }
  if (historyCount > 0) {
    return { expr: 'default', text: '대기 중인 건 없고, 최근 기록만 남아 있어요.' };
  }
  return { expr: 'default', text: '아직 도착한 직접 전송이 없어요.' };
}

function isTerminalTransferError(err: unknown): boolean {
  const e = err as DesktopError | null;
  return (
    e?.status === 404 ||
    e?.status === 409 ||
    e?.status === 410 ||
    e?.code === 'DIRECT_TRANSFER_NOT_FOUND' ||
    e?.code === 'DIRECT_TRANSFER_UNAVAILABLE'
  );
}

/** The transfers sent to this computer: the body of their list, and the preview to show over it. */
export function useInbox({
  state,
  answerRef,
  onAnnounceStatus,
  onDialogueChange,
  onLoadingChange,
  active = true,
}: InboxOptions) {
  const canLoad = state.status === 'APPROVED';
  const [pending, setPending] = useState<DirectTransferDto[]>(
    () => (canLoad && answerRef?.current?.pending) || [],
  );
  const [history, setHistory] = useState<DirectTransferDto[]>(
    () => (canLoad && answerRef?.current?.history) || [],
  );
  const [loading, setLoading] = useState<boolean>(canLoad && !answerRef?.current);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<{ id: string; kind: 'accept' | 'reject' } | null>(
    null,
  );
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [previewTarget, setPreviewTarget] = useState<{
    transferId: string;
    fileId: string;
  } | null>(null);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const loadedOnceRef = useRef(Boolean(answerRef?.current));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadInbox = useCallback(
    async (mode: 'initial' | 'refresh' | 'silent') => {
      if (!canLoad) {
        setPending([]);
        setHistory([]);
        setLoading(false);
        setRefreshing(false);
        setLoadError(null);
        return null;
      }
      const seq = ++requestSeqRef.current;
      if (mode === 'initial' && !loadedOnceRef.current) setLoading(true);
      if (mode === 'refresh') setRefreshing(true);
      setLoadError(null);
      try {
        const res = await fetchDirectTransferInbox();
        if (!mountedRef.current || seq !== requestSeqRef.current) return null;
        loadedOnceRef.current = true;
        if (answerRef) answerRef.current = res;
        setPending(res.pending);
        setHistory(res.history);
        return res;
      } catch (err) {
        if (!mountedRef.current || seq !== requestSeqRef.current) return null;
        setLoadError(desktopErrorMessage(err));
        return null;
      } finally {
        if (mountedRef.current && seq === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [answerRef, canLoad],
  );

  const pendingSignature = state.pending.map((item) => item.id).join(',');
  const prevSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    const isFirst = prevSignatureRef.current === null;
    prevSignatureRef.current = pendingSignature;
    void loadInbox(isFirst ? 'initial' : 'silent');
  }, [loadInbox, pendingSignature]);

  // Opening its tab brings the list up to date.
  const wasActiveRef = useRef(active);
  useEffect(() => {
    const opened = active && !wasActiveRef.current;
    wasActiveRef.current = active;
    if (opened) void loadInbox('initial');
  }, [active, loadInbox]);

  useEffect(() => {
    if (!active) return;
    onDialogueChange?.(
      inboxDialogueFor(loading, loadError !== null, pending.length, history.length),
    );
  }, [active, history.length, loadError, loading, onDialogueChange, pending.length]);

  useEffect(() => onLoadingChange?.(loading), [loading, onLoadingChange]);

  const toggleHistory = (id: string) => {
    setOpenIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleAction = async (
    id: string,
    kind: 'accept' | 'reject',
    action: () => Promise<string>,
  ) => {
    setBusyAction({ id, kind });
    setCardErrors((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      const message = await action();
      await loadInbox('silent');
      onAnnounceStatus?.(message, 'smile');
    } catch (err) {
      if (isTerminalTransferError(err)) {
        const refreshed = await loadInbox('silent');
        if (refreshed === null || refreshed.pending.some((item) => item.id === id)) {
          setCardErrors((prev) => ({ ...prev, [id]: desktopErrorMessage(err) }));
        }
      } else {
        setCardErrors((prev) => ({ ...prev, [id]: desktopErrorMessage(err) }));
      }
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const acceptItem = (id: string) =>
    handleAction(id, 'accept', async () => {
      const count = await desktop.acceptTransfer(id);
      return `${count}개 파일 다 받아 뒀어요. 저장 폴더를 확인해 봐요.`;
    });

  const rejectItem = (id: string) =>
    handleAction(id, 'reject', async () => {
      await desktop.rejectTransfer(id);
      return '거절하고 서버 임시 파일도 바로 지워 뒀어요.';
    });

  const previewTransfer = previewTarget
    ? pending.find((item) => item.id === previewTarget.transferId) ?? null
    : null;
  const previewFiles = previewTransfer
    ? [...previewTransfer.files]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .filter((file) => isPreviewableFile(file))
    : [];
  const previewIndex = previewTarget
    ? previewFiles.findIndex((file) => file.id === previewTarget.fileId)
    : -1;

  const nowMs = Date.now();
  const isEmpty = !loading && loadError === null && pending.length === 0 && history.length === 0;
  const isBusyAny = busyAction !== null || state.receiving !== null;

  return {
    loading,
    refreshing,
    onRefresh: canLoad ? () => void loadInbox('refresh') : undefined,
    body: (
      <>
        {loadError !== null && <RoseNotice>{loadError}</RoseNotice>}

              {loading ? (
                <ListCenter
                  title="받은 전송을 불러오는 중이에요..."
                  loading
                  testId="desk-inbox-loading"
                />
              ) : isEmpty ? (
                <ListCenter title="받은 전송이 없어요" testId="desk-inbox-empty" />
              ) : (
                <>
                  {pending.length > 0 && (
                    <>
                      <div className="inbox-section-head">
                        <span className="section-kicker">PENDING</span>
                        <span className="inbox-section-label">대기 중</span>
                        <span className="inbox-save-chip" data-testid="inbox-save-chip">
                          <Icon name="folder" size={13} />
                          <span>저장 위치: {state.saveFolder}</span>
                        </span>
                      </div>

                      {pending.map((item) => {
                        const files = [...item.files].sort((a, b) => a.sortOrder - b.sortOrder);
                        const statusMeta = STATUS_META[item.status];
                        const isAccepting =
                          (busyAction?.id === item.id && busyAction.kind === 'accept') ||
                          state.receiving?.transferId === item.id;
                        const isRejecting =
                          busyAction?.id === item.id && busyAction.kind === 'reject';
                        const progress =
                          state.receiving?.transferId === item.id ? state.receiving : null;
                        const cardError = cardErrors[item.id] ?? null;

                        return (
                          <article
                            key={item.id}
                            className="inner-card inbox-pending-card"
                            data-testid={`inbox-pending-card-${item.id}`}
                          >
                            <div className="inbox-top">
                              <div className="device-icon-tile">
                                <Icon
                                  name={deviceIconName({ name: item.senderName, model: null })}
                                  size={20}
                                />
                              </div>
                              <div className="inbox-info">
                                <div className="inbox-name-row">
                                  <div className="inbox-name">{item.senderName}</div>
                                  <span className={`inbox-state ${statusMeta.cls}`}>
                                    <span className={`status-dot ${statusMeta.dot}`} />
                                    <span>{statusMeta.label}</span>
                                  </span>
                                </div>
                                <div className="inbox-meta">
                                  <span>{formatDateTime(item.createdAt)}</span>
                                  <span className="inbox-left-time">
                                    {formatRemainingTime(item.expiresAt, nowMs)}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="inbox-files-line">
                              {item.fileCount}개 파일, {formatBytes(item.totalSize)}
                            </div>

                            <FileRail testId={`inbox-file-rail-${item.id}`} itemCount={files.length}>
                              {files.map((file) => (
                                <FileCard
                                  key={file.id}
                                  id={file.id}
                                  name={file.originalName}
                                  size={file.size}
                                  mimeType={file.mimeType}
                                  thumbnailUrl={file.thumbnailUrl}
                                  durationSec={file.durationSec}
                                  onPreview={
                                    isPreviewableFile(file)
                                      ? () =>
                                          setPreviewTarget({ transferId: item.id, fileId: file.id })
                                      : undefined
                                  }
                                />
                              ))}
                            </FileRail>

                            {progress && (
                              <div className="progress-block inbox-progress-wrap">
                                <div className="progress-row">
                                  <span>
                                    수신 중{' '}
                                    {Math.round(getStoragePercent(progress.moved, progress.total))}%
                                  </span>
                                  <span className="sub">
                                    {formatBytes(progress.moved)} / {formatBytes(progress.total)}
                                  </span>
                                </div>
                                <div className="gauge-track">
                                  <div
                                    className="gauge-fill"
                                    style={{
                                      width: `${getStoragePercent(progress.moved, progress.total)}%`,
                                    }}
                                  />
                                </div>
                              </div>
                            )}

                            {cardError !== null && (
                              <div className="inbox-error-wrap">
                                <RoseNotice>{cardError}</RoseNotice>
                              </div>
                            )}

                            <div className="inbox-actions">
                              <button
                                type="button"
                                className="ariel-btn danger"
                                data-testid={`inbox-reject-btn-${item.id}`}
                                disabled={isBusyAny}
                                onClick={() => void rejectItem(item.id)}
                              >
                                {isRejecting ? '거절 중...' : '거절'}
                              </button>
                              <button
                                type="button"
                                className="ariel-btn royal"
                                data-testid={`inbox-accept-btn-${item.id}`}
                                disabled={isBusyAny}
                                onClick={() => void acceptItem(item.id)}
                              >
                                <Icon name="download" size={15} />
                                <span>{isAccepting ? '수신 중...' : '수신하기'}</span>
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </>
                  )}

                  {history.length > 0 && (
                    <>
                      <div className="inbox-section-head">
                        <span className="section-kicker">HISTORY</span>
                        <span className="inbox-section-label">최근 이력</span>
                      </div>

                      {history.map((item) => {
                        const files = [...item.files].sort((a, b) => a.sortOrder - b.sortOrder);
                        const firstFile = files[0];
                        const restCount = Math.max(0, files.length - 1);
                        const statusMeta = STATUS_META[item.status];
                        const isOpen = openIds.includes(item.id);
                        const isMuted = item.status !== 'RECEIVED';
                        const shownTime = item.completedAt ?? item.createdAt;

                        return (
                          <article
                            key={item.id}
                            className={`inner-card inbox-history-card${isMuted ? ' muted' : ''}${isOpen ? ' open' : ''}`}
                            data-testid={`inbox-history-card-${item.id}`}
                            onClick={() => toggleHistory(item.id)}
                          >
                            <div className="inbox-top">
                              <div className="device-icon-tile">
                                <Icon
                                  name={deviceIconName({ name: item.senderName, model: null })}
                                  size={18}
                                />
                              </div>
                              <div className="inbox-info">
                                <div className="inbox-name-row">
                                  <div className="inbox-name">{item.senderName}</div>
                                  <span className={`inbox-state ${statusMeta.cls}`}>
                                    <span className={`status-dot ${statusMeta.dot}`} />
                                    <span>{statusMeta.label}</span>
                                  </span>
                                </div>
                                <div className="inbox-meta">
                                  <span>{formatDateTime(shownTime)}</span>
                                  <span>
                                    {item.fileCount}개 파일, {formatBytes(item.totalSize)}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="inbox-summary">
                              <div className="inbox-summary-text">
                                <span className="name">{firstFile?.originalName ?? ''}</span>
                                {restCount > 0 && <span>외 {restCount}개</span>}
                              </div>
                              <button
                                type="button"
                                className="icon-btn-frameless inbox-fold-btn"
                                aria-label="파일 목록"
                                aria-expanded={isOpen}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggleHistory(item.id);
                                }}
                              >
                                <Icon name="chevronDown" size={17} />
                              </button>
                            </div>

                            <div className="inbox-fold">
                              <div className="inbox-fold-inner">
                                {files.map((file) => (
                                  <div key={file.id} className="inbox-file-row">
                                    <span className="name">{file.originalName}</span>
                                    <span className="size">{formatBytes(file.size)}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </>
                  )}
                </>
        )}
      </>
    ),
    preview: previewIndex >= 0 && (
      <LightboxModal
        files={previewFiles.map((file) => ({ ...file, bundleId: file.transferId }))}
        initialIndex={previewIndex}
        onClose={() => setPreviewTarget(null)}
        readOnly
      />
    ),
  };
}

export function InboxPanel({ tabs, onBackHome, ...options }: InboxPanelProps) {
  const { refreshing, onRefresh, body, preview } = useInbox(options);
  return (
    <>
      <PanelFrame
        testId="desk-inbox-panel"
        title="전송 목록"
        onBackHome={onBackHome}
        onRefresh={onRefresh}
        refreshing={refreshing}
        beforeScroll={tabs}
        bodyClass="inbox-list"
        bodyTestId="desk-inbox-list"
      >
        {body}
      </PanelFrame>
      {preview}
    </>
  );
}
