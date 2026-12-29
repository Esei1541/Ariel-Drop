import { desktop, isDesktop, type DesktopError, type DesktopFile } from '../desktop/bridge';
import type {
  ApiErrorBody,
  BatchDeleteBundlesResponse,
  BundleListResponse,
  BundleSearchCategory,
  CreateDirectTransferResponse,
  DeleteDeviceResponse,
  DeviceActionResponse,
  DeviceListResponse,
  DirectTransferInboxResponse,
  DirectTransferStorageStats,
  DirectTransferTargetListResponse,
  EvictionSummary,
  ShareAddressDto,
  ShareDto,
  ShareListResponse,
  SnsJobDto,
  SnsSessionProvider,
  SnsSessionsDto,
  SnsSource,
  StorageDto,
  StorageListResponse,
  TagListResponse,
  ToggleBookmarkResponse,
  UpdateBundleResponse,
  UpdateStorageResponse,
  UploadBundleResponse,
  UploadItemRef,
  VideoManifestDto,
  VideoQualityId,
} from '../types/api';
import { snsErrorMessage } from '../utils/snsErrors';
import { viewerId } from '../utils/viewer';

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

/** Most bundles the server deletes in one request. */
const BATCH_DELETE_LIMIT = 200;

const DEFAULT_ERROR_MESSAGES: Record<string, string> = {
  BUNDLE_EXCEEDS_MAX_STORAGE: '전체 저장 용량 상한을 초과해 업로드할 수 없습니다.',
  BOOKMARK_STORAGE_FULL: '북마크된 묶음으로 저장 공간이 가득 차 업로드할 수 없습니다.',
  EMPTY_BUNDLE: '최소 한 개 이상의 파일을 선택해 주세요.',
  TITLE_TOO_LONG: '제목은 200자 이하로 입력해 주세요.',
  MEMO_TOO_LONG: '메모는 4000자 이하로 입력해 주세요.',
  TAG_CONTAINS_WHITESPACE: '태그에는 띄어쓰기를 넣을 수 없습니다.',
  TAG_TOO_LONG: '태그는 50자 이하로 입력해 주세요.',
  TOO_MANY_TAGS: '태그는 최대 20개까지 추가할 수 있습니다.',
  INVALID_TAGS: '태그 형식이 올바르지 않습니다.',
  INVALID_KEEP_FILES: '유지할 파일 목록이 올바르지 않습니다.',
  INVALID_SOURCE_FILES: '전송할 묶음 파일 정보가 올바르지 않습니다.',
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
  STORAGE_NOT_FOUND: '스토리지를 찾을 수 없습니다.',
  LAST_STORAGE: '마지막 스토리지는 삭제할 수 없습니다.',
  INVALID_STORAGE_NAME: '별명은 1자 이상 10자 이하로 입력해 주세요.',
  INVALID_STORAGE_CAPACITY: '용량은 1 GB 단위로 입력해 주세요.',
  STORAGE_EXCEEDS_DISK: '서버 용량보다 크게 저장할 수 없습니다.',
  STORAGE_BELOW_BOOKMARKS: '북마크된 묶음보다 작게 줄일 수 없습니다.',
  SHARE_NOT_FOUND: '공유 링크를 찾을 수 없습니다.',
  SHARE_LIMIT_BELOW_USED: '이미 받은 횟수보다 큰 횟수를 입력해 주세요.',
  SHARE_ADDRESS_MISSING: '외부 공유 주소를 먼저 정해 주세요.',
  INVALID_SHARE_ADDRESS: 'https 주소를 입력해 주세요.',
  SHARE_ADDRESS_CHECK_LIMIT: '연결을 너무 자주 확인했습니다. 잠시 뒤에 다시 확인해 주세요.',
  SHARE_ADDRESS_CHECK_EXPIRED: '연결을 확인한 지 오래됐습니다. 다시 확인해 주세요.',
  INCOMPLETE_UPLOAD: '업로드 전송이 중간에 끊어졌습니다.',
  REQUEST_ERROR: '요청 처리 중 오류가 발생했습니다.',
};

function resolveErrorMessage(
  code: string,
  fallback: string,
  details?: Record<string, unknown>,
): string {
  return DEFAULT_ERROR_MESSAGES[code] ?? snsErrorMessage(code, details?.provider) ?? fallback;
}

/** Waits for a command of the desktop app and turns its failure into the error the screens know. */
async function fromDesktop<T>(answer: Promise<T>, networkMessage?: string): Promise<T> {
  try {
    return await answer;
  } catch (err) {
    const { status, code, message, details } = err as DesktopError;
    throw new ApiClientError(
      status,
      code,
      code === 'NETWORK_ERROR' && networkMessage
        ? networkMessage
        : resolveErrorMessage(code, message, details),
      details,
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

/** The desktop app takes the body as a value and writes the JSON itself. */
function parseJsonBody(body: RequestInit['body']): unknown {
  if (typeof body !== 'string') return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function jsonRequest(method: 'POST' | 'PATCH' | 'PUT', body: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  if (isDesktop) {
    return fromDesktop(
      desktop.request<T>(init?.method ?? 'GET', input, parseJsonBody(init?.body)),
    );
  }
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
      resolveErrorMessage(code, rawMessage, errBody?.error?.details),
      errBody?.error?.details,
    );
  }

  return parsed as T;
}

/** Names this browser. The desktop app is known by the key it signs with. */
const VIEWER_HEADER = 'X-Ariel-Viewer';

const storagePath = (id: string) => `/api/v1/storages/${encodeURIComponent(id)}`;

/** Appends the storage a request is about. Without one the server takes its first storage. */
function inStorage(path: string, storageId: string | undefined): string {
  return storageId === undefined ? path : `${path}?storageId=${encodeURIComponent(storageId)}`;
}

export function fetchStorages(): Promise<StorageListResponse> {
  return requestJson<StorageListResponse>('/api/v1/storages', {
    headers: { [VIEWER_HEADER]: viewerId() },
  });
}

export async function createStorage(input: {
  name: string;
  maxBytes: number;
}): Promise<StorageDto> {
  return (
    await requestJson<{ storage: StorageDto }>('/api/v1/storages', jsonRequest('POST', input))
  ).storage;
}

/** Fails with EVICTION_CONFIRMATION_REQUIRED while a smaller capacity would delete bundles. */
export function updateStorage(
  id: string,
  changes: { name?: string; maxBytes?: number; confirmEviction?: boolean },
): Promise<UpdateStorageResponse> {
  return requestJson<UpdateStorageResponse>(storagePath(id), jsonRequest('PATCH', changes));
}

export function deleteStorage(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(storagePath(id), { method: 'DELETE' });
}

/** What storing `addBytes` deletes: a new bundle, or the final size of the edited `bundleId`. */
export function fetchEvictions(
  storageId: string,
  addBytes: number,
  bundleId?: string,
): Promise<EvictionSummary> {
  const search = new URLSearchParams({ addBytes: String(addBytes) });
  if (bundleId !== undefined) search.set('bundleId', bundleId);
  return requestJson<EvictionSummary>(`${storagePath(storageId)}/evictions?${search}`);
}

/** Tells the server that this browser or device has seen every bundle of the storage. */
export function markStorageSeen(id: string): Promise<{ id: string; unseenCount: number }> {
  const request = jsonRequest('POST', {});
  return requestJson(`${storagePath(id)}/seen`, {
    ...request,
    headers: { ...request.headers, [VIEWER_HEADER]: viewerId() },
  });
}

/** Playable qualities of a video. `prefer` asks the server to prepare that one first. */
export function fetchVideoManifest(
  manifestUrl: string,
  prefer?: VideoQualityId,
  signal?: AbortSignal,
): Promise<VideoManifestDto> {
  const query =
    prefer && prefer !== 'original' ? `${manifestUrl.includes('?') ? '&' : '?'}prefer=${prefer}` : '';
  return requestJson<VideoManifestDto>(`${manifestUrl}${query}`, { signal });
}

export function fetchBundles(
  options: {
    storageId?: string;
    limit?: number;
    offset?: number;
    q?: string;
    category?: BundleSearchCategory;
    bookmarked?: boolean;
  } = {},
  signal?: AbortSignal,
): Promise<BundleListResponse> {
  const search = new URLSearchParams();
  if (options.storageId !== undefined) search.set('storageId', options.storageId);
  if (options.limit !== undefined) search.set('limit', String(options.limit));
  if (options.offset !== undefined) search.set('offset', String(options.offset));
  if (options.q) search.set('q', options.q);
  if (options.category !== undefined) search.set('category', options.category);
  if (options.bookmarked !== undefined) search.set('bookmarked', String(options.bookmarked));
  const query = search.toString();
  return requestJson<BundleListResponse>(`/api/v1/bundles${query ? `?${query}` : ''}`, { signal });
}

export function fetchTags(
  options: { storageId?: string; bookmarked?: boolean } = {},
  signal?: AbortSignal,
): Promise<TagListResponse> {
  const search = new URLSearchParams();
  if (options.storageId !== undefined) search.set('storageId', options.storageId);
  if (options.bookmarked) search.set('bookmarked', 'true');
  const query = search.toString();
  return requestJson<TagListResponse>(`/api/v1/tags${query ? `?${query}` : ''}`, { signal });
}

export function fetchShares(): Promise<ShareListResponse> {
  return requestJson<ShareListResponse>('/api/v1/shares');
}

export async function createShare(
  bundleId: string,
  input: { expiresInSec: number; maxDownloads: number | null; password: string | null },
): Promise<ShareDto> {
  return (
    await requestJson<{ share: ShareDto }>(
      `/api/v1/bundles/${encodeURIComponent(bundleId)}/shares`,
      jsonRequest('POST', input),
    )
  ).share;
}

/** What a change of a link leaves out stays as it is. A null password removes it. */
export interface ShareChanges {
  /** Counted from now on. */
  expiresInSec?: number;
  maxDownloads?: number | null;
  password?: string | null;
  resetDownloads?: boolean;
}

export async function updateShare(id: string, changes: ShareChanges): Promise<ShareDto> {
  return (
    await requestJson<{ share: ShareDto }>(
      `/api/v1/shares/${encodeURIComponent(id)}`,
      jsonRequest('PATCH', changes),
    )
  ).share;
}

export function deleteShare(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/v1/shares/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

const SHARE_ADDRESS_PATH = '/api/v1/share-address';

export function fetchShareAddress(): Promise<ShareAddressDto> {
  return requestJson<ShareAddressDto>(SHARE_ADDRESS_PATH);
}

/** Without the id of a check the domain is saved as one that nobody has reached yet. */
export function updateShareAddress(
  change:
    | { mode: 'default'; forgetCustom?: boolean }
    | { mode: 'custom'; url: string; checkId?: string },
): Promise<ShareAddressDto> {
  return requestJson<ShareAddressDto>(SHARE_ADDRESS_PATH, jsonRequest('PATCH', change));
}

/** Has the server reach itself through the domain, for up to 10 seconds. Saves nothing. */
export function checkShareAddress(
  url: string,
  signal?: AbortSignal,
): Promise<{ url: string; checkId: string }> {
  return requestJson(`${SHARE_ADDRESS_PATH}/check`, { ...jsonRequest('POST', { url }), signal });
}

export function toggleBundleBookmark(
  bundleId: string,
  bookmarked: boolean,
): Promise<ToggleBookmarkResponse> {
  return requestJson<ToggleBookmarkResponse>(
    `/api/v1/bundles/${encodeURIComponent(bundleId)}/bookmark`,
    jsonRequest('PATCH', { bookmarked }),
  );
}

/** Deletes the bundles, in several requests when there are more than the server takes at once. */
export async function batchDeleteBundles(
  ids: string[],
  storageId?: string,
): Promise<BatchDeleteBundlesResponse> {
  const deletedIds: string[] = [];
  for (let start = 0; ; start += BATCH_DELETE_LIMIT) {
    const res = await requestJson<BatchDeleteBundlesResponse>(
      inStorage('/api/v1/bundles/batch-delete', storageId),
      jsonRequest('POST', { ids: ids.slice(start, start + BATCH_DELETE_LIMIT) }),
    );
    deletedIds.push(...res.deletedIds);
    if (start + BATCH_DELETE_LIMIT >= ids.length) {
      return { deletedIds, deletedCount: deletedIds.length, storage: res.storage };
    }
  }
}

export function fetchDevices(signal?: AbortSignal): Promise<DeviceListResponse> {
  return requestJson<DeviceListResponse>('/api/v1/admin/devices', { signal });
}

const ADMIN_MUTATION_HEADERS = { 'X-Ariel-Admin': '1' } as const;

export function approveDevice(deviceId: string): Promise<DeviceActionResponse> {
  return requestJson<DeviceActionResponse>(
    `/api/v1/admin/devices/${encodeURIComponent(deviceId)}/approve`,
    { method: 'POST', headers: ADMIN_MUTATION_HEADERS },
  );
}

export function revokeDevice(deviceId: string): Promise<DeviceActionResponse> {
  return requestJson<DeviceActionResponse>(
    `/api/v1/admin/devices/${encodeURIComponent(deviceId)}/revoke`,
    { method: 'POST', headers: ADMIN_MUTATION_HEADERS },
  );
}

export function deleteDevice(deviceId: string): Promise<DeleteDeviceResponse> {
  return requestJson<DeleteDeviceResponse>(
    `/api/v1/admin/devices/${encodeURIComponent(deviceId)}`,
    { method: 'DELETE', headers: ADMIN_MUTATION_HEADERS },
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

const SNS_PATH = '/api/v1/sns';

/** Has the server fetch the images and videos of a post, for up to two minutes. */
export function extractSnsMedia(url: string, signal?: AbortSignal): Promise<SnsJobDto> {
  if (isDesktop) return fromDesktop(desktop.extractSns<SnsJobDto>(url, { signal }));
  return requestJson<SnsJobDto>(`${SNS_PATH}/extract`, { ...jsonRequest('POST', { url }), signal });
}

/** Lets go of extracted media. Without this the server keeps them until they expire. */
export function deleteSnsJob(jobId: string): Promise<{ deleted: boolean }> {
  return requestJson(`${SNS_PATH}/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
}

/** Address of an extracted file, for `imageSrc` and `mediaSrc` like the ones of stored files. */
export function snsFileUrl(
  jobId: string,
  fileId: string,
  kind: 'thumbnail' | 'preview' | 'download',
): string {
  return `${SNS_PATH}/jobs/${encodeURIComponent(jobId)}/files/${encodeURIComponent(fileId)}/${kind}`;
}

export function getSnsSessions(): Promise<SnsSessionsDto> {
  return requestJson<SnsSessionsDto>(`${SNS_PATH}/sessions`);
}

export type SnsSessionInput = { accountHint?: string } & (
  | { authToken: string; ct0: string }
  | { phpSessId: string }
  | { cookieHeader: string }
);

export function saveSnsSession(
  provider: SnsSessionProvider,
  payload: SnsSessionInput,
): Promise<SnsSessionsDto> {
  return requestJson<SnsSessionsDto>(
    `${SNS_PATH}/sessions/${provider}`,
    jsonRequest('PUT', payload),
  );
}

export function deleteSnsSession(provider: SnsSessionProvider): Promise<SnsSessionsDto> {
  return requestJson<SnsSessionsDto>(`${SNS_PATH}/sessions/${provider}`, { method: 'DELETE' });
}

/** Extracted media of an upload, and the order of all its files. */
interface SnsUploadFields {
  snsSources?: SnsSource[];
  itemOrder?: UploadItemRef[];
}

/** The server reads these before the files, so they have to come first. */
function appendSnsFields(formData: FormData, { snsSources, itemOrder }: SnsUploadFields): void {
  if (snsSources && snsSources.length > 0) {
    formData.append('snsSources', JSON.stringify(snsSources));
  }
  if (itemOrder && itemOrder.length > 0) formData.append('itemOrder', JSON.stringify(itemOrder));
}

/** Transfers to this device. Only the desktop app can ask, as the request is signed with its key. */
export function fetchDirectTransferInbox(): Promise<DirectTransferInboxResponse> {
  return requestJson<DirectTransferInboxResponse>('/api/v1/direct-transfers/inbox');
}

export function sendDirectTransferWithProgress(input: {
  targetDeviceId: string;
  sourceBundleId?: string;
  sourceFileIds?: string[];
  files: (File | DesktopFile)[];
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
} & SnsUploadFields): Promise<CreateDirectTransferResponse> {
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
    const hasSourceFiles = Boolean(input.sourceBundleId && input.sourceFileIds && input.sourceFileIds.length > 0);
    if (!hasSourceFiles && input.files.length === 0 && !input.snsSources?.length) {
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
            {
              target: input.targetDeviceId,
              sourceBundleId: hasSourceFiles ? input.sourceBundleId : undefined,
              sourceFileIds: hasSourceFiles ? input.sourceFileIds : undefined,
              files: input.files,
              snsSources: input.snsSources,
              itemOrder: input.itemOrder,
            },
            { onProgress: desktopProgress(input.onProgress), signal: input.signal },
          ),
          '네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.',
        ),
      );
      return;
    }

    const formData = new FormData();
    formData.append('targetDeviceId', input.targetDeviceId);
    if (hasSourceFiles && input.sourceBundleId && input.sourceFileIds) {
      formData.append('sourceBundleId', input.sourceBundleId);
      formData.append('sourceFileIds', JSON.stringify(input.sourceFileIds));
    }
    appendSnsFields(formData, input);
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
          resolveErrorMessage(code, fallback, errBody?.error?.details),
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
  storageId?: string;
  files: (File | DesktopFile)[];
  title?: string;
  memo?: string;
  tags?: string[];
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
} & SnsUploadFields): Promise<UploadBundleResponse> {
  return new Promise((resolve, reject) => {
    if (input.files.length === 0 && !input.snsSources?.length) {
      reject(
        new ApiClientError(400, 'EMPTY_BUNDLE', resolveErrorMessage('EMPTY_BUNDLE', 'Empty bundle')),
      );
      return;
    }

    if (isDesktop) {
      resolve(
        fromDesktop(
          desktop.uploadBundle<UploadBundleResponse>(
            {
              storageId: input.storageId,
              title: input.title ?? '',
              memo: input.memo ?? '',
              tags: input.tags,
              files: input.files,
              snsSources: input.snsSources,
              itemOrder: input.itemOrder,
            },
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
    if (input.tags && input.tags.length > 0) {
      formData.append('tags', JSON.stringify(input.tags));
    }
    appendSnsFields(formData, input);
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

    xhr.open('POST', inStorage('/api/v1/bundles', input.storageId), true);
    xhr.setRequestHeader(VIEWER_HEADER, viewerId());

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
          resolveErrorMessage(code, fallback, errBody?.error?.details),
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

/** Saves the changes of a bundle. Empty fields are sent as well, because they clear what was there. */
export function updateBundleWithProgress(input: {
  bundleId: string;
  /** The bundle moves here unless this is its storage already. */
  storageId?: string;
  title: string;
  memo: string;
  tags: string[];
  keepFileIds: string[];
  newFiles: (File | DesktopFile)[];
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
}): Promise<UpdateBundleResponse> {
  return new Promise((resolve, reject) => {
    if (input.keepFileIds.length === 0 && input.newFiles.length === 0) {
      reject(
        new ApiClientError(400, 'EMPTY_BUNDLE', resolveErrorMessage('EMPTY_BUNDLE', 'Empty bundle')),
      );
      return;
    }

    const title = input.title.trim();
    const memo = input.memo.trim();

    if (isDesktop) {
      resolve(
        fromDesktop(
          desktop.updateBundle<UpdateBundleResponse>(
            {
              bundleId: input.bundleId,
              storageId: input.storageId,
              title,
              memo,
              tags: input.tags,
              keepFileIds: input.keepFileIds,
              newFiles: input.newFiles,
            },
            { onProgress: desktopProgress(input.onProgress), signal: input.signal },
          ),
          '서버와 연결이 끊어졌거나 용량 제한으로 저장이 거부되었습니다.',
        ),
      );
      return;
    }

    const formData = new FormData();
    formData.append('title', title);
    formData.append('memo', memo);
    formData.append('tags', JSON.stringify(input.tags));
    formData.append('keepFileIds', JSON.stringify(input.keepFileIds));
    for (const file of input.newFiles as File[]) {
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
        failWith(new ApiClientError(0, 'UPLOAD_ABORTED', '저장을 취소했습니다.'));
        return;
      }
      input.signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    xhr.open(
      'PATCH',
      inStorage(`/api/v1/bundles/${encodeURIComponent(input.bundleId)}`, input.storageId),
      true,
    );
    xhr.setRequestHeader(VIEWER_HEADER, viewerId());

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
        resolve(parsed as UpdateBundleResponse);
        return;
      }

      const errBody = parsed as ApiErrorBody | null;
      const code =
        errBody?.error?.code ??
        (xhr.status === 413 ? 'BUNDLE_EXCEEDS_MAX_STORAGE' : `HTTP_${xhr.status}`);
      const fallback =
        xhr.status === 413
          ? DEFAULT_ERROR_MESSAGES.BUNDLE_EXCEEDS_MAX_STORAGE!
          : errBody?.error?.message ?? `저장에 실패했습니다 (${xhr.status})`;
      reject(
        new ApiClientError(
          xhr.status,
          code,
          resolveErrorMessage(code, fallback, errBody?.error?.details),
          errBody?.error?.details,
        ),
      );
    };

    xhr.onerror = () => {
      failWith(
        new ApiClientError(
          0,
          'NETWORK_ERROR',
          '서버와 연결이 끊어졌거나 용량 제한으로 저장이 거부되었습니다.',
        ),
      );
    };

    xhr.onabort = () => {
      failWith(new ApiClientError(0, 'UPLOAD_ABORTED', '저장을 취소했습니다.'));
    };

    xhr.send(formData);
  });
}
