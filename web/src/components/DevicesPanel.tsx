import { useEffect, useRef, useState } from 'react';
import { ApiClientError, approveDevice, deleteDevice, revokeDevice } from '../api/client';
import type { DeviceStatus, PublicDeviceDto } from '../types/api';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { formatDateTime, formatShortFingerprint } from '../utils/format';
import { deviceIconName, Icon } from './Icon';
import { ListCenter } from './ListCenter';
import { PanelFrame } from './PanelFrame';
import type { DevicesPanelProps } from './panelTypes';
import { TabSlide } from './TabSlide';

type DeviceFilter = 'ALL' | DeviceStatus;

const FILTERS: { key: DeviceFilter; label: string }[] = [
  { key: 'ALL', label: '전체' },
  { key: 'PENDING', label: '대기' },
  { key: 'APPROVED', label: '승인' },
  { key: 'REVOKED', label: '차단' },
];

interface DeviceCardProps {
  device: PublicDeviceDto;
  busy: boolean;
  error: string | null;
  onApprove: () => void;
  onRevoke: () => void;
  onDelete: () => void;
}

function DeviceCard({ device, busy, error, onApprove, onRevoke, onDelete }: DeviceCardProps) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const { id, name, model, status } = device;
  const canDelete = status !== 'APPROVED';

  const stateText =
    status === 'PENDING'
      ? '승인 요청 중'
      : status === 'REVOKED'
        ? '차단됨'
        : device.directReceiveEnabled
          ? '자동 수신 켜짐'
          : '알림으로 수신';
  const subText = model ? `${model}, ${stateText}` : stateText;

  const metaLine = (
    <div className="device-meta-line">
      <span className="mono" title={device.fingerprint}>
        {formatShortFingerprint(device.fingerprint)}
      </span>
      <span>등록 {formatDateTime(device.createdAt)}</span>
      {device.lastUsedAt !== null && <span>최근 사용 {formatDateTime(device.lastUsedAt)}</span>}
    </div>
  );

  const actions = !(confirmingDelete && canDelete) && (
    <div className="manage-actions">
      {status !== 'APPROVED' && (
        <button
          type="button"
          className={`ariel-btn ${status === 'PENDING' ? 'royal' : 'pearl'}`}
          data-testid={`device-approve-btn-${id}`}
          disabled={busy}
          onClick={onApprove}
        >
          {status === 'PENDING' ? '승인' : '재승인'}
        </button>
      )}
      {status !== 'REVOKED' && (
        <button
          type="button"
          className="ariel-btn danger"
          data-testid={`device-revoke-btn-${id}`}
          disabled={busy}
          onClick={onRevoke}
        >
          차단
        </button>
      )}
      {canDelete && (
        <button
          type="button"
          className="icon-btn-frameless delete"
          data-testid={`device-delete-btn-${id}`}
          aria-label="기기 삭제"
          title="삭제"
          disabled={busy}
          onClick={() => setConfirmingDelete(true)}
        >
          <Icon name="trash" size={17} />
        </button>
      )}
    </div>
  );

  const footer = (
    <>
      {confirmingDelete && canDelete && (
        <div className="inline-confirm-bar in-device">
          <span className="inline-confirm-text">이 기기를 삭제할까요?</span>
          <div className="inline-confirm-actions">
            <button
              type="button"
              className="ariel-btn pearl"
              data-testid={`device-delete-cancel-btn-${id}`}
              disabled={busy}
              onClick={() => setConfirmingDelete(false)}
            >
              취소
            </button>
            <button
              type="button"
              className="ariel-btn danger"
              data-testid={`device-delete-confirm-btn-${id}`}
              disabled={busy}
              onClick={onDelete}
            >
              삭제 확인
            </button>
          </div>
        </div>
      )}
      {error !== null && (
        <div role="alert" className="notice-banner rose mt-[10px]">
          {error}
        </div>
      )}
    </>
  );

  if (status === 'PENDING') {
    return (
      <article className="inner-card pending-card" data-testid={`device-card-${id}`}>
        <div className="flex items-center justify-between gap-[10px]">
          <div className="pending-info">
            <div className="pending-kicker">PENDING APPROVAL</div>
            <h2 className="pending-name">{name}</h2>
            <div className="pending-sub">{subText}</div>
            {metaLine}
          </div>
          {actions}
        </div>
        {footer}
      </article>
    );
  }

  return (
    <article
      className={`device-pick-card manage-device-card ${status === 'REVOKED' ? 'revoked' : ''}`}
      data-testid={`device-card-${id}`}
    >
      <div className="flex items-center gap-3">
        <div className="device-icon-tile">
          <Icon name={deviceIconName(device)} size={20} />
        </div>
        <div className="device-info">
          <h2 className="device-name">{name}</h2>
          <div className="device-sub">{subText}</div>
          {metaLine}
        </div>
        {actions}
      </div>
      {footer}
    </article>
  );
}

export function DevicesPanel({
  devices,
  loading,
  errorMessage,
  onBackHome,
  onTriggerDialogue,
  onRefresh,
  onDeviceUpdated,
  onDeviceDeleted,
}: DevicesPanelProps) {
  const isMobile = useIsMobileViewport();
  const [filter, setFilter] = useState<DeviceFilter>('ALL');
  // Request state lives in the panel, as a device has a card on more than one page.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const inFlightRef = useRef(new Set<string>());
  const devicesRef = useRef(devices);

  useEffect(() => {
    devicesRef.current = devices;
  }, [devices]);

  const runAction = async (id: string, fallbackMessage: string, action: () => Promise<void>) => {
    if (inFlightRef.current.has(id)) return;
    inFlightRef.current.add(id);
    setBusyIds(new Set(inFlightRef.current));
    setErrors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      await action();
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : fallbackMessage;
      setErrors((prev) => ({ ...prev, [id]: message }));
    } finally {
      inFlightRef.current.delete(id);
      setBusyIds(new Set(inFlightRef.current));
    }
  };

  const handleApprove = (id: string) =>
    void runAction(id, '기기를 승인하지 못했습니다.', async () => {
      const res = await approveDevice(id);
      onDeviceUpdated(res.device);
      onTriggerDialogue('approveDevice');
    });

  const handleRevoke = (id: string) =>
    void runAction(id, '기기를 차단하지 못했습니다.', async () => {
      const res = await revokeDevice(id);
      onDeviceUpdated(res.device);
      onTriggerDialogue('revokeDevice');
    });

  const handleDelete = (id: string) =>
    void runAction(id, '기기를 삭제하지 못했습니다.', async () => {
      await deleteDevice(id);
      const hasPending = devicesRef.current.some(
        (device) => device.id !== id && device.status === 'PENDING',
      );
      onDeviceDeleted(id);
      onTriggerDialogue(hasPending ? 'pendingDevice' : 'devicesIdle');
    });

  const counts: Record<DeviceFilter, number> = {
    ALL: devices.length,
    PENDING: 0,
    APPROVED: 0,
    REVOKED: 0,
  };
  for (const device of devices) counts[device.status] += 1;

  const renderPage = (key: DeviceFilter) => {
    const visibleDevices =
      key === 'ALL' ? devices : devices.filter((device) => device.status === key);
    const banner = errorMessage !== null && (
      <div role="alert" className="notice-banner rose">
        {errorMessage}
      </div>
    );
    if (visibleDevices.length > 0) {
      return (
        <>
          {banner}
          <div className="device-list">
            {visibleDevices.map((device) => (
              <DeviceCard
                // Remount on status change so a stale delete confirmation never carries over.
                key={`${device.id}:${device.status}`}
                device={device}
                busy={busyIds.has(device.id)}
                error={errors[device.id] ?? null}
                onApprove={() => handleApprove(device.id)}
                onRevoke={() => handleRevoke(device.id)}
                onDelete={() => handleDelete(device.id)}
              />
            ))}
          </div>
        </>
      );
    }
    const center =
      loading && devices.length === 0 ? (
        <ListCenter loading title="기기 목록을 불러오는 중이에요..." />
      ) : (
        (errorMessage === null || devices.length > 0) && (
          <ListCenter
            title={devices.length === 0 ? '등록된 기기가 없습니다.' : '해당하는 기기가 없습니다.'}
          />
        )
      );
    // Alone it takes the whole page, and below a banner the space that is left.
    return banner && center ? (
      <>
        {banner}
        <div className="device-list">{center}</div>
      </>
    ) : (
      banner || center
    );
  };

  return (
    <PanelFrame
      testId="devices-panel"
      title="기기 관리"
      onBackHome={onBackHome}
      onRefresh={() => void onRefresh()}
      refreshing={loading}
      beforeScroll={
        <div role="tablist" aria-label="기기 상태" className="filter-tabs devices-tabs">
          {FILTERS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              className={`filter-tab ${filter === key ? 'active' : ''}`}
              onClick={() => setFilter(key)}
            >
              <span>{label}</span>
              <span className="count">{counts[key]}</span>
            </button>
          ))}
        </div>
      }
      slideBody={
        <TabSlide
          activeIndex={FILTERS.findIndex(({ key }) => key === filter)}
          onPick={(index) => setFilter(FILTERS[index]!.key)}
          scrollClass={isMobile ? 'inner-scroll' : 'pc-panel-scroll tight'}
          pages={FILTERS.map(({ key }) => ({ key, content: renderPage(key) }))}
        />
      }
    />
  );
}
