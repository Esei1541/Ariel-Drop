import { desktop, isDesktop, type DesktopError, type DesktopFile } from '../desktop/bridge';
import type {
  ApiErrorBody,
  BundleListResponse,
  CreateDirectTransferResponse,
  DeleteBundleResponse,
  DeleteDeviceResponse,
  DeviceActionResponse,
  DeviceListResponse,
  DirectTransferStorageStats,
  DirectTransferTargetListResponse,
  StorageStats,
  UploadBundleResponse,
} from '../types/api';

export class ApiClientError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface UploadProgress {
  loaded: number;
  total: number;
  percent: number;
}

const DEFAULT_ERROR_MESSAGES: Record<string, string> = {
  BUNDLE_EXCEEDS_MAX_STORAGE: '전체 저장 용량 상한을 초과해 업로드할 수 없습니다.',
  EMPTY_BUNDLE: '최소 한 개 이상의 파일을 선택해 주세요.',
  TITLE_TOO_LONG: '제목은 200자 이하로 입력해 주세요.',
  MEMO_TOO_LONG: '메모는 4000자 이하로 입력해 주세요.',
  BUNDLE_NOT_FOUND: '묶음을 찾을 수 없습니다.',
  FILE_NOT_FOUND: '파일을 찾을 수 없습니다.',
  DEVICE_NOT_FOUND: '기기를 찾을 수 없습니다.',
  DIRECT_TRANSFER_STORAGE_EXCEEDED:
    '직접 전송 임시 저장 공간(10GB)이 부족해 전송할 수 없습니다.',
  TARGET_DEVICE_NOT_FOUND: '선택한 기기를 찾을 수 없습니다.',
  TARGET_DEVICE_NOT_APPROVED: '승인된 기기로만 직접 전송할 수 있습니다.',
  CANNOT_SEND_TO_SELF: '같은 기기로는 직접 전송할 수 없습니다.',
  EMPTY_TRANSFER: '보낼 파일을 한 개 이상 선택해 주세요.',
  MISSING_TARGET_DEVICE: '보낼 기기를 선택해 주세요.',
  INCOMPLETE_UPLOAD: '업로드 전송이 중간에 끊어졌습니다.',
  REQUEST_ERROR: '요청 처리 중 오류가 발생했습니다.',
};

function resolveErrorMessage(code: string, fallback: string): string {
  return DEFAULT_ERROR_MESSAGES[code] ?? fallback;
}

/** Waits for a command of the desktop app and turns its failure into the error the screens know. */
async function fromDesktop<T>(answer: Promise<T>, networkMessage?: string): Promise<T> {
  try {
    return await answer;
  } catch (err) {
    const { status, code, message } = err as DesktopError;
    throw new ApiClientError(
      status,
      code,
      code === 'NETWORK_ERROR' && networkMessage
        ? networkMessage
        : resolveErrorMessage(code, message),
    );
  }
}

/** Progress callback in the form the desktop app reports it. */
function desktopProgress(onProgress?: (progress: UploadProgress) => void) {
  return (loaded: number, total: number) =>
    onProgress?.({
      loaded,
      total,
      percent: total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0,
    });
}

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  if (isDesktop) return fromDesktop(desktop.request<T>(init?.method ?? 'GET', input));
  const response = await fetch(input, init);
  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errBody = parsed as ApiErrorBody | null;
    const code = errBody?.error?.code ?? `HTTP_${response.status}`;
    const rawMessage = errBody?.error?.message ?? `요청에 실패했습니다 (${response.status})`;
    throw new ApiClientError(
      response.status,
      code,
      resolveErrorMessage(code, rawMessage),
      errBody?.error?.details,
    );
  }

  return parsed as T;
}

export function fetchStorageStats(signal?: AbortSignal): Promise<StorageStats> {
  return requestJson<StorageStats>('/api/v1/storage', { signal });
}

export function fetchBundles(
  params: { limit?: number; offset?: number } = {},
  signal?: AbortSignal,
): Promise<BundleListResponse> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.offset !== undefined) search.set('offset', String(params.offset));
  const query = search.toString();
  return requestJson<BundleListResponse>(`/api/v1/bundles${query ? `?${query}` : ''}`, { signal });
}

export function deleteBundle(bundleId: string): Promise<DeleteBundleResponse> {
  return requestJson<DeleteBundleResponse>(`/api/v1/bundles/${encodeURIComponent(bundleId)}`, {
    method: 'DELETE',
  });
}

export function fetchDevices(signal?: AbortSignal): Promise<DeviceListResponse> {
  return requestJson<DeviceListResponse>('/api/v1/admin/devices', { signal });
}

export function approveDevice(deviceId: string): Promise<DeviceActionResponse> {
  return requestJson<DeviceActionResponse>(
    `/api/v1/admin/devices/${encodeURIComponent(deviceId)}/approve`,
    { method: 'POST' },
  );
}

export function revokeDevice(deviceId: string): Promise<DeviceActionResponse> {
  return requestJson<DeviceActionResponse>(
    `/api/v1/admin/devices/${encodeURIComponent(deviceId)}/revoke`,
    { method: 'POST' },
  );
}

export function deleteDevice(deviceId: string): Promise<DeleteDeviceResponse> {
  return requestJson<DeleteDeviceResponse>(
    `/api/v1/admin/devices/${encodeURIComponent(deviceId)}`,
    { method: 'DELETE' },
  );
}

export function fetchDirectTransferTargets(
  signal?: AbortSignal,
): Promise<DirectTransferTargetListResponse> {
  return requestJson<DirectTransferTargetListResponse>('/api/v1/direct-transfers/targets', {
    signal,
  });
}

export function fetchDirectTransferStorage(
  signal?: AbortSignal,
): Promise<DirectTransferStorageStats> {
  return requestJson<DirectTransferStorageStats>('/api/v1/direct-transfers/storage', { signal });
}

export function sendDirectTransferWithProgress(input: {
  targetDeviceId: string;
  files: (File | DesktopFile)[];
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
}): Promise<CreateDirectTransferResponse> {
  return new Promise((resolve, reject) => {
    if (!input.targetDeviceId.trim()) {
      reject(
        new ApiClientError(
          400,
          'MISSING_TARGET_DEVICE',
          resolveErrorMessage('MISSING_TARGET_DEVICE', 'Target device is required'),
        ),
      );
      return;
    }
    if (input.files.length === 0) {
      reject(
        new ApiClientError(
          400,
          'EMPTY_TRANSFER',
          resolveErrorMessage('EMPTY_TRANSFER', 'At least one file is required'),
        ),
      );
      return;
    }

    if (isDesktop) {
      resolve(
        fromDesktop(
          desktop.sendDirect<CreateDirectTransferResponse>(
            { target: input.targetDeviceId, files: input.files },
            { onProgress: desktopProgress(input.onProgress), signal: input.signal },
          ),
          '네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.',
        ),
      );
      return;
    }

    const formData = new FormData();
    formData.append('targetDeviceId', input.targetDeviceId);
    for (const file of input.files as File[]) {
      formData.append('files', file, file.name);
    }

    const xhr = new XMLHttpRequest();
    let settled = false;

    const cleanupSignal = () => {
      if (input.signal) {
        input.signal.removeEventListener('abort', onAbortSignal);
      }
    };

    const failWith = (err: ApiClientError) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(err);
    };

    const onAbortSignal = () => {
      xhr.abort();
    };

    if (input.signal) {
      if (input.signal.aborted) {
        failWith(new ApiClientError(0, 'UPLOAD_ABORTED', '직접 전송을 취소했습니다.'));
        return;
      }
      input.signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    xhr.open('POST', '/api/v1/direct-transfers', true);

    xhr.upload.onprogress = (event) => {
      if (!input.onProgress) return;
      const total = event.lengthComputable && event.total > 0 ? event.total : 0;
      const percent = total > 0 ? Math.min(100, Math.round((event.loaded / total) * 100)) : 0;
      input.onProgress({ loaded: event.loaded, total, percent });
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanupSignal();

      let parsed: unknown = null;
      if (xhr.responseText.length > 0) {
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {
          parsed = null;
        }
      }

      if (xhr.status >= 200 && xhr.status < 300 && parsed !== null) {
        resolve(parsed as CreateDirectTransferResponse);
        return;
      }

      const errBody = parsed as ApiErrorBody | null;
      const code =
        errBody?.error?.code ??
        (xhr.status === 413 ? 'DIRECT_TRANSFER_STORAGE_EXCEEDED' : `HTTP_${xhr.status}`);
      const fallback =
        xhr.status === 413
          ? DEFAULT_ERROR_MESSAGES.DIRECT_TRANSFER_STORAGE_EXCEEDED!
          : errBody?.error?.message ?? `직접 전송에 실패했습니다 (${xhr.status})`;
      reject(
        new ApiClientError(
          xhr.status,
          code,
          resolveErrorMessage(code, fallback),
          errBody?.error?.details,
        ),
      );
    };

    xhr.onerror = () => {
      failWith(
        new ApiClientError(
          0,
          'NETWORK_ERROR',
          '네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.',
        ),
      );
    };

    xhr.onabort = () => {
      failWith(new ApiClientError(0, 'UPLOAD_ABORTED', '직접 전송을 취소했습니다.'));
    };

    xhr.send(formData);
  });
}

export function uploadBundleWithProgress(input: {
  files: (File | DesktopFile)[];
  title?: string;
  memo?: string;
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
}): Promise<UploadBundleResponse> {
  return new Promise((resolve, reject) => {
    if (input.files.length === 0) {
      reject(
        new ApiClientError(400, 'EMPTY_BUNDLE', resolveErrorMessage('EMPTY_BUNDLE', 'Empty bundle')),
      );
      return;
    }

    if (isDesktop) {
      resolve(
        fromDesktop(
          desktop.uploadBundle<UploadBundleResponse>(
            { title: input.title ?? '', memo: input.memo ?? '', files: input.files },
            { onProgress: desktopProgress(input.onProgress), signal: input.signal },
          ),
          '서버와 연결이 끊어졌거나 용량 제한으로 업로드가 거부되었습니다.',
        ),
      );
      return;
    }

    const formData = new FormData();
    const trimmedTitle = input.title?.trim() ?? '';
    const trimmedMemo = input.memo?.trim() ?? '';
    if (trimmedTitle.length > 0) {
      formData.append('title', trimmedTitle);
    }
    if (trimmedMemo.length > 0) {
      formData.append('memo', trimmedMemo);
    }
    for (const file of input.files as File[]) {
      formData.append('files', file, file.name);
    }

    const xhr = new XMLHttpRequest();
    let settled = false;

    const cleanupSignal = () => {
      if (input.signal) {
        input.signal.removeEventListener('abort', onAbortSignal);
      }
    };

    const failWith = (err: ApiClientError) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(err);
    };

    const onAbortSignal = () => {
      xhr.abort();
    };

    if (input.signal) {
      if (input.signal.aborted) {
        failWith(new ApiClientError(0, 'UPLOAD_ABORTED', '업로드를 취소했습니다.'));
        return;
      }
      input.signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    xhr.open('POST', '/api/v1/bundles', true);

    xhr.upload.onprogress = (event) => {
      if (!input.onProgress) return;
      const total = event.lengthComputable && event.total > 0 ? event.total : 0;
      const percent = total > 0 ? Math.min(100, Math.round((event.loaded / total) * 100)) : 0;
      input.onProgress({ loaded: event.loaded, total, percent });
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanupSignal();

      let parsed: unknown = null;
      if (xhr.responseText.length > 0) {
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {
          parsed = null;
        }
      }

      if (xhr.status >= 200 && xhr.status < 300 && parsed !== null) {
        resolve(parsed as UploadBundleResponse);
        return;
      }

      const errBody = parsed as ApiErrorBody | null;
      const code =
        errBody?.error?.code ??
        (xhr.status === 413 ? 'BUNDLE_EXCEEDS_MAX_STORAGE' : `HTTP_${xhr.status}`);
      const fallback =
        xhr.status === 413
          ? DEFAULT_ERROR_MESSAGES.BUNDLE_EXCEEDS_MAX_STORAGE!
          : errBody?.error?.message ?? `업로드에 실패했습니다 (${xhr.status})`;
      reject(
        new ApiClientError(
          xhr.status,
          code,
          resolveErrorMessage(code, fallback),
          errBody?.error?.details,
        ),
      );
    };

    xhr.onerror = () => {
      failWith(
        new ApiClientError(
          0,
          'NETWORK_ERROR',
          '서버와 연결이 끊어졌거나 용량 제한으로 업로드가 거부되었습니다.',
        ),
      );
    };

    xhr.onabort = () => {
      failWith(new ApiClientError(0, 'UPLOAD_ABORTED', '업로드를 취소했습니다.'));
    };

    xhr.send(formData);
  });
}
