import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ApiClientError, updateBundleWithProgress, type UploadProgress } from '../api/client';
import { desktop, isDesktopFile, type DesktopFile } from '../desktop/bridge';
import { useDesktopDrop } from '../desktop/useDesktop';
import { useDraftFiles } from '../hooks/useDraftFiles';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { usePastedFiles } from '../hooks/usePastedFiles';
import type { FileDto } from '../types/api';
import { formatBytes, isImageMimeType } from '../utils/format';
import { addTags } from '../utils/tags';
import { EmptyFileBox } from './EmptyFileBox';
import { FileCard } from './FileCard';
import { FilePicker, type FilePickerHandle } from './FilePicker';
import { FileRail } from './FileRail';
import { Icon } from './Icon';
import { LightboxModal, type LightboxFile } from './LightboxModal';
import { PanelFrame } from './PanelFrame';
import type { BundleEditPanelProps } from './panelTypes';

const TITLE_MAX_LENGTH = 200;
const MEMO_MAX_LENGTH = 4000;

function EditProgressBlock({
  progress,
  framed = false,
}: {
  progress: UploadProgress;
  framed?: boolean;
}) {
  return (
    <div className={`progress-block upload-progress ${framed ? 'frosted-panel' : ''}`}>
      <div className="progress-row">
        <span>저장 중 {progress.percent}%</span>
        <span className="sub">
          {formatBytes(progress.loaded)} / {formatBytes(progress.total)}
        </span>
      </div>
      <div
        className="gauge-track"
        data-testid="edit-progress-bar"
        role="progressbar"
        aria-label="저장 진행률"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.percent}
      >
        <div className="gauge-fill" style={{ width: `${progress.percent}%` }} />
      </div>
    </div>
  );
}

export function BundleEditPanel({
  bundle,
  storage,
  onCancel,
  onTriggerDialogue,
  onAnnounceStatus,
  onSaveComplete,
  notice,
  onDraftChange,
}: BundleEditPanelProps) {
  const isMobile = useIsMobileViewport();
  const draft = useDraftFiles();
  const existingFiles = useMemo(
    () => [...bundle.files].sort((a, b) => a.sortOrder - b.sortOrder),
    [bundle.files],
  );
  const [markedForDeleteIds, setMarkedForDeleteIds] = useState<Set<string>>(() => new Set());
  const [title, setTitle] = useState(bundle.title ?? '');
  const [memo, setMemo] = useState(bundle.memo ?? '');
  const [tags, setTags] = useState<string[]>(() => [...bundle.tags]);
  const [tagInput, setTagInput] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [confirmingFifo, setConfirmingFifo] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [scrollSignal, setScrollSignal] = useState(0);

  const pickerRef = useRef<FilePickerHandle>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    onDraftChange?.(true);
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
      onDraftChange?.(false);
    };
  }, [onDraftChange]);

  const saving = progress !== null;
  const keptExistingFiles = useMemo(
    () => existingFiles.filter((file) => !markedForDeleteIds.has(file.id)),
    [existingFiles, markedForDeleteIds],
  );
  const removedCount = existingFiles.length - keptExistingFiles.length;
  const activeCount = keptExistingFiles.length + draft.items.length;
  const keptExistingBytes = useMemo(
    () => keptExistingFiles.reduce((sum, file) => sum + file.size, 0),
    [keptExistingFiles],
  );
  const finalBytes = keptExistingBytes + draft.totalBytes;

  const exceedsMax = storage !== null && storage.maxBytes > 0 && finalBytes > storage.maxBytes;
  const otherBookmarkedBytes =
    storage !== null
      ? Math.max(0, storage.bookmarkedBytes - (bundle.bookmarked ? bundle.totalSize : 0))
      : 0;
  const isBookmarkStorageFull =
    storage !== null && storage.maxBytes > 0 && otherBookmarkedBytes >= storage.maxBytes;
  const isBlockedByBookmarkCapacity =
    !isBookmarkStorageFull &&
    storage !== null &&
    storage.maxBytes > 0 &&
    finalBytes > 0 &&
    finalBytes <= storage.maxBytes &&
    otherBookmarkedBytes + finalBytes > storage.maxBytes;
  const blockedByBookmarks = isBookmarkStorageFull || isBlockedByBookmarkCapacity;
  const needsEviction =
    storage !== null &&
    !exceedsMax &&
    !blockedByBookmarks &&
    Math.max(0, storage.usedBytes - bundle.totalSize) + finalBytes > storage.maxBytes;

  const resetNotices = () => {
    setConfirmingFifo(false);
    setErrorMessage(null);
  };

  const addFiles = (files: (File | DesktopFile)[]) => {
    if (files.length === 0) return;
    if (controllerRef.current) {
      const desktopFiles = files.filter(isDesktopFile);
      if (desktopFiles.length > 0) {
        void Promise.resolve(desktop.forgetFiles(desktopFiles)).catch(() => {});
      }
      return;
    }
    draft.add(files);
    resetNotices();
    setScrollSignal((prev) => prev + 1);
  };

  usePastedFiles(
    !saving,
    addFiles,
    () => [
      ...keptExistingFiles.map((file) => file.originalName),
      ...draft.items.map((item) => item.file.name),
    ],
  );

  const toggleExistingDelete = (fileId: string) => {
    setMarkedForDeleteIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
    resetNotices();
  };

  // Combined image list for lightbox: existing images followed by newly picked images.
  const lightboxFiles = useMemo<LightboxFile[]>(() => {
    const existingImages: LightboxFile[] = existingFiles
      .filter((file: FileDto) => isImageMimeType(file.mimeType))
      .map((file) => ({
        ...file,
        id: `existing:${file.id}`,
        isNew: false,
        markedForDelete: markedForDeleteIds.has(file.id),
      }));
    const newImages: LightboxFile[] = draft.lightboxFiles.map((file) => ({
      ...file,
      id: `new:${file.id}`,
      isNew: true,
      markedForDelete: false,
    }));
    return [...existingImages, ...newImages];
  }, [draft.lightboxFiles, existingFiles, markedForDeleteIds]);

  const removeNewFile = (id: number) => {
    const removedKey = `new:${id}`;
    if (previewKey !== null) {
      const idx = lightboxFiles.findIndex((item) => item.id === removedKey);
      if (idx >= 0) {
        const remaining = lightboxFiles.filter((item) => item.id !== removedKey);
        const next = remaining[Math.min(idx, remaining.length - 1)];
        setPreviewKey(next ? next.id : null);
      }
    }
    draft.remove(id);
    resetNotices();
  };

  const clearEditFiles = () => {
    draft.clear();
    setMarkedForDeleteIds(new Set(existingFiles.map((file) => file.id)));
    resetNotices();
  };

  const restoreAllExisting = () => {
    setMarkedForDeleteIds(new Set());
    resetNotices();
  };

  const commitTags = (typed: string[], rest = '') => {
    const { tags: nextTags, rejected, error } = addTags(tags, typed);
    setTags(nextTags);
    setTagInput([...rejected, rest].filter((text) => text !== '').join(', '));
    setTagError(error);
    return { tags: nextTags, error };
  };

  const commitTagInput = () => commitTags(tagInput.split(','));

  const changeTagInput = (value: string) => {
    if (!value.includes(',')) {
      setTagInput(value);
      setTagError(null);
      return;
    }
    const typed = value.split(',');
    const rest = typed.pop() ?? '';
    commitTags(typed, rest.trimStart());
  };

  const handleTagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    commitTagInput();
  };

  const removeTag = (tag: string) => {
    setTags((prev) => prev.filter((item) => item !== tag));
    setTagError(null);
  };

  const startSave = async () => {
    if (controllerRef.current || activeCount === 0 || blockedByBookmarks || exceedsMax) return;
    const { tags: nextTags, error: typedTagError } = commitTagInput();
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
      const result = await updateBundleWithProgress({
        bundleId: bundle.id,
        title,
        memo,
        tags: nextTags,
        keepFileIds: keptExistingFiles.map((file) => file.id),
        newFiles: draft.items.map((item) => item.file),
        signal: controller.signal,
        onProgress: (next) => {
          if (!mountedRef.current || controllerRef.current !== controller) return;
          setProgress({ ...next, total: next.total > 0 ? next.total : draft.totalBytes });
        },
      });
      if (!mountedRef.current) return;
      draft.clear();
      onSaveComplete(result);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError && err.code === 'UPLOAD_ABORTED') {
        onAnnounceStatus?.('수정을 취소했어요.', 'default');
      } else {
        setErrorMessage(err instanceof ApiClientError ? err.message : '저장에 실패했습니다.');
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
    void startSave();
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!saving) setDragging(true);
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

  useDesktopDrop((next) => setDragging(next && !saving), addFiles);

  const openPicker = () => pickerRef.current?.open();
  const cancelSave = () => controllerRef.current?.abort();

  const previewIndex =
    previewKey === null ? -1 : lightboxFiles.findIndex((item) => item.id === previewKey);

  const pickButton = (
    <button
      type="button"
      className="ariel-btn pearl pick"
      data-testid="edit-dropzone"
      disabled={saving}
      onClick={openPicker}
    >
      파일 선택
    </button>
  );
  const cancelProgressButton = (
    <button
      type="button"
      className="ariel-btn danger"
      data-testid="edit-cancel-progress-btn"
      onClick={cancelSave}
    >
      취소
    </button>
  );
  const cancelEditButton = (
    <button
      type="button"
      className="ariel-btn pearl cancel-edit"
      data-testid="edit-cancel-btn"
      disabled={saving}
      onClick={onCancel}
    >
      취소
    </button>
  );
  const saveDisabled = activeCount === 0 || blockedByBookmarks || exceedsMax;
  const submitButton = (
    <button
      type="button"
      className="ariel-btn royal submit save-edit"
      data-testid="edit-submit-btn"
      disabled={saveDisabled}
      onClick={handleSubmitClick}
    >
      <Icon name="check" size={isMobile ? 17 : 16} />
      <span>저장</span>
    </button>
  );

  const askingFifo = confirmingFifo && needsEviction && !saving;
  const fifoBanner = (
    <div role="alert" className="notice-banner pearl" data-testid="edit-fifo-banner">
      <div>용량 상한을 넘어 오래된 묶음이 자동 삭제됩니다.</div>
      <div className="fifo-actions">
        {!isMobile && pickButton}
        <button
          type="button"
          className="ariel-btn pearl"
          data-testid="edit-fifo-cancel-btn"
          onClick={() => setConfirmingFifo(false)}
        >
          취소
        </button>
        <button
          type="button"
          className="ariel-btn royal submit"
          data-testid="edit-fifo-confirm-btn"
          disabled={saveDisabled}
          onClick={() => void startSave()}
        >
          확인 후 저장
        </button>
      </div>
    </div>
  );

  const mobileFooter = (
    <div className="mobile-action-bar" data-testid="edit-bottom-action-bar">
      {askingFifo ? (
        fifoBanner
      ) : progress !== null ? (
        <div className="flex items-center gap-[10px]">
          <EditProgressBlock progress={progress} framed />
          {cancelProgressButton}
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
      {progress !== null && <EditProgressBlock progress={progress} />}
      <div className="pc-actions">
        {pickButton}
        {progress !== null ? (
          cancelProgressButton
        ) : (
          <>
            {cancelEditButton}
            {submitButton}
          </>
        )}
      </div>
    </>
  );

  const banners = (
    <>
      {blockedByBookmarks && storage !== null && (
        <div role="alert" className="notice-banner rose" data-testid="edit-bookmark-banner">
          <span>
            {isBookmarkStorageFull
              ? '북마크된 묶음으로 저장 공간이 가득 차 저장할 수 없습니다'
              : '북마크된 묶음으로 저장 공간이 부족해 저장할 수 없습니다'}
          </span>
          <span className="sub">
            북마크 {formatBytes(storage.bookmarkedBytes)} / {formatBytes(storage.maxBytes)}
          </span>
        </div>
      )}
      {exceedsMax && !blockedByBookmarks && storage !== null && (
        <div role="alert" className="notice-banner rose" data-testid="edit-oversize-banner">
          <span>단일 묶음 상한을 초과했습니다 (413)</span>
          <span className="sub">
            {formatBytes(finalBytes)} / {formatBytes(storage.maxBytes)}
          </span>
        </div>
      )}
      {errorMessage !== null && (
        <div role="alert" className="notice-banner rose" data-testid="edit-error-banner">
          {errorMessage}
        </div>
      )}
    </>
  );

  const totalDisplayedCards = existingFiles.length + draft.items.length;

  const fields = (
    <>
      {notice}
      {totalDisplayedCards === 0 ? (
        <EmptyFileBox
          testId="edit-empty-file-placeholder"
          text={
            isMobile ? '선택한 파일이 여기에 표시됩니다' : '클릭하거나 파일을 끌어다 놓으세요'
          }
          onPick={openPicker}
        />
      ) : (
        <div data-testid="edit-file-list">
          <div className="meta-row">
            <div className="meta-left">
              <span data-testid="edit-file-count">{activeCount}개</span>
              <span>{formatBytes(finalBytes)}</span>
              {removedCount > 0 && (
                <span className="meta-removed-note" data-testid="edit-removed-count">
                  {removedCount}개 삭제 예정
                </span>
              )}
            </div>
            {activeCount > 0 ? (
              <button
                type="button"
                className="clear-link"
                data-testid="edit-clear-all-btn"
                disabled={saving}
                onClick={clearEditFiles}
              >
                전체 비우기
              </button>
            ) : (
              <button
                type="button"
                className="restore-all-link"
                data-testid="edit-restore-all-btn"
                disabled={saving}
                onClick={restoreAllExisting}
              >
                전체 되돌리기
              </button>
            )}
          </div>
          <FileRail
            testId="edit-file-rail"
            itemCount={totalDisplayedCards}
            scrollToEndSignal={scrollSignal}
          >
            {existingFiles.map((file) => {
              const isMarked = markedForDeleteIds.has(file.id);
              const isImage = isImageMimeType(file.mimeType);
              return (
                <FileCard
                  key={`existing:${file.id}`}
                  id={file.id}
                  testIdPrefix="edit-existing-"
                  name={file.originalName}
                  size={file.size}
                  mimeType={file.mimeType}
                  thumbnailUrl={file.thumbnailUrl}
                  markedForDelete={isMarked}
                  onPreview={isImage ? () => setPreviewKey(`existing:${file.id}`) : undefined}
                  action={
                    saving ? undefined : isMarked ? (
                      <button
                        type="button"
                        className="restore-circle"
                        data-rail-no-drag="true"
                        data-testid={`edit-restore-btn-${file.id}`}
                        aria-label={`${file.originalName} 삭제 취소`}
                        title="삭제 취소"
                        onClick={() => toggleExistingDelete(file.id)}
                      >
                        <Icon name="rotateCcw" size={13} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="remove-circle"
                        data-rail-no-drag="true"
                        data-testid={`edit-remove-existing-btn-${file.id}`}
                        aria-label={`${file.originalName} 삭제 예정으로 표시`}
                        title="삭제 예정으로 표시"
                        onClick={() => toggleExistingDelete(file.id)}
                      >
                        <Icon name="x" size={13} />
                      </button>
                    )
                  }
                />
              );
            })}
            {draft.items.map((item) => (
              <FileCard
                key={`new:${item.id}`}
                id={item.id}
                testIdPrefix="edit-new-"
                name={item.file.name}
                size={item.file.size}
                mimeType={item.file.type || 'application/octet-stream'}
                thumbnailUrl={item.previewUrl}
                isNew
                onPreview={item.isImage ? () => setPreviewKey(`new:${item.id}`) : undefined}
                action={
                  saving ? undefined : (
                    <button
                      type="button"
                      className="remove-circle"
                      data-rail-no-drag="true"
                      data-testid={`edit-remove-new-btn-${item.id}`}
                      aria-label={`${item.file.name} 제거`}
                      title="목록에서 제거"
                      onClick={() => removeNewFile(item.id)}
                    >
                      <Icon name="x" size={13} />
                    </button>
                  )
                }
              />
            ))}
          </FileRail>
        </div>
      )}

      <div>
        <label className="field-label" htmlFor="edit-title">
          제목
        </label>
        <input
          id="edit-title"
          className="ariel-input"
          type="text"
          placeholder={isMobile ? '제목 (비워 두면 첫 파일 이름으로 지정)' : '제목'}
          value={title}
          maxLength={TITLE_MAX_LENGTH}
          disabled={saving}
          data-testid="edit-title-input"
          onChange={(event) => setTitle(event.target.value)}
        />
        {isMobile && (
          <div className="field-counter">
            {title.length} / {TITLE_MAX_LENGTH}
          </div>
        )}
      </div>

      <div>
        <label className="field-label" htmlFor="edit-memo">
          메모
        </label>
        <textarea
          id="edit-memo"
          className="ariel-textarea"
          placeholder="메모 (선택)"
          value={memo}
          maxLength={MEMO_MAX_LENGTH}
          disabled={saving}
          data-testid="edit-memo-input"
          onChange={(event) => setMemo(event.target.value)}
        />
        {isMobile && (
          <div className="field-counter">
            {memo.length} / {MEMO_MAX_LENGTH}
          </div>
        )}
      </div>

      <div>
        <label className="field-label" htmlFor="edit-tag">
          태그
        </label>
        <div className="upload-tag-row">
          <input
            id="edit-tag"
            className="ariel-input"
            type="text"
            placeholder={isMobile ? '태그 입력' : '태그 입력 후 Enter'}
            value={tagInput}
            disabled={saving}
            autoComplete="off"
            data-testid="edit-tag-input"
            onChange={(event) => changeTagInput(event.target.value)}
            onKeyDown={handleTagKeyDown}
          />
          <button
            type="button"
            className="ariel-btn pearl"
            data-testid="edit-tag-add-btn"
            disabled={saving}
            onClick={commitTagInput}
          >
            <Icon name="plus" size={15} strokeWidth={2.2} />
            <span>추가</span>
          </button>
        </div>
        {tagError !== null && (
          <div role="alert" className="field-error" data-testid="edit-tag-error">
            {tagError}
          </div>
        )}
        {tags.length > 0 && (
          <div className="upload-tag-list" data-testid="edit-tag-list">
            {tags.map((tag) => (
              <span key={tag} className="tag-chip">
                <span>#{tag}</span>
                <button
                  type="button"
                  className="tag-remove"
                  aria-label={`${tag} 태그 제거`}
                  disabled={saving}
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
        <div className="drop-overlay" data-testid="edit-drop-overlay">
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
      <FilePicker ref={pickerRef} testIdPrefix="edit-" disabled={saving} onFiles={addFiles} />
      <PanelFrame
        testId="bundle-edit-panel"
        title="수정하기"
        onBackHome={onCancel}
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

      {previewIndex >= 0 && (
        <LightboxModal
          files={lightboxFiles}
          initialIndex={previewIndex}
          onClose={() => setPreviewKey(null)}
          readOnly={saving}
          onToggleDeleteFile={(file) => {
            if (file.id.startsWith('existing:')) {
              toggleExistingDelete(file.id.slice('existing:'.length));
            }
          }}
          onRemoveFile={(file) => {
            if (file.id.startsWith('new:')) {
              removeNewFile(Number(file.id.slice('new:'.length)));
            }
          }}
        />
      )}
    </>
  );
}
