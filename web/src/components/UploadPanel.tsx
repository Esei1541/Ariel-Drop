import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ApiClientError, uploadBundleWithProgress, type UploadProgress } from '../api/client';
import { MANY_FILES_THRESHOLD } from '../character/dialogueEngine';
import { desktop, isDesktopFile, type DesktopFile } from '../desktop/bridge';
import { useDesktopDrop } from '../desktop/useDesktop';
import { useDraftFiles } from '../hooks/useDraftFiles';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { usePastedFiles } from '../hooks/usePastedFiles';
import { formatBytes } from '../utils/format';
import { addTags } from '../utils/tags';
import { DraftFileList } from './DraftFileList';
import { EmptyFileBox } from './EmptyFileBox';
import { FilePicker, type FilePickerHandle } from './FilePicker';
import { Icon } from './Icon';
import { LightboxModal } from './LightboxModal';
import { PanelFrame } from './PanelFrame';
import type { UploadPanelProps } from './panelTypes';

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
  storage,
  onBackHome,
  onTriggerDialogue,
  onAnnounceStatus,
  onUploadComplete,
  notice,
  onDraftChange,
}: UploadPanelProps) {
  const isMobile = useIsMobileViewport();
  const draft = useDraftFiles(onDraftChange);
  const [title, setTitle] = useState('');
  const [memo, setMemo] = useState('');
  const [uploadTags, setUploadTags] = useState<string[]>([]);
  const [uploadTagInput, setUploadTagInput] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [confirmingFifo, setConfirmingFifo] = useState(false);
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

  const resetNotices = () => {
    setConfirmingFifo(false);
    setErrorMessage(null);
  };

  const addFiles = (files: (File | DesktopFile)[]) => {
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
  );

  const removeFile = (id: number) => {
    draft.remove(id);
    resetNotices();
  };

  const clearFiles = () => {
    draft.clear();
    resetNotices();
  };

  /** Adds typed tags and keeps what was refused in the field. Returns the new list. */
  const commitTags = (typed: string[], rest = '') => {
    const { tags, rejected, error } = addTags(uploadTags, typed);
    setUploadTags(tags);
    setUploadTagInput([...rejected, rest].filter((text) => text !== '').join(', '));
    setTagError(error);
    return { tags, error };
  };

  /** Adds everything in the field. Refused tags wait there separated by commas. */
  const commitTagInput = () => commitTags(uploadTagInput.split(','));

  const changeTagInput = (value: string) => {
    if (!value.includes(',')) {
      setUploadTagInput(value);
      setTagError(null);
      return;
    }
    const typed = value.split(',');
    const rest = typed.pop() ?? '';
    commitTags(typed, rest.trimStart());
  };

  const handleTagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    // This Enter only ends the letter an input method is still composing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    commitTagInput();
  };

  const removeTag = (tag: string) => {
    setUploadTags((prev) => prev.filter((item) => item !== tag));
    setTagError(null);
  };

  const startUpload = async () => {
    if (controllerRef.current || draft.items.length === 0 || blockedByBookmarks) return;
    if (exceedsMax) {
      setConfirmingFifo(false);
      onTriggerDialogue('uploadFail');
      return;
    }
    // A tag typed without Enter belongs to the bundle too.
    const { tags, error: typedTagError } = commitTagInput();
    if (typedTagError !== null) {
      setConfirmingFifo(false);
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setConfirmingFifo(false);
    setErrorMessage(null);
    setProgress({ loaded: 0, total: draft.totalBytes, percent: 0 });

    try {
      const result = await uploadBundleWithProgress({
        files: draft.items.map((item) => item.file),
        title,
        memo,
        tags,
        signal: controller.signal,
        onProgress: (next) => {
          if (!mountedRef.current || controllerRef.current !== controller) return;
          setProgress({ ...next, total: next.total > 0 ? next.total : draft.totalBytes });
        },
      });
      onUploadComplete(result);
      if (!mountedRef.current) return;
      draft.clear();
      setTitle('');
      setMemo('');
      setUploadTags([]);
      setUploadTagInput('');
      onTriggerDialogue('uploadSuccess');
      onAnnounceStatus?.(
        result.evictedBundleIds.length > 0
          ? `${draft.items.length}개의 파일을 업로드했어요. 오래된 묶음 ${result.evictedBundleIds.length}개를 정리했어요.`
          : `${draft.items.length}개의 파일을 업로드했어요.`,
        'smile',
      );
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError && err.code === 'UPLOAD_ABORTED') {
        onTriggerDialogue('returnHome');
        onAnnounceStatus?.('업로드를 취소했어요.', 'default');
      } else {
        setErrorMessage(err instanceof ApiClientError ? err.message : '업로드에 실패했습니다.');
        onTriggerDialogue('uploadFail');
      }
    } finally {
      controllerRef.current = null;
      if (mountedRef.current) setProgress(null);
    }
  };

  const handleSubmitClick = () => {
    if (needsEviction) {
      setConfirmingFifo(true);
      return;
    }
    void startUpload();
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
      disabled={uploading}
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
      disabled={isEmpty || blockedByBookmarks}
      onClick={handleSubmitClick}
    >
      <Icon name="upload" size={isMobile ? 17 : 16} />
      <span>업로드</span>
    </button>
  );
  const askingFifo = confirmingFifo && needsEviction && !uploading;
  const fifoBanner = (
    <div role="alert" className="notice-banner pearl">
      <div>용량 상한을 넘어 오래된 묶음이 자동 삭제됩니다.</div>
      <div className="fifo-actions">
        {!isMobile && pickButton}
        <button
          type="button"
          className="ariel-btn pearl"
          data-testid="upload-fifo-cancel-btn"
          onClick={() => setConfirmingFifo(false)}
        >
          취소
        </button>
        <button
          type="button"
          className="ariel-btn royal submit"
          data-testid="upload-fifo-confirm-btn"
          onClick={() => void startUpload()}
        >
          확인 후 업로드
        </button>
      </div>
    </div>
  );

  const mobileFooter = (
    <div className="mobile-action-bar" data-testid="upload-bottom-action-bar">
      {askingFifo ? (
        fifoBanner
      ) : progress !== null ? (
        <div className="flex items-center gap-[10px]">
          <UploadProgressBlock progress={progress} framed />
          {cancelButton}
        </div>
      ) : (
        submitButton
      )}
    </div>
  );

  const pcActions = askingFifo ? (
    fifoBanner
  ) : (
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
    </>
  );

  const fields = (
    <>
      {notice}
      {isEmpty ? (
        <EmptyFileBox
          testId="upload-empty-file-placeholder"
          text={
            isMobile ? '선택한 파일이 여기에 표시됩니다' : '클릭하거나 파일을 끌어다 놓으세요'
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

      <div>
        <label className="field-label" htmlFor="upload-tag">
          태그
        </label>
        <div className="upload-tag-row">
          <input
            id="upload-tag"
            className="ariel-input"
            type="text"
            placeholder={isMobile ? '태그 입력' : '태그 입력 후 Enter'}
            value={uploadTagInput}
            disabled={uploading}
            autoComplete="off"
            data-testid="upload-tag-input"
            onChange={(event) => changeTagInput(event.target.value)}
            onKeyDown={handleTagKeyDown}
          />
          <button
            type="button"
            className="ariel-btn pearl"
            data-testid="upload-tag-add-btn"
            disabled={uploading}
            onClick={commitTagInput}
          >
            <Icon name="plus" size={15} strokeWidth={2.2} />
            <span>추가</span>
          </button>
        </div>
        {tagError !== null && (
          <div role="alert" className="field-error" data-testid="upload-tag-error">
            {tagError}
          </div>
        )}
        {uploadTags.length > 0 && (
          <div className="upload-tag-list" data-testid="upload-tag-list">
            {uploadTags.map((tag) => (
              <span key={tag} className="tag-chip">
                <span>#{tag}</span>
                <button
                  type="button"
                  className="tag-remove"
                  aria-label={`${tag} 태그 제거`}
                  disabled={uploading}
                  onClick={() => removeTag(tag)}
                >
                  <Icon name="x" size={11} strokeWidth={2.4} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </>
  );

  const pcBody = (
    <div className="pc-upload-body">
      {dragging && (
        <div className="drop-overlay" data-testid="upload-drop-overlay">
          <span className="empty-dashed-icon">
            <Icon name="upload" size={22} />
          </span>
          <span>여기에 놓기</span>
        </div>
      )}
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
        onBackHome={onBackHome}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        mobileFooter={mobileFooter}
        customBody={isMobile ? undefined : pcBody}
      >
        {isMobile && (
          <div className="inner-card upload-card">
            {fields}
            {banners}
            {pickButton}
          </div>
        )}
      </PanelFrame>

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
