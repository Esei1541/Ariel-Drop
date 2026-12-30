import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  DirectTransferDto,
  SnsSessionProvider,
  SnsSessionsDto,
  SnsSource,
  UploadItemRef,
} from '../types/api';

declare global {
  interface Window {
    /** Address of the local media proxy with its secret. The app sets it before the page loads. */
    __ARIEL_MEDIA_BASE__?: string;
  }
}

/** Whether these screens run inside the desktop app instead of a browser. */
export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export type DesktopDeviceStatus = 'UNREGISTERED' | 'PENDING' | 'APPROVED' | 'REVOKED';

export interface DesktopUpdate {
  phase: 'idle' | 'checking' | 'downloading' | 'ready';
  release: { version: string; changelog: string | null; size: number } | null;
  moved: number;
  total: number;
  error: string | null;
}

/** A download of shared files. It runs regardless of which screen is open. */
export interface DesktopDownload {
  id: string;
  bundleId: string;
  kind: 'file' | 'zip' | 'all';
  /** Address of the file, for several files of the first one. */
  source: string;
  name: string;
  fileCount: number;
  running: boolean;
  moved: number;
  /** 0 while unknown, as for a ZIP. */
  total: number;
  savedCount: number;
  failedCount: number;
  error: string | null;
}

export interface DesktopOsMenu {
  supported: boolean;
  platform: 'windows' | 'macos' | 'other';
  enabled: boolean;
}

export interface DesktopQuickSend {
  enabled: boolean;
  /** Sends what the clipboard holds to the target device. */
  shortcut: string;
  /** Saves the media of a copied link on this computer. */
  saveShortcut: string;
  /** The same two for the page that is open in the browser. */
  browserSendShortcut: string;
  browserSaveShortcut: string;
  targetDeviceId: string | null;
  targetDeviceName: string | null;
}

export type ExternalIntakeMode = 'upload' | 'direct';

export interface ExternalIntakeBatch {
  mode: ExternalIntakeMode;
  files: DesktopFile[];
}

export interface DesktopState {
  appVersion: string;
  serverUrl: string;
  status: DesktopDeviceStatus;
  online: boolean;
  deviceName: string;
  osName: string;
  fingerprint: string | null;
  autoReceive: boolean;
  syncingAutoReceive: boolean;
  saveFolder: string;
  settingsError: string | null;
  launchAtStartup: boolean;
  osMenu?: DesktopOsMenu;
  quickSend?: DesktopQuickSend;
  quickSendError?: string | null;
  /** Transfers waiting for this computer, oldest first. */
  pending: DirectTransferDto[];
  pendingKnown: boolean;
  receiving: { transferId: string; moved: number; total: number } | null;
  update: DesktopUpdate;
  downloads: DesktopDownload[];
  /** Address of the local media proxy, unless it could not start. */
  mediaProxyUrl?: string;
}

/** What a failed command rejects with. `status` is 0 when no server answered. */
export interface DesktopError {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** A file picked in the app. Its content stays with the app, which sends it straight from disk. */
export interface DesktopFile {
  desktopId: string;
  name: string;
  type: string;
  size: number;
  lastModified: number;
}

interface PickedFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

function toDesktopFile({ id, name, mimeType, size }: PickedFile): DesktopFile {
  return { desktopId: id, name, type: mimeType, size, lastModified: 0 };
}

export function isDesktopFile(file: object): file is DesktopFile {
  return 'desktopId' in file;
}

/** What came of a login window. Its cookies stay with the app. */
export interface DesktopSnsLogin {
  /** The user closed the window, or it was open already. */
  cancelled: boolean;
  sessions: SnsSessionsDto | null;
}

export function desktopErrorMessage(error: unknown): string {
  return (error as DesktopError | null)?.message ?? '요청을 처리하지 못했습니다';
}

/** Address an `<img>` can load: server pictures need a signature that only the app can make. */
export function imageSrc(url: string): string {
  return isDesktop && url.startsWith('/api/') ? convertFileSrc(url.slice(1), 'ariel') : url;
}

/**
 * Address that goes before `/api/...` to stream through the local HTTP proxy of the app, or null
 * without one. WKWebView asks `ariel://` for videos in thousands of tiny pieces.
 */
export function mediaProxyBase(): string | null {
  return (isDesktop && window.__ARIEL_MEDIA_BASE__) || null;
}

/** Address a `<video>` can load. The app signs these requests as it does for pictures. */
export function mediaSrc(url: string): string {
  const base = mediaProxyBase();
  return base && url.startsWith('/api/') ? `${base}${url}` : imageSrc(url);
}

/**
 * Address of an HLS playlist. The slashes stay as they are, unlike in `imageSrc`, because the
 * segments are found relative to it.
 */
export function playlistSrc(url: string): string {
  if (!isDesktop || !url.startsWith('/api/')) return url;
  const base = mediaProxyBase();
  return base ? `${base}${url}` : `${convertFileSrc('', 'ariel')}${url.slice(1)}`;
}

/**
 * Form that `ariel://` answers to of an address resolved against `playlistSrc`, or null for any
 * other address. Those of the local proxy work as they are.
 */
export function playlistMediaSrc(address: string): string | null {
  const base = isDesktop ? convertFileSrc('', 'ariel') : '';
  return base && address.startsWith(`${base}api/`)
    ? imageSrc(`/${address.slice(base.length)}`)
    : null;
}

/** Address of the content of a picked picture or document. */
export function localImageSrc(file: DesktopFile): string {
  return convertFileSrc(`local/${file.desktopId}`, 'ariel');
}

/** Address a `<video>` can load for a picked file. */
export function localVideoSrc(file: DesktopFile): string {
  const base = mediaProxyBase();
  return base ? `${base}/local/${encodeURIComponent(file.desktopId)}` : localImageSrc(file);
}

/** Calls `handler` for an event of the app until the returned function runs. */
export function onDesktopEvent<T>(event: string, handler: (payload: T) => void): () => void {
  const stop = listen<T>(event, ({ payload }) => handler(payload));
  // A page that is going away may have nothing left to stop.
  return () => void stop.then((unlisten) => unlisten()).catch(() => {});
}

let lastJob = 0;

/** Runs a sending command that reports progress and stops when the signal aborts. */
async function runJob<T>(
  command: string,
  args: Record<string, unknown>,
  files: (File | DesktopFile)[],
  options: {
    onProgress?: (moved: number, total: number) => void;
    signal?: AbortSignal;
  },
): Promise<T> {
  lastJob += 1;
  const job = `job-${lastJob}`;
  const cancel = () => void invoke('cancel_job', { job });
  const stopProgress = onDesktopEvent<{ job: string; moved: number; total: number }>(
    'job-progress',
    (progress) => {
      if (progress.job === job) options.onProgress?.(progress.moved, progress.total);
    },
  );
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await invoke<T>(command, {
      ...args,
      job,
      files: files.filter(isDesktopFile).map((file) => file.desktopId),
    });
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    stopProgress();
  }
}

/** The app passes these on to the server as they are. */
const snsFields = (input: { snsSources?: SnsSource[]; itemOrder?: UploadItemRef[] }) => ({
  snsSources: input.snsSources && JSON.stringify(input.snsSources),
  itemOrder: input.itemOrder && JSON.stringify(input.itemOrder),
});

let placeDialogs = 0;
/** Whether the user is choosing where to save, or just did. */
export const isChoosingPlace = () => placeDialogs > 0;

/** Asks where to save and starts the download. False when the user closed the dialog. */
async function download(
  bundleId: string,
  files: { path: string; name: string; size: number | null }[],
  all: boolean,
): Promise<boolean> {
  placeDialogs += 1;
  try {
    return (await invoke<string | null>('download', { bundle: bundleId, files, all })) !== null;
  } finally {
    // The window gets its focus back around the moment the dialog closes.
    window.setTimeout(() => (placeDialogs -= 1), 500);
  }
}

export const desktop = {
  state: () => invoke<DesktopState>('get_state'),
  register: (server: string | null, name: string) => invoke<void>('register', { server, name }),
  saveServer: (server: string) => invoke<void>('save_server', { server }),
  refresh: () => invoke<void>('refresh'),
  rename: (name: string) => invoke<void>('rename', { name }),
  request: <T>(method: string, path: string, body?: unknown) =>
    invoke<T>('request', body === undefined ? { method, path } : { method, path, body }),
  pickFiles: async () => (await invoke<PickedFile[]>('pick_files')).map(toDesktopFile),
  pasteFiles: async () => (await invoke<PickedFile[]>('paste_files')).map(toDesktopFile),
  /** Copied files or a captured picture. Without any of them the copied text. */
  pasteClipboard: async (): Promise<{ files: DesktopFile[]; text: string | null }> => {
    const found = await invoke<{ files: PickedFile[]; text: string | null } | null>(
      'paste_clipboard',
    );
    return { files: (found?.files ?? []).map(toDesktopFile), text: found?.text ?? null };
  },
  /** Aborting also ends the work of the server. */
  extractSns: <T>(url: string, options: { signal?: AbortSignal }) =>
    runJob<T>('extract_sns', { url }, [], options),
  /** Opens the login page of the service in a window of its own and waits until it is done. */
  openSnsLogin: (provider: SnsSessionProvider) =>
    invoke<DesktopSnsLogin>('open_sns_login', { provider }),
  /** Also tells of a login that was finished while no screen waited for it. */
  onSnsSessions: (handler: (sessions: SnsSessionsDto) => void) =>
    onDesktopEvent<SnsSessionsDto>('sns-sessions', handler),
  forgetFiles: (files: DesktopFile[]) =>
    invoke<void>('forget_files', { ids: files.map((file) => file.desktopId) }),
  uploadBundle: <T>(
    input: {
      storageId?: string;
      title: string;
      memo: string;
      tags?: string[];
      files: (File | DesktopFile)[];
      snsSources?: SnsSource[];
      itemOrder?: UploadItemRef[];
    },
    options: Parameters<typeof runJob>[3],
  ) =>
    runJob<T>(
      'upload_bundle',
      {
        storage: input.storageId,
        title: input.title,
        memo: input.memo,
        tags: input.tags ?? [],
        ...snsFields(input),
      },
      input.files,
      options,
    ),
  updateBundle: <T>(
    input: {
      bundleId: string;
      storageId?: string;
      title: string;
      memo: string;
      tags: string[];
      keepFileIds: string[];
      newFiles: (File | DesktopFile)[];
    },
    options: Parameters<typeof runJob>[3],
  ) => {
    const { newFiles, storageId, ...fields } = input;
    return runJob<T>('update_bundle', { ...fields, storage: storageId }, newFiles, options);
  },
  sendDirect: <T>(
    input: {
      target: string;
      sourceBundleId?: string;
      sourceFileIds?: string[];
      files: (File | DesktopFile)[];
      snsSources?: SnsSource[];
      itemOrder?: UploadItemRef[];
    },
    options: Parameters<typeof runJob>[3],
  ) =>
    runJob<T>(
      'send_direct',
      {
        target: input.target,
        sourceBundleId: input.sourceBundleId,
        sourceFileIds: input.sourceFileIds,
        ...snsFields(input),
      },
      input.files,
      options,
    ),
  download,
  cancelDownload: (id: string) => invoke<void>('cancel_download', { id }),
  setAutoReceive: (enabled: boolean) => invoke<void>('set_auto_receive', { enabled }),
  setLaunchAtStartup: (enabled: boolean) => invoke<void>('set_launch_at_startup', { enabled }),
  setOsMenu: (enabled: boolean) => invoke<void>('set_os_menu', { enabled }),
  setQuickSend: (input: DesktopQuickSend) => invoke<void>('set_quick_send', { ...input }),
  suspendQuickSend: (suspended: boolean) => invoke<void>('suspend_quick_send', { suspended }),
  takeExternalIntake: async (): Promise<ExternalIntakeBatch[]> => {
    const batches = await invoke<{ mode: ExternalIntakeMode; files: PickedFile[] }[]>(
      'take_external_intake',
    );
    return (batches ?? []).map((batch) => ({
      mode: batch.mode,
      files: batch.files.map(toDesktopFile),
    }));
  },
  pickSaveFolder: () => invoke<boolean>('pick_save_folder'),
  openSaveFolder: () => invoke<void>('open_save_folder'),
  /**
   * Has the server make a PDF of a document that is locked or not uploaded yet, and keeps it for this
   * app until `closeDocument`. Names either a document of the server or a picked file.
   */
  openDocument: (
    input: { path: string | null; file: string | null; password: string | null },
    signal: AbortSignal,
  ) => runJob<string>('open_document', input, [], { signal }),
  openedDocumentSrc: (id: string) => convertFileSrc(`opened/${id}`, 'ariel'),
  closeDocument: (id: string) => invoke<void>('close_document', { id }),
  /** Opens a web or mail address outside the app. */
  openLink: (url: string) => invoke<void>('open_link', { url }),
  acceptTransfer: (id: string) => invoke<number>('accept_transfer', { id }),
  rejectTransfer: (id: string) => invoke<void>('reject_transfer', { id }),
  checkUpdate: () => invoke<void>('check_update'),
  downloadUpdate: () => invoke<void>('download_update'),
  cancelUpdate: () => invoke<void>('cancel_job', { job: 'update' }),
  installUpdate: () => invoke<void>('install_update'),
  onFilesDropped: (handler: (files: DesktopFile[]) => void) =>
    onDesktopEvent<PickedFile[]>('files-dropped', (files) => handler(files.map(toDesktopFile))),
  onExternalFiles: (handler: (batch: ExternalIntakeBatch) => void) => {
    const listening = listen<{ mode: ExternalIntakeMode; files: PickedFile[] }>(
      'external-files',
      ({ payload }) => handler({ mode: payload.mode, files: payload.files.map(toDesktopFile) }),
    );
    return {
      ready: listening.then(() => undefined),
      stop: () => void listening.then((unlisten) => unlisten()),
    };
  },
};
