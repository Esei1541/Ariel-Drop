import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ApiClientError,
  fetchDirectTransferTargets,
  sendDirectTransferWithProgress,
} from '../api/client';
import { DIRECT_PUSH_ASSETS } from '../assets/ariel';
import { desktop, isDesktopFile } from '../desktop/bridge';
import { useDesktopDrop } from '../desktop/useDesktop';
import { useDraftFiles } from '../hooks/useDraftFiles';
import { useHasFinePointer, useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { usePastedFiles } from '../hooks/usePastedFiles';
import { useSnsMedia } from '../hooks/useSnsMedia';
import { isPreviewableFile } from '../document/documentTypes';
import type { DirectTransferTargetDto, FileDto } from '../types/api';
import { formatBytes, withRo } from '../utils/format';
import { snsFilesOf, toUploadItems, type DraftSource } from '../utils/snsFiles';
import { EmptyFileBox } from './EmptyFileBox';
import { FileCard } from './FileCard';
import { FilePicker, type FilePickerHandle } from './FilePicker';
import { FileRail } from './FileRail';
import { deviceIconName, Icon } from './Icon';
import { LightboxModal, type LightboxFile } from './LightboxModal';
import type { DirectTransferPanelProps } from './panelTypes';
import { SnsLoadingBox } from './SnsLoadingBox';

const SWIPE_AXIS_LOCK_PX = 8;
const SWIPE_STEP_THRESHOLD_PX = 42;
const SWIPE_EDGE_DAMPING = 0.22;
const DEFAULT_FAILURE_MESSAGE = '네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.';

type DirectScreenStatus = 'compose' | 'success' | 'failed';

interface SwipeState {
  pointerId: number;
  startX: number;
  startY: number;
  dx: number;
  /** Turned into a horizontal swipe. A vertical move ends the swipe instead. */
  locked: boolean;
  /** Distance that changes the step. Grows with the PC layout. */
  threshold: number;
}

/** The PC layout grows by `--pc-scale` on large screens. Mobile has no scale. */
function layoutScale(element: Element): number {
  return Number.parseFloat(getComputedStyle(element).getPropertyValue('--pc-scale')) || 1;
}

function TopFullCloudSvg() {
  return (
    <svg
      aria-hidden="true"
      className="top-cloud-svg"
      viewBox="0 36 412 616"
      preserveAspectRatio="none"
      fill="none"
    >
      <defs>
        <linearGradient id="directTopCloudFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="76%" stopColor="#fffef9" />
          <stop offset="100%" stopColor="#fff8e8" />
        </linearGradient>
      </defs>
      <path
        d="M 0 0 L 412 0 L 412 598 Q 376 638, 334 612 Q 286 646, 232 616 Q 176 648, 124 614 Q 76 638, 38 604 Q 16 614, 0 590 Z"
        fill="url(#directTopCloudFill)"
      />
      <path
        d="M 0 590 Q 16 614, 38 604 Q 76 638, 124 614 Q 176 648, 232 616 Q 286 646, 334 612 Q 376 638, 412 598"
        stroke="rgba(206, 162, 78, 0.72)"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

function PcThoughtCloudSvg() {
  return (
    <svg
      aria-hidden="true"
      className="pc-cloud-svg"
      viewBox="0 0 1000 780"
      preserveAspectRatio="none"
      fill="none"
    >
      <defs>
        <linearGradient id="directPcCloudFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="74%" stopColor="#fffefa" />
          <stop offset="100%" stopColor="#fff7e6" />
        </linearGradient>
      </defs>
      <path
        d="M 76 48 Q 145 10, 240 32 Q 340 4, 455 28 Q 570 4, 685 28 Q 795 8, 886 38 Q 956 36, 962 118 Q 992 198, 966 292 Q 992 390, 964 486 Q 990 584, 948 666 Q 944 740, 856 738 Q 760 772, 654 744 Q 544 774, 434 744 Q 324 772, 222 742 Q 118 766, 64 700 Q 20 658, 38 562 Q 6 474, 38 384 Q 6 292, 40 202 Q 16 102, 76 48 Z"
        fill="url(#directPcCloudFill)"
        stroke="rgba(206, 162, 78, 0.68)"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DevicePickCard({
  device,
  selected,
  onPick,
}: {
  device: DirectTransferTargetDto;
  selected: boolean;
  onPick: () => void;
}) {
  const receiveMode = device.directReceiveEnabled ? '자동 수신 켜짐' : '알림으로 수신';
  return (
    <button
      type="button"
      className={`device-pick-card ${selected ? 'selected' : ''}`}
      data-testid={`direct-target-${device.id}`}
      data-swipe="true"
      aria-pressed={selected}
      onClick={onPick}
    >
      <span className="device-icon-tile">
        <Icon name={deviceIconName(device)} size={20} />
      </span>
      <span className="device-info">
        <span className="device-name block">{device.name}</span>
        <span className="device-sub block">
          {device.model ? `${device.model}, ${receiveMode}` : receiveMode}
        </span>
      </span>
      <span className="device-check-ring">{selected && <Icon name="check" size={14} />}</span>
    </button>
  );
}

export function DirectTransferPanel({
  onBackHome,
  onTriggerDialogue,
  onSendingChange,
  online = true,
  notice,
  onDraftChange,
  initialBundle = null,
  backLabel = '홈으로',
  incomingFiles,
  onConsumeIncomingFiles,
}: DirectTransferPanelProps) {
  const isMobile = useIsMobileViewport();
  const hasFinePointer = useHasFinePointer();
  const draft = useDraftFiles();
  const sns = useSnsMedia((job) => addFiles(snsFilesOf(job)));
  /** The device is chosen once all the files are there. */
  const { extracting } = sns;
  const [bundleFiles, setBundleFiles] = useState<FileDto[]>(() =>
    initialBundle ? [...initialBundle.files].sort((a, b) => a.sortOrder - b.sortOrder) : [],
  );
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2>(() => (initialBundle ? 2 : 1));
  const [status, setStatus] = useState<DirectScreenStatus>('compose');
  const [targets, setTargets] = useState<DirectTransferTargetDto[]>([]);
  const [targetsLoading, setTargetsLoading] = useState(true);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const [draggingDrop, setDraggingDrop] = useState(false);
  /** Horizontal offset of the step track while a swipe is in progress, otherwise null. */
  const [swipeOffset, setSwipeOffset] = useState<number | null>(null);

  const swipeRef = useRef<SwipeState | null>(null);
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

  useEffect(() => {
    if (!sending) return undefined;
    const confirmLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', confirmLeaving);
    onSendingChange?.(true);
    return () => {
      window.removeEventListener('beforeunload', confirmLeaving);
      onSendingChange?.(false);
    };
  }, [sending, onSendingChange]);

  const loadTargets = useCallback(async () => {
    setTargetsLoading(true);
    setTargetsError(null);
    try {
      const res = await fetchDirectTransferTargets();
      if (!mountedRef.current) return;
      setTargets(res.items);
      setSelectedDeviceId((prev) => {
        if (prev && res.items.some((device) => device.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setTargetsError(
        err instanceof ApiClientError ? err.message : '수신 가능한 기기 목록을 불러오지 못했습니다.',
      );
    } finally {
      if (mountedRef.current) setTargetsLoading(false);
    }
  }, []);

  // Load once on mount and refresh whenever entering the device step.
  const choosingDevice = status === 'compose' && step === 2;
  const targetLoadInitializedRef = useRef(false);
  useEffect(() => {
    if (!targetLoadInitializedRef.current) {
      targetLoadInitializedRef.current = true;
      void loadTargets();
      return;
    }
    if (choosingDevice) void loadTargets();
  }, [choosingDevice, loadTargets]);

  // Coming back online refreshes a list that is empty or failed, and the one of the compose screen.
  const wasOnlineRef = useRef(online);
  useEffect(() => {
    const wasOnline = wasOnlineRef.current;
    wasOnlineRef.current = online;
    if (wasOnline || !online) return;
    if (targetsError !== null || targets.length === 0 || status === 'compose') void loadTargets();
  }, [online, targets.length, targetsError, status, loadTargets]);

  const selectedDevice = targets.find((device) => device.id === selectedDeviceId) ?? null;
  const totalFileCount = bundleFiles.length + draft.items.length;
  const totalBytes =
    bundleFiles.reduce((sum, file) => sum + file.size, 0) + draft.totalBytes;
  const fileSummary = `보낼 파일 ${totalFileCount}개 (${formatBytes(totalBytes)})`;

  const hasActiveDraft = status !== 'success' && (totalFileCount > 0 || extracting);
  useEffect(() => {
    if (!hasActiveDraft) return undefined;
    onDraftChange?.(true);
    return () => onDraftChange?.(false);
  }, [hasActiveDraft, onDraftChange]);

  const lightboxFiles = useMemo<LightboxFile[]>(() => {
    const fromBundle: LightboxFile[] = bundleFiles
      .filter((file) => isPreviewableFile(file))
      .map((file) => ({
        ...file,
        id: `bundle:${file.id}`,
      }));
    const fromLocal: LightboxFile[] = draft.lightboxFiles.map((file) => ({
      ...file,
      id: `local:${file.id}`,
    }));
    return [...fromBundle, ...fromLocal];
  }, [bundleFiles, draft.lightboxFiles]);

  const previewIndex =
    previewKey === null ? -1 : lightboxFiles.findIndex((item) => item.id === previewKey);

  const removeBundleFile = (fileId: string) => {
    sns.clearError();
    const removedKey = `bundle:${fileId}`;
    if (previewKey === removedKey) {
      const idx = lightboxFiles.findIndex((item) => item.id === removedKey);
      const remaining = lightboxFiles.filter((item) => item.id !== removedKey);
      setPreviewKey(remaining[Math.min(Math.max(idx, 0), remaining.length - 1)]?.id ?? null);
    }
    setBundleFiles((prev) => prev.filter((file) => file.id !== fileId));
  };

  const removeLocalFile = (id: number) => {
    sns.clearError();
    const removedKey = `local:${id}`;
    if (previewKey === removedKey) {
      const idx = lightboxFiles.findIndex((item) => item.id === removedKey);
      const remaining = lightboxFiles.filter((item) => item.id !== removedKey);
      setPreviewKey(remaining[Math.min(Math.max(idx, 0), remaining.length - 1)]?.id ?? null);
    }
    draft.remove(id);
  };

  const clearAllFiles = () => {
    setBundleFiles([]);
    draft.clear();
    sns.clearError();
    setPreviewKey(null);
  };

  const addFiles = (files: DraftSource[]) => {
    if (files.length === 0) return;
    if (controllerRef.current || sending || status !== 'compose') {
      const desktopFiles = files.filter(isDesktopFile);
      if (desktopFiles.length > 0) void Promise.resolve(desktop.forgetFiles(desktopFiles)).catch(() => {});
      return;
    }
    draft.add(files);
  };

  usePastedFiles(
    !sending && status === 'compose',
    addFiles,
    () => [
      ...bundleFiles.map((file) => file.originalName),
      ...draft.items.map((item) => item.file.name),
    ],
    (url) => {
      setStep(1);
      sns.extract(url);
    },
  );

  const consumedIncomingRef = useRef<number | null>(null);
  useEffect(() => {
    if (!incomingFiles || sending) return;
    if (consumedIncomingRef.current === incomingFiles.id) return;
    consumedIncomingRef.current = incomingFiles.id;
    if (status !== 'compose') {
      setBundleFiles([]);
      draft.clear();
      setPreviewKey(null);
      setStatus('compose');
      setFailureMessage(null);
    }
    draft.add(incomingFiles.files);
    if (!extracting) setStep(2);
    onConsumeIncomingFiles?.(incomingFiles.id);
  }, [incomingFiles, sending, status, extracting, onConsumeIncomingFiles]);

  const startSend = async () => {
    if (controllerRef.current || extracting || totalFileCount === 0 || !selectedDevice) return;
    sns.clearError();
    const controller = new AbortController();
    controllerRef.current = controller;
    setSending(true);
    try {
      await sendDirectTransferWithProgress({
        targetDeviceId: selectedDevice.id,
        sourceBundleId: bundleFiles.length > 0 ? initialBundle?.id : undefined,
        sourceFileIds: bundleFiles.length > 0 ? bundleFiles.map((file) => file.id) : undefined,
        ...toUploadItems(
          draft.items.map((item) => item.file),
          bundleFiles.map((file) => file.id),
        ),
        signal: controller.signal,
      });
      if (!mountedRef.current) return;
      setStatus('success');
      onTriggerDialogue('uploadSuccess');
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError && err.code === 'UPLOAD_ABORTED') {
        setStatus('compose');
        setStep(2);
        return;
      }
      if (err instanceof ApiClientError && err.code === 'SNS_JOB_NOT_FOUND') {
        // Trying the same list again would fail in the same way.
        draft.removeExpiredSns();
        sns.showError(err.message);
        setStatus('compose');
        setStep(1);
        onTriggerDialogue('uploadFail');
        return;
      }
      setFailureMessage(err instanceof ApiClientError ? err.message : DEFAULT_FAILURE_MESSAGE);
      setStatus('failed');
      onTriggerDialogue('uploadFail');
    } finally {
      controllerRef.current = null;
      if (mountedRef.current) setSending(false);
    }
  };

  const cancelSend = () => controllerRef.current?.abort();

  const dropHandlers = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      if (!sending && status === 'compose') setDraggingDrop(true);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      setDraggingDrop(false);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      setDraggingDrop(false);
      addFiles(Array.from(event.dataTransfer.files));
    },
  };

  useDesktopDrop(
    (next) => setDraggingDrop(next && !sending && status === 'compose'),
    addFiles,
  );

  const handleSwipeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (swipeRef.current) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-file-rail="true"], button:not([data-swipe]), a, input')) return;
    swipeRef.current = {
      pointerId: event.pointerId ?? 0,
      startX: event.clientX,
      startY: event.clientY,
      dx: 0,
      locked: false,
      threshold: SWIPE_STEP_THRESHOLD_PX * layoutScale(event.currentTarget),
    };
  };

  const handleSwipeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const swipe = swipeRef.current;
    if (!swipe || swipe.pointerId !== (event.pointerId ?? 0)) return;
    const dx = event.clientX - swipe.startX;
    const dy = event.clientY - swipe.startY;
    if (!swipe.locked) {
      // The first axis to pass the limit decides between a swipe and scrolling the page.
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= SWIPE_AXIS_LOCK_PX) return;
      if (Math.abs(dy) >= Math.abs(dx)) {
        swipeRef.current = null;
        return;
      }
      swipe.locked = true;
      // Capturing here also keeps the click after the swipe away from the card under the pointer.
      if (typeof event.pointerId === 'number') {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }
    }
    swipe.dx = dx;
    const pastEdge = (step === 1 && dx > 0) || (step === 2 && dx < 0);
    setSwipeOffset(pastEdge ? dx * SWIPE_EDGE_DAMPING : dx);
  };

  const finishSwipeRef = useRef<(pointerId: number) => void>(() => {});
  finishSwipeRef.current = (pointerId) => {
    const swipe = swipeRef.current;
    if (!swipe || swipe.pointerId !== pointerId) return;
    swipeRef.current = null;
    setSwipeOffset(null);
    if (!swipe.locked) return;
    if (step === 1 && swipe.dx < -swipe.threshold && !extracting) setStep(2);
    else if (step === 2 && swipe.dx > swipe.threshold) setStep(1);
  };

  useEffect(() => {
    const onPointerEnd = (event: PointerEvent) => finishSwipeRef.current(event.pointerId ?? 0);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    return () => {
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
    };
  }, []);

  const openPicker = () => pickerRef.current?.open();

  const renderDirectRail = (editable: boolean) => (
    <FileRail testId="direct-file-rail" itemCount={totalFileCount}>
      {bundleFiles.map((file) => {
        const canPreview = isPreviewableFile(file);
        return (
          <FileCard
            key={`bundle:${file.id}`}
            id={file.id}
            testIdPrefix="direct-bundle-"
            name={file.originalName}
            size={file.size}
            mimeType={file.mimeType}
            thumbnailUrl={file.thumbnailUrl}
            durationSec={file.durationSec}
            onPreview={canPreview ? () => setPreviewKey(`bundle:${file.id}`) : undefined}
            action={
              editable && (
                <button
                  type="button"
                  className="remove-circle"
                  data-rail-no-drag="true"
                  data-testid={`direct-remove-bundle-btn-${file.id}`}
                  aria-label={`${file.originalName} 제거`}
                  title="목록에서 제거"
                  onClick={() => removeBundleFile(file.id)}
                >
                  <Icon name="x" size={13} />
                </button>
              )
            }
          />
        );
      })}
      {draft.items.map(({ id, file, previewUrl, isImage, isVideo, documentKind, durationSec }) => (
        <FileCard
          key={`local:${id}`}
          id={id}
          testIdPrefix="direct-"
          name={file.name}
          size={file.size}
          mimeType={file.type || 'application/octet-stream'}
          thumbnailUrl={previewUrl}
          durationSec={durationSec}
          onPreview={isImage || isVideo || documentKind ? () => setPreviewKey(`local:${id}`) : undefined}
          action={
            editable && (
              <button
                type="button"
                className="remove-circle"
                data-rail-no-drag="true"
                data-testid={`direct-remove-btn-${id}`}
                aria-label={`${file.name} 제거`}
                title="목록에서 제거"
                onClick={() => removeLocalFile(id)}
              >
                <Icon name="x" size={13} />
              </button>
            )
          }
        />
      ))}
    </FileRail>
  );

  const fileStep = (
    <div className="slide-page">
      {sns.error !== null && (
        <div role="alert" className="notice-banner rose sns-notice" data-testid="sns-error-banner">
          {sns.error}
        </div>
      )}
      <div className="slide-page-center">
        <h2 className="direct-result-title">어떤 파일을 보낼까요?</h2>
        {totalFileCount === 0 && extracting ? (
          <SnsLoadingBox onCancel={sns.cancel} />
        ) : totalFileCount === 0 ? (
          <EmptyFileBox
            testId="direct-empty-dropzone"
            text={
              isMobile && !hasFinePointer
                ? '선택한 파일이 여기에 표시됩니다'
                : '여기를 클릭해 보낼 파일을 선택하세요'
            }
            onPick={openPicker}
          />
        ) : (
          <div data-testid="direct-file-list">
            <div className="meta-row">
              <div className="meta-left">
                <span>{totalFileCount}개</span>
                <span>{formatBytes(totalBytes)}</span>
              </div>
              <button
                type="button"
                className="clear-link"
                data-testid="direct-clear-btn"
                onClick={clearAllFiles}
              >
                전체 비우기
              </button>
            </div>
            {renderDirectRail(true)}
          </div>
        )}
        {totalFileCount > 0 && extracting && <SnsLoadingBox compact onCancel={sns.cancel} />}
        <button
          type="button"
          className="ariel-btn pearl w-full"
          data-testid="direct-pick-files-btn"
          disabled={extracting}
          onClick={openPicker}
        >
          파일 선택
        </button>
      </div>
      <div className="direct-step-footer end">
        <button
          type="button"
          className="nav-arrow-btn primary"
          data-testid="direct-next-step-btn"
          disabled={extracting}
          onClick={() => setStep(2)}
        >
          <span>보낼 곳 선택하기</span>
          <span className="arrow-circle gold">
            <Icon name="arrowRight" size={18} />
          </span>
        </button>
      </div>
    </div>
  );

  const deviceArea =
    notice ??
    (targets.length > 0 ? (
      <div className="device-list pickable" data-testid="direct-device-list">
        {targets.map((device) => (
          <DevicePickCard
            key={device.id}
            device={device}
            selected={device.id === selectedDeviceId}
            onPick={() => setSelectedDeviceId(device.id)}
          />
        ))}
      </div>
    ) : targetsLoading ? (
      <div
        role="status"
        className="empty-dashed-box"
        style={{ cursor: 'default' }}
        data-testid="direct-devices-loading"
      >
        <div aria-hidden="true" className="direct-spinner device-load-spinner" />
        <div className="empty-dashed-label">
          {isMobile ? '전송할 수 있는 기기를 불러오는 중...' : '승인된 기기를 불러오는 중'}
        </div>
      </div>
    ) : targetsError !== null ? (
      <div role="alert" className="notice-banner rose">
        {targetsError}
      </div>
    ) : (
      <EmptyFileBox
        icon="smartphone"
        testId="direct-no-devices"
        text="전송할 수 있는 승인된 기기가 없어요."
      />
    ));

  const deviceStep = (
    <div className="slide-page">
      <div className="slide-page-center">
        <h2 className="direct-result-title">어디로 보낼까요?</h2>
        {deviceArea}
        <div className="direct-summary">{fileSummary}</div>
      </div>
      <div className="direct-step-footer">
        <button
          type="button"
          className="nav-arrow-btn"
          data-testid="direct-prev-step-btn"
          onClick={() => setStep(1)}
        >
          <span className="arrow-circle pearl">
            <Icon name="arrowLeft" size={17} />
          </span>
          <span>파일 선택</span>
        </button>
        <button
          type="button"
          className="ariel-btn royal direct-send"
          data-testid="direct-send-btn"
          disabled={totalFileCount === 0 || extracting || (!selectedDevice && !targetsLoading)}
          onClick={() => void startSend()}
        >
          <Icon name="send" size={15} />
          <span>전송</span>
        </button>
      </div>
    </div>
  );

  const successView = (
    <div className="direct-result" data-testid="direct-success-view">
      <div className="slide-page-center">
        <h2 className="direct-result-title" data-testid="direct-success-title">
          {withRo(selectedDevice?.name ?? '기기')} 파일을 보냈어요.
        </h2>
        <div>
          <div className="meta-row">
            <div className="meta-left">
              <span>{totalFileCount}개</span>
              <span>{formatBytes(totalBytes)}</span>
            </div>
            <span className="direct-sent-label">전송 완료</span>
          </div>
          {renderDirectRail(false)}
        </div>
      </div>
      <div className="direct-step-footer center">
        <button
          type="button"
          className="ariel-btn royal direct-confirm"
          data-testid="direct-success-confirm-btn"
          onClick={onBackHome}
        >
          확인
        </button>
      </div>
    </div>
  );

  const failedView = (
    <div className="direct-result" data-testid="direct-failed-view">
      <div className="slide-page-center">
        <h2 className="direct-result-title" data-testid="direct-failed-title">
          전송 요청이 실패했어요...
        </h2>
        <div className="direct-failed-card">
          <div className="flex items-center gap-[10px]">
            <div className="direct-failed-icon">
              <Icon
                name={selectedDevice ? deviceIconName(selectedDevice) : 'smartphone'}
                size={18}
              />
            </div>
            <div className="min-w-0">
              <div className="direct-failed-name">{selectedDevice?.name ?? '선택한 기기'}</div>
              <div className="direct-failed-sub">{fileSummary}</div>
            </div>
          </div>
          <div role="alert" className="direct-failed-reason">
            {failureMessage ?? DEFAULT_FAILURE_MESSAGE}
          </div>
        </div>
      </div>
      <div className="direct-step-footer">
        <button
          type="button"
          className="nav-arrow-btn"
          data-testid="direct-failed-back-devices-btn"
          onClick={() => {
            setStatus('compose');
            setStep(2);
          }}
        >
          <span className="arrow-circle pearl">
            <Icon name="arrowLeft" size={17} />
          </span>
          <span>기기 선택</span>
        </button>
        <button
          type="button"
          className="ariel-btn royal direct-retry"
          data-testid="direct-retry-btn"
          onClick={() => void startSend()}
        >
          <Icon name="rotateCw" size={15} />
          <span>재시도</span>
        </button>
      </div>
    </div>
  );

  const sendingView = (
    <div className="direct-sending" data-testid="direct-sending-view">
      <div aria-hidden="true" className="direct-spinner" />
      <div role="status" className="direct-sending-text">
        전송 중이에요...
      </div>
      <button
        type="button"
        className="ariel-btn pearl"
        data-testid="direct-cancel-btn"
        onClick={cancelSend}
      >
        취소
      </button>
    </div>
  );

  const cloudBody =
    sending ? (
      sendingView
    ) : status === 'success' ? (
      successView
    ) : status === 'failed' ? (
      failedView
    ) : (
      <div
        className={`slide-viewport ${swipeOffset !== null ? 'swiping' : ''}`}
        data-testid="direct-swipe-viewport"
        onPointerDown={handleSwipeStart}
        onPointerMove={handleSwipeMove}
      >
        <div
          className={`slide-track step-${step} ${swipeOffset !== null ? 'no-transition' : ''}`}
          data-testid="direct-slide-track"
          style={
            swipeOffset !== null
              ? { transform: `translateX(calc(${step === 1 ? 0 : -50}% + ${swipeOffset}px))` }
              : undefined
          }
        >
          {fileStep}
          {deviceStep}
        </div>
      </div>
    );

  const stepDots = status === 'compose' && !sending && (
    <div className="step-dots">
      {([1, 2] as const).map((target) => (
        <button
          key={target}
          type="button"
          className={`step-dot ${step === target ? 'active' : ''}`}
          aria-label={target === 1 ? '1단계 파일 선택' : '2단계 기기 선택'}
          disabled={target === 2 && extracting}
          onClick={() => setStep(target)}
        />
      ))}
    </div>
  );

  /** Ariel keeps thinking while a transfer runs, also when it retries a failed one. */
  const mood = sending ? 'compose' : status;

  const handText = (
    <>
      전송마법
      <br />
      구상중...
    </>
  );
  const dropClass = draggingDrop ? 'dragging' : '';

  return (
    <>
      <FilePicker
        ref={pickerRef}
        testIdPrefix="direct-"
        disabled={sending || status !== 'compose'}
        onFiles={addFiles}
      />

      {isMobile ? (
        <section
          className={`contents ${dropClass}`}
          data-testid="direct-panel-mobile"
          {...dropHandlers}
        >
          <div className="top-cloud-layer">
            <TopFullCloudSvg />
            <div className="top-cloud-inner">
              <div className="direct-top-row">
                <div className="direct-top-left">
                  <button
                    type="button"
                    className="direct-back-btn"
                    data-testid="direct-back-home-btn"
                    disabled={sending}
                    aria-label={backLabel}
                    onClick={onBackHome}
                  >
                    <Icon name="arrowLeft" size={20} />
                  </button>
                  <h1 className="direct-nav-title">직접 전송</h1>
                </div>
                {stepDots}
              </div>
              {cloudBody}
            </div>
          </div>
          {mood !== 'failed' && (
            <div aria-hidden="true" className="thought-dots">
              <span className="d1" />
              <span className="d2" />
              <span className="d3" />
            </div>
          )}
          {mood === 'compose' && <div className="direct-hand-text">{handText}</div>}
          <img
            className="direct-char-img"
            src={DIRECT_PUSH_ASSETS.mobile[mood]}
            alt="아리엘 직접 전송"
            data-testid="direct-char-mobile"
            data-status={mood}
            draggable={false}
          />
        </section>
      ) : (
        <section
          className={`pc-direct-stage ${dropClass}`}
          data-testid="direct-panel-pc"
          {...dropHandlers}
        >
          <div className="pc-direct-char-col">
            <div className="pc-direct-char-wrap">
              {mood === 'compose' && <div className="pc-direct-hand-text">{handText}</div>}
              <img
                className="pc-direct-char-img"
                src={DIRECT_PUSH_ASSETS.desktop[mood]}
                alt="아리엘 직접 전송"
                data-testid="direct-char-pc"
                data-status={mood}
                draggable={false}
              />
            </div>
          </div>
          <div className="pc-cloud-col">
            <div className="pc-cloud-shell">
              <div aria-hidden="true" className="pc-thought-dots">
                <span className="pd1" />
                <span className="pd2" />
                <span className="pd3" />
              </div>
              <PcThoughtCloudSvg />
              <div className="pc-cloud-inner">
                <div className="pc-panel-head">
                  <div className="pc-panel-title-row">
                    <button
                      type="button"
                      className="icon-btn-frameless"
                      data-testid="direct-pc-back-home-btn"
                      disabled={sending}
                      aria-label={backLabel}
                      onClick={onBackHome}
                    >
                      <Icon name="arrowLeft" size={20} />
                    </button>
                    <h1 className="pc-panel-title">직접 전송</h1>
                  </div>
                  {stepDots}
                </div>
                {cloudBody}
              </div>
            </div>
          </div>
        </section>
      )}

      {previewIndex >= 0 && (
        <LightboxModal
          files={lightboxFiles}
          initialIndex={previewIndex}
          onClose={() => setPreviewKey(null)}
          readOnly={sending || status !== 'compose'}
          onRemoveFile={(file) => {
            if (file.id.startsWith('bundle:')) {
              removeBundleFile(file.id.slice('bundle:'.length));
            } else if (file.id.startsWith('local:')) {
              removeLocalFile(Number(file.id.slice('local:'.length)));
            }
          }}
        />
      )}
    </>
  );
}
