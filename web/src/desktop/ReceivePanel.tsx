import { useRef, useState } from 'react';
import { FileCard } from '../components/FileCard';
import { FileRail } from '../components/FileRail';
import { deviceIconName, Icon } from '../components/Icon';
import { LightboxModal } from '../components/LightboxModal';
import type { PanelCommonProps } from '../components/panelTypes';
import type { DirectTransferDto } from '../types/api';
import { formatBytes, getStoragePercent, isPreviewableMedia } from '../utils/format';
import { desktop, desktopErrorMessage, type DesktopState } from './bridge';
import { DeskFrame, RoseNotice } from './DeskFrame';

interface ReceivePanelProps extends Pick<PanelCommonProps, 'onBackHome' | 'onAnnounceStatus'> {
  state: DesktopState;
  transferId: string;
  /** Called once this transfer needs no answer any more. */
  onAnswered: () => void;
}

export function ReceivePanel({
  state,
  transferId,
  onBackHome,
  onAnnounceStatus,
  onAnswered,
}: ReceivePanelProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);

  // A transfer leaves the list a moment before its answer is done. Keep showing it until then.
  const shownRef = useRef<DirectTransferDto | null>(null);
  const waiting = state.pending.find((item) => item.id === transferId);
  if (waiting) shownRef.current = waiting;
  const transfer = waiting ?? (busy ? shownRef.current : null);

  const answer = async (action: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      const message = await action();
      // Leaving the screen greets the user, so the result is told after that.
      onAnswered();
      onAnnounceStatus?.(message, 'smile');
    } catch (err) {
      setError(desktopErrorMessage(err));
      setBusy(false);
    }
  };
  const accept = () =>
    answer(async () => {
      const count = await desktop.acceptTransfer(transferId);
      return `${count}개 파일 다 받아 뒀어요. 저장 폴더를 확인해 봐요.`;
    });
  const reject = () =>
    answer(async () => {
      await desktop.rejectTransfer(transferId);
      return '거절하고 서버 임시 파일도 바로 지워 뒀어요.';
    });

  const files = [...(transfer?.files ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
  const media = files.filter((file) => isPreviewableMedia(file.mimeType, file.originalName));
  const previewIndex = media.findIndex((file) => file.id === previewId);
  const progress = state.receiving?.transferId === transferId ? state.receiving : null;

  return (
    <DeskFrame testId="desk-receive-panel" title="직접 전송 수신" onBackHome={onBackHome}>
      <div className="section-kicker incoming">INCOMING TRANSFER</div>
      {!transfer ? (
        <div className="direct-sending desk-center-state" role="status">
          {state.pendingKnown ? (
            <div className="desk-error-icon">
              <Icon name="circleAlert" size={32} />
            </div>
          ) : (
            <div className="direct-spinner" />
          )}
          <div className="direct-sending-text">
            {state.pendingKnown
              ? '전송 정보를 찾을 수 없어요.'
              : '전송 정보를 불러오는 중이에요...'}
          </div>
        </div>
      ) : (
        <>
          <div className="desk-row start">
            <div className="device-icon-tile">
              <Icon name={deviceIconName({ name: transfer.senderName, model: null })} size={22} />
            </div>
            <div className="desk-grow">
              <div className="desk-name">{transfer.senderName}</div>
              <div className="desk-sub">
                {transfer.fileCount}개 파일, 총 {formatBytes(transfer.totalSize)}
              </div>
            </div>
          </div>
          <FileRail testId="receive-file-rail" itemCount={files.length}>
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
                  isPreviewableMedia(file.mimeType, file.originalName)
                    ? () => setPreviewId(file.id)
                    : undefined
                }
              />
            ))}
          </FileRail>
          <div className="desk-note desk-row start flush">
            <span className="desk-note-icon">
              <Icon name="folder" size={16} />
            </span>
            <span className="desk-grow desk-ellipsis">
              저장 위치: <strong>{state.saveFolder}</strong>
            </span>
          </div>
          {progress && (
            <div className="progress-block">
              <div className="progress-row">
                <span>수신 중 {Math.round(getStoragePercent(progress.moved, progress.total))}%</span>
                <span className="sub">
                  {formatBytes(progress.moved)} / {formatBytes(progress.total)}
                </span>
              </div>
              <div className="gauge-track">
                <div
                  className="gauge-fill"
                  style={{ width: `${getStoragePercent(progress.moved, progress.total)}%` }}
                />
              </div>
            </div>
          )}
          {error !== null && <RoseNotice>{error}</RoseNotice>}
          <div className="desk-btns bottom">
            <button
              type="button"
              className="ariel-btn danger grow"
              disabled={busy}
              onClick={() => void reject()}
            >
              거절
            </button>
            <button
              type="button"
              className="ariel-btn royal accept"
              disabled={busy}
              onClick={() => void accept()}
            >
              <Icon name="download" size={16} />
              <span>수신하기</span>
            </button>
          </div>
        </>
      )}
      {previewIndex >= 0 && (
        <LightboxModal
          files={media.map((file) => ({ ...file, bundleId: file.transferId }))}
          initialIndex={previewIndex}
          onClose={() => setPreviewId(null)}
          readOnly
        />
      )}
    </DeskFrame>
  );
}
