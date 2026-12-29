import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  ApiClientError,
  fetchEvictions,
  updateBundleWithProgress,
  type UploadProgress,
} from '../api/client';
import { desktop, isDesktopFile, type DesktopFile } from '../desktop/bridge';
import { useDesktopDrop } from '../desktop/useDesktop';
import { useDraftFiles } from '../hooks/useDraftFiles';
import { useHasFinePointer, useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { usePastedFiles } from '../hooks/usePastedFiles';
import { toUploadItems } from '../utils/snsFiles';
import type { EvictionSummary, FileDto } from '../types/api';
import { isPreviewableFile } from '../document/documentTypes';
import { formatBytes } from '../utils/format';
import { EvictionDialog } from './AlertDialog';
import { EmptyFileBox } from './EmptyFileBox';
import { FileCard } from './FileCard';
import { FilePicker, type FilePickerHandle } from './FilePicker';
import { FileRail } from './FileRail';
import { Icon } from './Icon';
import { LightboxModal, type LightboxFile } from './LightboxModal';
import { PanelFrame } from './PanelFrame';
import type { BundleEditPanelProps } from './panelTypes';
import { StorageTitle } from './StoragePicker';
import { TagField, useTagField } from './TagField';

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
  storages,
  storage: currentStorage,
  onStoragesStale,
  onCancel,
  onTriggerDialogue,
  onAnnounceStatus,
  onSaveComplete,
  notice,
  onDraftChange,
  onUploadingChange,
  existingTags = [],
}: BundleEditPanelProps) {
  const isMobile = useIsMobileViewport();
  const hasFinePointer = useHasFinePointer();
  const draft = useDraftFiles();
  const existingFiles = useMemo(
    () => [...bundle.files].sort((a, b) => a.sortOrder - b.sortOrder),
    [bundle.files],
  );
  const [markedForDeleteIds, setMarkedForDeleteIds] = useState<Set<string>>(() => new Set());
  const [title, setTitle] = useState(bundle.title ?? '');
  const [memo, setMemo] = useState(bundle.memo ?? '');
  const tagField = useTagField(bundle.tags);
  const [dragging, setDragging] = useState(false);
  /** Storage picked for the bundle, which moves there with the save. */
  const [targetId, setTargetId] = useState<string | null>(null);
  /** What the save would delete, while the user is asked about it. */
  const [eviction, setEviction] = useState<EvictionSummary | null>(null);
  const [checking, setChecking] = useState(false);
  /** Counts the changes of what is asked about, which make an answer on its way worthless. */
  const draftVersionRef = useRef(0);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [scrollSignal, setScrollSignal] = useState(0);

  const pickerRef = useRef<FilePickerHandle>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const bannersRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    onUploadingChange?.(saving);
    return () => onUploadingChange?.(false);
  }, [saving, onUploadingChange]);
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

  /** The storage the bundle is saved in decides whether it fits. */
  const storage = storages.find(({ id }) => id === targetId) ?? currentStorage;
  /** Size this bundle takes there already, which the save replaces. */
  const replacedBytes = storage?.id === currentStorage?.id ? bundle.totalSize : 0;
  const exceedsMax = storage !== null && storage.maxBytes > 0 && finalBytes > storage.maxBytes;
  const otherBookmarkedBytes =
    storage !== null
      ? Math.max(0, storage.bookmarkedBytes - (bundle.bookmarked ? replacedBytes : 0))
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
    Math.max(0, storage.usedBytes - replacedBytes) + finalBytes > storage.maxBytes;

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

  // The reason why the picked storage cannot take the bundle may be out of view.
  useEffect(() => {
    if (targetId !== null) bannersRef.current?.firstElementChild?.scrollIntoView?.({ block: 'nearest' });
  }, [targetId]);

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

  // Combined list for the lightbox: existing files it can show, then the newly picked ones.
  const lightboxFiles = useMemo<LightboxFile[]>(() => {
    const existingMedia: LightboxFile[] = existingFiles
      .filter((file: FileDto) => isPreviewableFile(file))
      .map((file) => ({
        ...file,
        id: `existing:${file.id}`,
        isNew: false,
        markedForDelete: markedForDeleteIds.has(file.id),
      }));
    const newMedia: LightboxFile[] = draft.lightboxFiles.map((file) => ({
      ...file,
      id: `new:${file.id}`,
      isNew: true,
      markedForDelete: false,
    }));
    return [...existingMedia, ...newMedia];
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

  const startSave = async () => {
    if (controllerRef.current || activeCount === 0 || blockedByBookmarks || exceedsMax) return;
    const { tags: nextTags, error: typedTagError } = tagField.commitInput();
    if (typedTagError !== null) return;

    const controller = new AbortController();
    controllerRef.current = controller;
    setErrorMessage(null);
    setProgress({ loaded: 0, total: draft.totalBytes, percent: 0 });

    try {
      const result = await updateBundleWithProgress({
        bundleId: bundle.id,
        storageId: storage?.id,
        title,
        memo,
        tags: nextTags,
        keepFileIds: keptExistingFiles.map((file) => file.id),
        newFiles: toUploadItems(draft.items.map((item) => item.file)).files,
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
        if (err instanceof ApiClientError && err.code === 'STORAGE_NOT_FOUND') onStoragesStale?.();
        setErrorMessage(err instanceof ApiClientError ? err.message : '저장에 실패했습니다.');
        onTriggerDialogue('uploadFail');
      }
    } finally {
      controllerRef.current = null;
      if (mountedRef.current) setProgress(null);
    }
  };

  // Takes the texts typed while the server is asked what the save would delete.
  const startSaveRef = useRef(startSave);
  startSaveRef.current = startSave;

  const handleSubmitClick = async () => {
    if (!needsEviction) {
      void startSave();
      return;
    }
    // A tag that cannot be saved is told before anything else.
    if (tagField.commitInput().error !== null) return;
    const version = draftVersionRef.current;
    const isCurrent = () => mountedRef.current && draftVersionRef.current === version;
    setChecking(true);
    setErrorMessage(null);
    try {
      const next = await fetchEvictions(storage.id, finalBytes, bundle.id);
      if (!isCurrent()) return;
      if (next.bundleCount > 0) setEviction(next);
      else void startSaveRef.current();
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof ApiClientError && err.code === 'STORAGE_NOT_FOUND') onStoragesStale?.();
      setErrorMessage(err instanceof ApiClientError ? err.message : '저장에 실패했습니다.');
    } finally {
      if (isCurrent()) setChecking(false);
    }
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
  const saveDisabled = activeCount === 0 || blockedByBookmarks || exceedsMax || checking;
  const submitButton = (
    <button
      type="button"
      className="ariel-btn royal submit save-edit"
      data-testid="edit-submit-btn"
      disabled={saveDisabled}
      onClick={() => void handleSubmitClick()}
    >
      <Icon name="check" size={isMobile ? 17 : 16} />
      <span>저장</span>
    </button>
  );

  const mobileFooter = (
    <div className="mobile-action-bar" data-testid="edit-bottom-action-bar">
      {progress !== null ? (
        <div className="flex items-center gap-[10px]">
          <EditProgressBlock progress={progress} framed />
          {cancelProgressButton}
        </div>
      ) : (
        submitButton
      )}
    </div>
  );

  const pcActions = (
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
            isMobile && !hasFinePointer
              ? '선택한 파일이 여기에 표시됩니다'
              : '클릭하거나 파일을 끌어다 놓으세요'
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
              const isMedia = isPreviewableFile(file);
              return (
                <FileCard
                  key={`existing:${file.id}`}
                  id={file.id}
                  testIdPrefix="edit-existing-"
                  name={file.originalName}
                  size={file.size}
                  mimeType={file.mimeType}
                  thumbnailUrl={file.thumbnailUrl}
                  durationSec={file.durationSec}
                  markedForDelete={isMarked}
                  onPreview={isMedia ? () => setPreviewKey(`existing:${file.id}`) : undefined}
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
                durationSec={item.durationSec}
                isNew
                onPreview={item.isImage || item.isVideo || item.documentKind ? () => setPreviewKey(`new:${item.id}`) : undefined}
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

      <TagField
        field={tagField}
        existingTags={existingTags}
        idPrefix="edit"
        disabled={saving}
      />
    </>
  );

  const dropOverlay = dragging && (
    <div className="drop-overlay" data-testid="edit-drop-overlay">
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
      <FilePicker ref={pickerRef} testIdPrefix="edit-" disabled={saving} onFiles={addFiles} />
      <PanelFrame
        testId="bundle-edit-panel"
        title="수정하기"
        beside={
          <StorageTitle
            storages={storages}
            storage={storage}
            onPick={
              saving || checking
                ? undefined
                : (id) => {
                    resetNotices();
                    setTargetId(id);
                  }
            }
          />
        }
        onBackHome={onCancel}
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
              <div className="edit-banners" ref={bannersRef}>
                {banners}
              </div>
              {pickButton}
            </div>
          </>
        )}
      </PanelFrame>

      {eviction !== null && (
        <EvictionDialog
          eviction={eviction}
          verb="저장"
          onCancel={() => setEviction(null)}
          onConfirm={() => {
            setEviction(null);
            void startSave();
          }}
        />
      )}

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
