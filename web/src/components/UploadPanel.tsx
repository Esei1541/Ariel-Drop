import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  ApiClientError,
  fetchEvictions,
  uploadBundleWithProgress,
  type UploadProgress,
} from '../api/client';
import { MANY_FILES_THRESHOLD } from '../character/dialogueEngine';
import { desktop, isDesktopFile } from '../desktop/bridge';
import { useDesktopDrop } from '../desktop/useDesktop';
import { useDraftFiles } from '../hooks/useDraftFiles';
import { useHasFinePointer, useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { usePastedFiles } from '../hooks/usePastedFiles';
import { useSnsMedia } from '../hooks/useSnsMedia';
import type { EvictionSummary } from '../types/api';
import { formatBytes } from '../utils/format';
import { snsFilesOf, toUploadItems, type DraftSource } from '../utils/snsFiles';
import { EvictionDialog } from './AlertDialog';
import { DraftFileList } from './DraftFileList';
import { EmptyFileBox } from './EmptyFileBox';
import { FilePicker, type FilePickerHandle } from './FilePicker';
import { Icon } from './Icon';
import { LightboxModal } from './LightboxModal';
import { PanelFrame } from './PanelFrame';
import type { UploadPanelProps } from './panelTypes';
import { SnsLoadingBox } from './SnsLoadingBox';
import { StorageTitle } from './StoragePicker';
import { TagField, useTagField } from './TagField';

const TITLE_MAX_LENGTH = 200;
const MEMO_MAX_LENGTH = 4000;

function UploadProgressBlock({
  progress,
  framed = false,
}: {
  progress: UploadProgress;
  framed?: boolean;
}) {
  return (
    <div className={`progress-block upload-progress ${framed ? 'frosted-panel' : ''}`}>
      <div className="progress-row">
        <span>업로드 중 {progress.percent}%</span>
        <span className="sub">
          {formatBytes(progress.loaded)} / {formatBytes(progress.total)}
        </span>
      </div>
      <div
        className="gauge-track"
        data-testid="upload-progress-bar"
        role="progressbar"
        aria-label="업로드 진행률"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.percent}
      >
        <div className="gauge-fill" style={{ width: `${progress.percent}%` }} />
      </div>
    </div>
  );
}

export function UploadPanel({
  storages,
  storage,
  onPickStorage,
  onStoragesStale,
  onBackHome,
  onTriggerDialogue,
  onAnnounceStatus,
  onUploadComplete,
  notice,
  onDraftChange,
  onUploadingChange,
  incomingFiles,
  onConsumeIncomingFiles,
  existingTags = [],
}: UploadPanelProps) {
  const isMobile = useIsMobileViewport();
  const hasFinePointer = useHasFinePointer();
  const sns = useSnsMedia((job) => addFiles(snsFilesOf(job)));
  const { extracting } = sns;
  const draft = useDraftFiles(onDraftChange, extracting);
  const [title, setTitle] = useState('');
  const [memo, setMemo] = useState('');
  const tagField = useTagField();
  const [dragging, setDragging] = useState(false);
  /** What the upload would delete, while the user is asked about it. */
  const [eviction, setEviction] = useState<EvictionSummary | null>(null);
  const [checking, setChecking] = useState(false);
  /** Counts the changes of what is asked about, which make an answer on its way worthless. */
  const draftVersionRef = useRef(0);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pickerRef = useRef<FilePickerHandle>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const uploading = progress !== null;

  useEffect(() => {
    onUploadingChange?.(uploading);
    return () => onUploadingChange?.(false);
  }, [uploading, onUploadingChange]);
  const isEmpty = draft.items.length === 0;
  const totalSelectedBytes = draft.totalBytes;
  const exceedsMax = storage !== null && totalSelectedBytes > storage.maxBytes;
  /** Bookmarked bundles are never cleaned up, so nothing can make room beside them. */
  const isBookmarkStorageFull =
    storage !== null && storage.maxBytes > 0 && storage.bookmarkedBytes >= storage.maxBytes;
  const isBlockedByBookmarkCapacity =
    !isBookmarkStorageFull &&
    storage !== null &&
    storage.maxBytes > 0 &&
    totalSelectedBytes > 0 &&
    totalSelectedBytes <= storage.maxBytes &&
    storage.bookmarkedBytes + totalSelectedBytes > storage.maxBytes;
  const blockedByBookmarks = isBookmarkStorageFull || isBlockedByBookmarkCapacity;
  const needsEviction =
    storage !== null &&
    !exceedsMax &&
    !blockedByBookmarks &&
    storage.usedBytes + totalSelectedBytes > storage.maxBytes;

  /** The numbers asked for hold only for the draft and the storage they were asked with. */
  const dropEvictionCheck = () => {
    draftVersionRef.current += 1;
    setChecking(false);
    setEviction(null);
  };

  // The storage also changes by itself when another device deletes it.
  useEffect(dropEvictionCheck, [storage?.id]);

  const resetNotices = () => {
    dropEvictionCheck();
    setErrorMessage(null);
  };

  const addFiles = (files: DraftSource[]) => {
    if (files.length === 0) return;
    if (controllerRef.current) {
      const desktopFiles = files.filter(isDesktopFile);
      if (desktopFiles.length > 0) void Promise.resolve(desktop.forgetFiles(desktopFiles)).catch(() => {});
      return;
    }
    const count = draft.add(files);
    resetNotices();
    if (count >= MANY_FILES_THRESHOLD) onTriggerDialogue('manyFiles');
  };

  usePastedFiles(
    !uploading,
    addFiles,
    () => draft.items.map((item) => item.file.name),
    (url) => {
      resetNotices();
      sns.extract(url);
    },
  );

  const consumedIncomingRef = useRef<number | null>(null);
  useEffect(() => {
    if (!incomingFiles || uploading) return;
    if (consumedIncomingRef.current === incomingFiles.id) return;
    consumedIncomingRef.current = incomingFiles.id;
    addFiles(incomingFiles.files);
    onConsumeIncomingFiles?.(incomingFiles.id);
  }, [incomingFiles, uploading, onConsumeIncomingFiles]);

  const removeFile = (id: number) => {
    draft.remove(id);
    resetNotices();
    sns.clearError();
  };

  const clearFiles = () => {
    draft.clear();
    resetNotices();
    sns.clearError();
  };

  const startUpload = async () => {
    if (controllerRef.current || extracting || isEmpty || blockedByBookmarks) return;
    if (exceedsMax) {
      onTriggerDialogue('uploadFail');
      return;
    }
    // A tag typed without Enter belongs to the bundle too.
    const { tags, error: typedTagError } = tagField.commitInput();
    if (typedTagError !== null) return;

    const controller = new AbortController();
    controllerRef.current = controller;
    const uploadedCount = draft.items.length;
    setErrorMessage(null);
    sns.clearError();
    setProgress({ loaded: 0, total: draft.totalBytes, percent: 0 });

    try {
      const result = await uploadBundleWithProgress({
        storageId: storage?.id,
        ...toUploadItems(draft.items.map((item) => item.file)),
        title,
        memo,
        tags,
        signal: controller.signal,
        onProgress: (next) => {
          if (!mountedRef.current || controllerRef.current !== controller) return;
          setProgress({ ...next, total: next.total > 0 ? next.total : draft.totalBytes });
        },
      });
      controllerRef.current = null;
      if (!mountedRef.current) return;
      draft.clear();
      setTitle('');
      setMemo('');
      tagField.reset();
      onTriggerDialogue('uploadSuccess');
      onAnnounceStatus?.(
        result.evictedBundleIds.length > 0
          ? `${uploadedCount}개의 파일을 업로드했어요. 오래된 묶음 ${result.evictedBundleIds.length}개를 정리했어요.`
          : `${uploadedCount}개의 파일을 업로드했어요.`,
        'smile',
      );
      onUploadComplete(result);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError && err.code === 'UPLOAD_ABORTED') {
        onTriggerDialogue('returnHome');
        onAnnounceStatus?.('업로드를 취소했어요.', 'default');
      } else {
        if (err instanceof ApiClientError && err.code === 'STORAGE_NOT_FOUND') onStoragesStale?.();
        if (err instanceof ApiClientError && err.code === 'SNS_JOB_NOT_FOUND') {
          draft.removeExpiredSns();
        }
        setErrorMessage(err instanceof ApiClientError ? err.message : '업로드에 실패했습니다.');
        onTriggerDialogue('uploadFail');
      }
    } finally {
      controllerRef.current = null;
      if (mountedRef.current) setProgress(null);
    }
  };

  // Takes the texts typed while the server is asked what the upload would delete.
  const startUploadRef = useRef(startUpload);
  startUploadRef.current = startUpload;

  const handleSubmitClick = async () => {
    if (!needsEviction) {
      void startUpload();
      return;
    }
    // A tag that cannot be saved is told before anything else.
    if (tagField.commitInput().error !== null) return;
    const version = draftVersionRef.current;
    const isCurrent = () => mountedRef.current && draftVersionRef.current === version;
    setChecking(true);
    setErrorMessage(null);
    try {
      const next = await fetchEvictions(storage.id, totalSelectedBytes);
      if (!isCurrent()) return;
      if (next.bundleCount > 0) setEviction(next);
      else void startUploadRef.current();
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof ApiClientError && err.code === 'STORAGE_NOT_FOUND') onStoragesStale?.();
      setErrorMessage(err instanceof ApiClientError ? err.message : '업로드에 실패했습니다.');
    } finally {
      if (isCurrent()) setChecking(false);
    }
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!uploading) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    addFiles(Array.from(event.dataTransfer.files));
  };

  useDesktopDrop((next) => setDragging(next && !uploading), addFiles);

  const openPicker = () => pickerRef.current?.open();
  const cancelUpload = () => controllerRef.current?.abort();

  const pickButton = (
    <button
      type="button"
      className="ariel-btn pearl pick"
      data-testid="upload-dropzone"
      disabled={uploading || extracting}
      onClick={openPicker}
    >
      파일 선택
    </button>
  );
  const cancelButton = (
    <button
      type="button"
      className="ariel-btn danger"
      data-testid="upload-cancel-btn"
      onClick={cancelUpload}
    >
      취소
    </button>
  );
  const submitButton = (
    <button
      type="button"
      className="ariel-btn royal submit"
      data-testid="upload-submit-btn"
      disabled={isEmpty || blockedByBookmarks || checking || extracting}
      onClick={() => void handleSubmitClick()}
    >
      <Icon name="upload" size={isMobile ? 17 : 16} />
      <span>업로드</span>
    </button>
  );
  const mobileFooter = (
    <div className="mobile-action-bar" data-testid="upload-bottom-action-bar">
      {progress !== null ? (
        <div className="flex items-center gap-[10px]">
          <UploadProgressBlock progress={progress} framed />
          {cancelButton}
        </div>
      ) : (
        submitButton
      )}
    </div>
  );

  const pcActions = (
    <>
      {progress !== null && <UploadProgressBlock progress={progress} />}
      <div className="pc-actions">
        {pickButton}
        {progress !== null ? cancelButton : submitButton}
      </div>
    </>
  );

  const banners = (
    <>
      {blockedByBookmarks && storage !== null && (
        <div role="alert" className="notice-banner rose" data-testid="upload-bookmark-banner">
          <span>
            {isBookmarkStorageFull
              ? '북마크된 묶음으로 저장 공간이 가득 차 업로드할 수 없습니다'
              : '북마크된 묶음으로 저장 공간이 부족해 업로드할 수 없습니다'}
          </span>
          <span className="sub">
            북마크 {formatBytes(storage.bookmarkedBytes)} / {formatBytes(storage.maxBytes)}
          </span>
        </div>
      )}
      {exceedsMax && !blockedByBookmarks && storage !== null && (
        <div role="alert" className="notice-banner rose" data-testid="upload-error-banner">
          <span>단일 묶음 상한을 초과했습니다 (413)</span>
          <span className="sub">
            {formatBytes(draft.totalBytes)} / {formatBytes(storage.maxBytes)}
          </span>
        </div>
      )}
      {errorMessage !== null && (
        <div role="alert" className="notice-banner rose" data-testid="upload-error-banner">
          {errorMessage}
        </div>
      )}
      {sns.error !== null && (
        <div role="alert" className="notice-banner rose sns-notice" data-testid="sns-error-banner">
          {sns.error}
        </div>
      )}
    </>
  );

  const fields = (
    <>
      {notice}
      {isEmpty && extracting ? (
        <SnsLoadingBox onCancel={sns.cancel} />
      ) : isEmpty ? (
        <EmptyFileBox
          testId="upload-empty-file-placeholder"
          text={
            isMobile && !hasFinePointer
              ? '선택한 파일이 여기에 표시됩니다'
              : '클릭하거나 파일을 끌어다 놓으세요'
          }
          onPick={openPicker}
        />
      ) : (
        <DraftFileList
          testIdPrefix="upload-"
          draft={draft}
          readOnly={uploading}
          onRemove={removeFile}
          onClear={clearFiles}
        />
      )}
      {!isEmpty && extracting && <SnsLoadingBox compact onCancel={sns.cancel} />}

      <div>
        <label className="field-label" htmlFor="upload-title">
          제목
        </label>
        <input
          id="upload-title"
          className="ariel-input"
          type="text"
          placeholder={isMobile ? '제목 (비워 두면 첫 파일 이름으로 지정)' : '제목'}
          value={title}
          maxLength={TITLE_MAX_LENGTH}
          disabled={uploading}
          data-testid="upload-title-input"
          onChange={(event) => setTitle(event.target.value)}
        />
        {isMobile && (
          <div className="field-counter">
            {title.length} / {TITLE_MAX_LENGTH}
          </div>
        )}
      </div>

      <div>
        <label className="field-label" htmlFor="upload-memo">
          메모
        </label>
        <textarea
          id="upload-memo"
          className="ariel-textarea"
          placeholder="메모 (선택)"
          value={memo}
          maxLength={MEMO_MAX_LENGTH}
          disabled={uploading}
          data-testid="upload-memo-input"
          onChange={(event) => setMemo(event.target.value)}
        />
        {isMobile && (
          <div className="field-counter">
            {memo.length} / {MEMO_MAX_LENGTH}
          </div>
        )}
      </div>

      <TagField
        field={tagField}
        existingTags={existingTags}
        idPrefix="upload"
        disabled={uploading}
      />
    </>
  );

  const dropOverlay = dragging && (
    <div className="drop-overlay" data-testid="upload-drop-overlay">
      <span className="empty-dashed-icon">
        <Icon name="upload" size={22} />
      </span>
      <span>여기에 놓기</span>
    </div>
  );

  const pcBody = (
    <div className="pc-upload-body">
      {dropOverlay}
      <div className="pc-upload-form">{fields}</div>
      <div className="pc-upload-footer">
        {banners}
        {pcActions}
      </div>
    </div>
  );

  return (
    <>
      <FilePicker
        ref={pickerRef}
        testIdPrefix="upload-"
        disabled={uploading}
        onFiles={addFiles}
      />
      <PanelFrame
        testId="upload-panel"
        title="업로드"
        beside={
          <StorageTitle
            storages={storages}
            storage={storage}
            onPick={
              uploading || checking
                ? undefined
                : (id) => {
                    resetNotices();
                    onPickStorage?.(id);
                  }
            }
          />
        }
        onBackHome={onBackHome}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        mobileFooter={mobileFooter}
        customBody={isMobile ? undefined : pcBody}
      >
        {isMobile && (
          <>
            {dropOverlay}
            <div className="inner-card upload-card">
              {fields}
              {banners}
              {pickButton}
            </div>
          </>
        )}
      </PanelFrame>

      {eviction !== null && (
        <EvictionDialog
          eviction={eviction}
          verb="업로드"
          onCancel={() => setEviction(null)}
          onConfirm={() => {
            setEviction(null);
            void startUpload();
          }}
        />
      )}

      {draft.previewIndex >= 0 && (
        <LightboxModal
          files={draft.lightboxFiles}
          initialIndex={draft.previewIndex}
          onClose={draft.closePreview}
          readOnly={uploading}
          onRemoveFile={(file) => removeFile(Number(file.id))}
        />
      )}
    </>
  );
}
