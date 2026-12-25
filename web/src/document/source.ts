import {
  desktopErrorMessage,
  desktop,
  imageSrc,
  isDesktop,
  isDesktopFile,
  localImageSrc,
  type DesktopError,
  type DesktopFile,
} from '../desktop/bridge';
import type { ApiErrorBody, DocumentKind, FileDto } from '../types/api';

/** A document to show: one on the server, or one that was picked but not sent yet. */
export interface DocumentFile
  extends Pick<FileDto, 'id' | 'originalName' | 'size' | 'documentUrl'> {
  documentKind: DocumentKind;
  localFile?: File | DesktopFile;
}

export type DocumentProblem = 'locked' | 'wrong-password' | 'unreadable';

export class DocumentError extends Error {
  constructor(readonly problem: DocumentProblem) {
    super(problem);
  }
}

/** Content that is read in parts. */
export interface DocumentBytes {
  size: number;
  /** Bytes from `start` up to, but without, `end`. */
  read(start: number, end: number): Promise<Uint8Array>;
  close(): void;
}

const NETWORK_RETRIES = 2;
/** Enough to show most texts, and the start of a PDF, without another request. */
const FIRST_BYTES = 256 * 1024;

function problemOf(status: number, code: string | undefined): DocumentProblem {
  if (code === 'DOCUMENT_PASSWORD_REQUIRED' || status === 423) return 'locked';
  return code === 'DOCUMENT_PASSWORD_WRONG' ? 'wrong-password' : 'unreadable';
}

async function failureOf(response: Response): Promise<DocumentError> {
  const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
  return new DocumentError(problemOf(response.status, body?.error?.code));
}

/** Only for requests that change nothing. A conversion goes on meanwhile, so asking again pays off. */
async function fetchAgain(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, init);
      // The app answers this when it could not reach the server.
      if (!isDesktop || response.status !== 502 || attempt >= NETWORK_RETRIES) return response;
    } catch (error) {
      if (init.signal?.aborted || attempt >= NETWORK_RETRIES) throw error;
    }
  }
}

function blobBytes(blob: Blob): DocumentBytes {
  return {
    size: blob.size,
    read: async (start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer()),
    close: () => {},
  };
}

/** Reads an address that answers ranges. */
async function openUrl(url: string, signal: AbortSignal): Promise<DocumentBytes> {
  const reading = new AbortController();
  const stop = () => reading.abort();
  signal.addEventListener('abort', stop, { once: true });
  const request = async (start: number, end: number) => {
    const response = await fetchAgain(url, {
      headers: { Range: `bytes=${start}-${end - 1}` },
      signal: reading.signal,
    });
    // Nothing is there to be read of an empty file.
    if (response.status === 416) return { bytes: new Uint8Array(0), size: 0 };
    if (!response.ok) throw await failureOf(response);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const total = Number(response.headers.get('Content-Range')?.split('/')[1]);
    return { bytes, size: response.status === 206 && total > 0 ? total : bytes.length };
  };
  const first = await request(0, FIRST_BYTES);
  return {
    size: first.size,
    read: async (start, end) => {
      if (end <= first.bytes.length) return first.bytes.slice(start, end);
      const whole = new Uint8Array(Math.max(0, Math.min(end, first.size) - start));
      // An answer may hold less than was asked for: the app hands out 4 MiB at most.
      for (let done = 0; done < whole.length; ) {
        const { bytes } = await request(start + done, start + whole.length);
        if (bytes.length === 0) throw new DocumentError('unreadable');
        whole.set(bytes, done);
        done += bytes.length;
      }
      return whole;
    },
    close: () => {
      signal.removeEventListener('abort', stop);
      reading.abort();
    },
  };
}

async function requestPdf(url: string, init: RequestInit): Promise<DocumentBytes> {
  const response = await fetch(url, init);
  if (!response.ok) throw await failureOf(response);
  return blobBytes(await response.blob());
}

/** The app asks the server itself and keeps the PDF in a file until it is closed. */
async function openInApp(
  file: DocumentFile,
  password: string | null,
  signal: AbortSignal,
): Promise<DocumentBytes> {
  let id: string;
  try {
    id = await desktop.openDocument(
      {
        path: file.localFile ? null : (file.documentUrl ?? null),
        file: file.localFile && isDesktopFile(file.localFile) ? file.localFile.desktopId : null,
        password,
      },
      signal,
    );
  } catch (error) {
    const { status, code } = error as DesktopError;
    if (code) throw new DocumentError(problemOf(status, code));
    throw new Error(desktopErrorMessage(error));
  }
  const forget = () => void desktop.closeDocument(id).catch(() => {});
  if (signal.aborted) {
    forget();
    throw new Error('Closed meanwhile');
  }
  const bytes = await openUrl(desktop.openedDocumentSrc(id), signal).catch((error: unknown) => {
    forget();
    throw error;
  });
  return {
    ...bytes,
    close: () => {
      bytes.close();
      forget();
    },
  };
}

/**
 * Opens what the viewer shows of a document: a text as it is, or a PDF. A locked PDF comes as it is
 * too, since the viewer unlocks those by itself.
 */
export async function openDocumentBytes(
  file: DocumentFile,
  password: string | null,
  signal: AbortSignal,
): Promise<DocumentBytes> {
  const { localFile, documentKind, documentUrl } = file;
  const needsServer = documentKind === 'office' && (localFile !== undefined || password !== null);
  if (localFile && isDesktopFile(localFile)) {
    return needsServer ? openInApp(file, password, signal) : openUrl(localImageSrc(localFile), signal);
  }
  if (localFile) {
    if (!needsServer) return blobBytes(localFile as File);
    const form = new FormData();
    if (password !== null) form.append('password', password);
    form.append('file', localFile as File, localFile.name);
    return requestPdf('/api/v1/documents/convert', { method: 'POST', body: form, signal });
  }
  if (!documentUrl) throw new DocumentError('unreadable');
  if (!needsServer) return openUrl(imageSrc(documentUrl), signal);
  if (isDesktop) return openInApp(file, password, signal);
  return requestPdf(`${documentUrl}/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
    signal,
  });
}
