import { Ban, Check, Smartphone, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiClientError, approveDevice, deleteDevice, revokeDevice } from '../api/client';
import type { DeviceStatus, PublicDeviceDto } from '../types/api';
import { formatDateTime, formatShortFingerprint } from '../utils/format';
import { PanelHeader } from './PanelHeader';
import type { DevicesPanelProps } from './panelTypes';

type DeviceFilter = 'ALL' | DeviceStatus;

const FILTERS: { key: DeviceFilter; label: string }[] = [
  { key: 'ALL', label: '전체' },
  { key: 'PENDING', label: '대기' },
  { key: 'APPROVED', label: '승인' },
  { key: 'REVOKED', label: '차단' },
];

const STATUS_BADGES: Record<DeviceStatus, { label: string; className: string }> = {
  PENDING: {
    label: '승인 대기',
    className: 'border-[#E5C16D] bg-[#FFF4D6] text-[#8A5A0B]',
  },
  APPROVED: {
    label: '승인됨',
    className: 'border-[#C9CFA9] bg-[#F5F5E8] text-[#66703C]',
  },
  REVOKED: {
    label: '차단됨',
    className: 'border-[#D64E6D]/40 bg-[#FFF1F4] text-[#C83E5D]',
  },
};

const BUTTON_BASE =
  'inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50';
const ROYAL_BUTTON = `ariel-tile-royal ${BUTTON_BASE}`;
const CHAMPAGNE_BUTTON = `ariel-tile-champagne ${BUTTON_BASE}`;
const ROSE_BUTTON = `${BUTTON_BASE} border border-[#D64E6D]/35 bg-[#FFF1F4] text-[#C83E5D] hover:border-[#D64E6D]`;
const ROSE_SOLID_BUTTON = `${BUTTON_BASE} bg-[#C83E5D] text-white hover:bg-[#D64E6D]`;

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
  const badge = STATUS_BADGES[device.status];

  return (
    <article data-testid={`device-card-${device.id}`} className="ariel-card rounded-2xl p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FBF6EC]">
          <Smartphone className="h-5 w-5 text-[#9E6D17]" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="m-0 break-words text-sm font-bold text-[#2E232B]">{device.name}</h3>
          {device.model && (
            <div className="mt-0.5 break-words text-xs text-[#6F5F6B]">{device.model}</div>
          )}
        </div>
        <span
          className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-bold ${badge.className}`}
        >
          {badge.label}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-[#948590]">
        <span className="font-mono" title={device.fingerprint}>
          {formatShortFingerprint(device.fingerprint)}
        </span>
        <span>등록 {formatDateTime(device.createdAt)}</span>
        {device.lastUsedAt !== null && <span>최근 사용 {formatDateTime(device.lastUsedAt)}</span>}
        {device.status === 'APPROVED' && (
          <span
            data-testid={`device-direct-badge-${device.id}`}
            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
              device.directReceiveEnabled
                ? 'border-[#C9CFA9] bg-[#F5F5E8] text-[#5B6830]'
                : 'border-[rgba(206,162,78,0.4)] bg-[#FFF8E7] text-[#8A5E14]'
            }`}
          >
            {device.directReceiveEnabled ? '자동 수신 켜짐' : '알림으로 수신'}
          </span>
        )}
      </div>

      {confirmingDelete && device.status !== 'APPROVED' ? (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 rounded-xl bg-[#FFF1F4] px-3 py-2">
          <span className="mr-auto text-xs font-semibold text-[#C83E5D]">
            이 기기를 삭제할까요?
          </span>
          <button
            type="button"
            data-testid={`device-delete-cancel-btn-${device.id}`}
            onClick={() => setConfirmingDelete(false)}
            disabled={busy}
            className={CHAMPAGNE_BUTTON}
          >
            취소
          </button>
          <button
            type="button"
            data-testid={`device-delete-confirm-btn-${device.id}`}
            onClick={onDelete}
            disabled={busy}
            className={ROSE_SOLID_BUTTON}
          >
            삭제 확인
          </button>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {device.status === 'PENDING' && (
            <button
              type="button"
              data-testid={`device-approve-btn-${device.id}`}
              onClick={onApprove}
              disabled={busy}
              className={ROYAL_BUTTON}
            >
              <Check className="h-4 w-4" />
              <span>승인</span>
            </button>
          )}
          {device.status === 'REVOKED' && (
            <button
              type="button"
              data-testid={`device-approve-btn-${device.id}`}
              onClick={onApprove}
              disabled={busy}
              className={CHAMPAGNE_BUTTON}
            >
              <Check className="h-4 w-4 text-[#9E6D17]" />
              <span>재승인</span>
            </button>
          )}
          {device.status !== 'REVOKED' && (
            <button
              type="button"
              data-testid={`device-revoke-btn-${device.id}`}
              onClick={onRevoke}
              disabled={busy}
              className={ROSE_BUTTON}
            >
              <Ban className="h-4 w-4" />
              <span>차단</span>
            </button>
          )}
          {device.status !== 'APPROVED' && (
            <button
              type="button"
              data-testid={`device-delete-btn-${device.id}`}
              onClick={() => setConfirmingDelete(true)}
              disabled={busy}
              className={ROSE_BUTTON}
            >
              <Trash2 className="h-4 w-4" />
              <span>삭제</span>
            </button>
          )}
        </div>
      )}

      {error !== null && (
        <p role="alert" className="m-0 mt-2 text-xs font-semibold text-[#C83E5D]">
          {error}
        </p>
      )}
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
  const [filter, setFilter] = useState<DeviceFilter>('ALL');
  // Request state lives in the panel so it survives cards unmounting on a filter change.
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

  const visibleDevices =
    filter === 'ALL' ? devices : devices.filter((device) => device.status === filter);

  return (
    <section
      data-testid="devices-panel"
      className="ariel-panel flex flex-col gap-4 rounded-[28px] p-5 md:min-h-[520px] lg:p-7"
    >
      <PanelHeader
        title="기기 관리"
        onBackHome={onBackHome}
        onRefresh={() => void onRefresh()}
        refreshing={loading}
      />

      <div role="tablist" className="grid grid-cols-4 gap-1.5">
        {FILTERS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            onClick={() => setFilter(key)}
            className={`flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-1 text-xs font-semibold transition-colors ${
              filter === key
                ? 'border-[#C6902C] bg-[#FFF8E7] text-[#7D5714]'
                : 'border-[rgba(206,162,78,0.28)] bg-white text-[#6F5F6B] hover:bg-[#FFFBF2]'
            }`}
          >
            <span>{label}</span>
            <span className="tabular-nums">{counts[key]}</span>
          </button>
        ))}
      </div>

      {errorMessage !== null && (
        <div
          role="alert"
          className="rounded-xl border border-[#D64E6D]/40 bg-[#FFF1F4] px-3 py-2.5 text-xs font-semibold text-[#C83E5D]"
        >
          {errorMessage}
        </div>
      )}

      {visibleDevices.length === 0 ? (
        loading && devices.length === 0 ? (
          <div role="status" className="py-12 text-center text-sm text-[#948590]">
            불러오는 중
          </div>
        ) : (
          (errorMessage === null || devices.length > 0) && (
            <div className="ariel-card rounded-2xl px-4 py-10 text-center text-sm text-[#948590]">
              {devices.length === 0 ? '등록된 기기가 없습니다.' : '해당하는 기기가 없습니다.'}
            </div>
          )
        )
      ) : (
        <div className="flex flex-col gap-3">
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
      )}
    </section>
  );
}
