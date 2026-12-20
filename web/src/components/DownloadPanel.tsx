import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, deleteBundle } from '../api/client';
import type { ArielExpression } from '../assets/ariel';
import type { WebDialogueAction } from '../character/dialogueEngine';
import { desktop, desktopErrorMessage, isDesktop } from '../desktop/bridge';
import type { BundleDto, FileDto, StorageStats } from '../types/api';
import { formatBytes, formatDateTime, isImageMimeType } from '../utils/format';
import { FileCard } from './FileCard';
import { FileRail } from './FileRail';
import { Icon } from './Icon';
import { LightboxModal } from './LightboxModal';
import { PanelFrame } from './PanelFrame';
import type { DownloadPanelProps } from './panelTypes';

const SAVE_ALL_INTERVAL_MS = 200;

function triggerFileDownload(file: FileDto) {
  const anchor = document.createElement('a');
  anchor.href = file.downloadUrl;
  anchor.download = file.originalName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

interface BundleCardProps {
  bundle: BundleDto;
  onBundleDeleted: (bundleId: string, nextStorage: StorageStats) => void;
  onTriggerDialogue: (action: WebDialogueAction) => void;
  onAnnounceStatus?: (text: string, expr?: ArielExpression) => void;
}

function BundleCard({
  bundle,
  onBundleDeleted,
  onTriggerDialogue,
  onAnnounceStatus,
}: BundleCardProps) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);

  const timersRef = useRef<number[]>([]);
  const deletingRef = useRef(false);

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const closePreview = useCallback(() => setPreviewFileId(null), []);

  const imageFiles = bundle.files.filter((file) => isImageMimeType(file.mimeType));
  const previewIndex = imageFiles.findIndex((file) => file.id === previewFileId);

  /** The desktop app saves into its folder by itself. A browser follows the link. */
  const saveInApp = async (path: string, name: string) => {
    setActionError(null);
    try {
      await desktop.download(path, name);
    } catch (err) {
      setActionError(desktopErrorMessage(err));
    }
  };

  const saveAll = async () => {
    onTriggerDialogue('dlAll');
    clearTimers();
    if (bundle.files.length === 0) return;
    onAnnounceStatus?.(`${bundle.files.length}개의 파일 다운로드를 시작했어요.`, 'smile');
    setSavingAll(true);
    if (isDesktop) {
      for (const file of bundle.files) await saveInApp(file.downloadUrl, file.originalName);
      setSavingAll(false);
      return;
    }
    timersRef.current = bundle.files.map((file, index) =>
      window.setTimeout(() => {
        triggerFileDownload(file);
        if (index === bundle.files.length - 1) {
          timersRef.current = [];
          setSavingAll(false);
        }
      }, index * SAVE_ALL_INTERVAL_MS),
    );
  };

  const openDeleteConfirm = () => {
    setActionError(null);
    setConfirmingDelete(true);
    onTriggerDialogue('askDelete');
  };

  const cancelDelete = () => {
    setActionError(null);
    setConfirmingDelete(false);
    onTriggerDialogue('cancelDelete');
  };

  const confirmDelete = async () => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setActionError(null);
    try {
      const res = await deleteBundle(bundle.id);
      clearTimers();
      onBundleDeleted(bundle.id, res.storage);
      onTriggerDialogue('doneDelete');
      onAnnounceStatus?.('묶음을 삭제했어요.', 'smile');
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : '묶음을 삭제하지 못했습니다.');
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  const startFileDownload = (file: FileDto) => {
    onTriggerDialogue('dlOne');
    onAnnounceStatus?.(`${file.originalName} 다운로드를 시작했어요.`, 'smile');
    if (isDesktop) void saveInApp(file.downloadUrl, file.originalName);
  };

  return (
    <article className="inner-card bundle-card" data-testid={`bundle-card-${bundle.id}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="bundle-title">{bundle.title ?? formatDateTime(bundle.createdAt)}</h2>
        <button
          type="button"
          className="icon-btn-frameless delete small"
          data-testid={`bundle-delete-btn-${bundle.id}`}
          aria-label="묶음 삭제"
          title="삭제"
          disabled={confirmingDelete}
          onClick={openDeleteConfirm}
        >
          <Icon name="trash" size={17} />
        </button>
      </div>

      <div className="bundle-meta">
        {bundle.title !== null && <span>{formatDateTime(bundle.createdAt)}</span>}
        <span>{bundle.fileCount}개</span>
        <span>{formatBytes(bundle.totalSize)}</span>
      </div>
      {bundle.memo && <p className="bundle-memo">{bundle.memo}</p>}

      {confirmingDelete && (
        <div className="inline-confirm-bar in-bundle">
          <span className="inline-confirm-text">이 묶음을 삭제할까요?</span>
          <div className="inline-confirm-actions">
            <button
              type="button"
              className="ariel-btn pearl"
              data-testid={`bundle-delete-cancel-btn-${bundle.id}`}
              disabled={deleting}
              onClick={cancelDelete}
            >
              취소
            </button>
            <button
              type="button"
              className="ariel-btn danger"
              data-testid={`bundle-delete-confirm-btn-${bundle.id}`}
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              삭제 확인
            </button>
          </div>
        </div>
      )}
      {actionError !== null && (
        <div role="alert" className="notice-banner rose mb-3">
          {actionError}
        </div>
      )}

      {bundle.files.length > 0 && (
        <FileRail testId={`bundle-file-rail-${bundle.id}`} itemCount={bundle.files.length}>
          {bundle.files.map((file) => (
            <FileCard
              key={file.id}
              id={file.id}
              name={file.originalName}
              size={file.size}
              mimeType={file.mimeType}
              thumbnailUrl={file.thumbnailUrl}
              onPreview={
                isImageMimeType(file.mimeType) ? () => setPreviewFileId(file.id) : undefined
              }
              action={
                <a
                  className="dl-circle"
                  href={file.downloadUrl}
                  download={file.originalName}
                  data-testid={`file-download-link-${file.id}`}
                  aria-label={`${file.originalName} 다운로드`}
                  title="다운로드"
                  onClick={(event) => {
                    if (isDesktop) event.preventDefault();
                    startFileDownload(file);
                  }}
                >
                  <Icon name="download" size={13} />
                </a>
              }
            />
          ))}
        </FileRail>
      )}

      <div className="bundle-actions" data-testid={`bundle-actions-${bundle.id}`}>
        <a
          className="ariel-btn royal"
          href={bundle.archiveUrl}
          download
          data-testid={`bundle-zip-link-${bundle.id}`}
          onClick={(event) => {
            onTriggerDialogue('dlZip');
            onAnnounceStatus?.('ZIP 파일 다운로드를 시작했어요.', 'smile');
            if (!isDesktop) return;
            event.preventDefault();
            const name = (bundle.title ?? `bundle-${bundle.id.slice(0, 8)}`).replace(/\.zip$/i, '');
            void saveInApp(bundle.archiveUrl, `${name}.zip`);
          }}
        >
          ZIP으로 다운로드
        </a>
        <button
          type="button"
          className="ariel-btn pearl"
          data-testid={`bundle-save-all-btn-${bundle.id}`}
          disabled={savingAll || deleting}
          onClick={() => void saveAll()}
        >
          한 번에 다운로드
        </button>
      </div>

      {previewIndex >= 0 && (
        <LightboxModal
          files={imageFiles}
          initialIndex={previewIndex}
          onClose={closePreview}
          onDownloadFile={startFileDownload}
        />
      )}
    </article>
  );
}

export function DownloadPanel({
  bundles,
  totalBundles,
  loading,
  loadingMore,
  errorMessage,
  onBackHome,
  onTriggerDialogue,
  onAnnounceStatus,
  onRefresh,
  onLoadMore,
  onBundleDeleted,
  notice,
}: DownloadPanelProps) {
  return (
    <PanelFrame
      testId="download-panel"
      title="다운로드"
      badge={totalBundles}
      onBackHome={onBackHome}
      onRefresh={() => void onRefresh()}
      refreshing={loading}
    >
      {errorMessage !== null && (
        <div role="alert" className="notice-banner rose">
          {errorMessage}
        </div>
      )}

      {bundles.map((bundle) => (
        <BundleCard
          key={bundle.id}
          bundle={bundle}
          onBundleDeleted={onBundleDeleted}
          onTriggerDialogue={onTriggerDialogue}
          onAnnounceStatus={onAnnounceStatus}
        />
      ))}

      {notice}

      {!notice &&
        bundles.length === 0 &&
        (loading ? (
          <div role="status" className="list-status">
            불러오는 중
          </div>
        ) : (
          errorMessage === null && <div className="empty-bundles">저장된 파일 묶음이 없어요</div>
        ))}

      {bundles.length < totalBundles && (
        <button
          type="button"
          className="ariel-btn pearl w-full"
          data-testid="download-load-more-btn"
          disabled={loading || loadingMore}
          onClick={() => void onLoadMore()}
        >
          더 보기
        </button>
      )}
    </PanelFrame>
  );
}
