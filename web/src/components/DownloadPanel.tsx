import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, deleteBundle } from '../api/client';
import type { ArielExpression } from '../assets/ariel';
import type { WebDialogueAction } from '../character/dialogueEngine';
import {
  desktop,
  desktopErrorMessage,
  isDesktop,
  type DesktopDownload,
} from '../desktop/bridge';
import { DownloadStatus } from '../desktop/DownloadStatus';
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
  downloads: DesktopDownload[];
  onBundleDeleted: (bundleId: string, nextStorage: StorageStats) => void;
  onTriggerDialogue: (action: WebDialogueAction) => void;
  onAnnounceStatus?: (text: string, expr?: ArielExpression) => void;
}

function BundleCard({
  bundle,
  downloads,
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

  /** The desktop app asks for the place and downloads by itself. A browser follows the link. */
  const saveInApp = async (
    files: { path: string; name: string; size: number | null }[],
    all = false,
  ) => {
    setActionError(null);
    try {
      await desktop.download(bundle.id, files, all);
    } catch (err) {
      setActionError(desktopErrorMessage(err));
    }
  };
  const appFile = (file: FileDto) => ({
    path: file.downloadUrl,
    name: file.originalName,
    size: file.size,
  });

  const saveAll = async () => {
    if (isDesktop) {
      if (bundle.files.length === 0) return;
      setSavingAll(true);
      await saveInApp(bundle.files.map(appFile), true);
      setSavingAll(false);
      return;
    }
    onTriggerDialogue('dlAll');
    clearTimers();
    if (bundle.files.length === 0) return;
    onAnnounceStatus?.(`${bundle.files.length}개의 파일 다운로드를 시작했어요.`, 'smile');
    setSavingAll(true);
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
    if (isDesktop) {
      void saveInApp([appFile(file)]);
      return;
    }
    onTriggerDialogue('dlOne');
    onAnnounceStatus?.(`${file.originalName} 다운로드를 시작했어요.`, 'smile');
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

      {downloads.map((download) => (
        <DownloadStatus key={download.id} download={download} />
      ))}

      <div className="bundle-actions" data-testid={`bundle-actions-${bundle.id}`}>
        <a
          className="ariel-btn royal"
          href={bundle.archiveUrl}
          download
          data-testid={`bundle-zip-link-${bundle.id}`}
          onClick={(event) => {
            if (!isDesktop) {
              onTriggerDialogue('dlZip');
              onAnnounceStatus?.('ZIP 파일 다운로드를 시작했어요.', 'smile');
              return;
            }
            event.preventDefault();
            const name = (bundle.title ?? `bundle-${bundle.id.slice(0, 8)}`).replace(/\.zip$/i, '');
            void saveInApp([{ path: bundle.archiveUrl, name: `${name}.zip`, size: null }]);
          }}
        >
          ZIP으로 다운로드
        </a>
        <button
          type="button"
          className="ariel-btn pearl"
          data-testid={`bundle-save-all-btn-${bundle.id}`}
          disabled={
            savingAll || deleting || downloads.some(({ kind, running }) => kind === 'all' && running)
          }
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
          renderStatus={(file) => {
            const latest = downloads.filter(
              ({ kind, source }) => kind === 'file' && source === file.downloadUrl,
            );
            return latest.slice(-1).map((item) => <DownloadStatus key={item.id} download={item} />);
          }}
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
  downloads = [],
}: DownloadPanelProps) {
  const listed = new Set(bundles.map((bundle) => bundle.id));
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

      {downloads
        .filter((download) => !listed.has(download.bundleId))
        .map((download) => (
          <DownloadStatus key={download.id} download={download} />
        ))}

      {bundles.map((bundle) => (
        <BundleCard
          key={bundle.id}
          bundle={bundle}
          downloads={downloads.filter((download) => download.bundleId === bundle.id)}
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
