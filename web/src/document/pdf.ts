import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import { DocumentError, type DocumentBytes } from './source';

export type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

const RANGE_BYTES = 256 * 1024;
/** Files of pdf.js for fonts and pictures that a PDF only refers to. See vite.config.ts. */
const ASSETS = `${import.meta.env.BASE_URL}assets/pdfjs/`;

let library: Promise<typeof import('pdfjs-dist')> | null = null;

/** Loads pdf.js with the first PDF. This build also runs in browsers a few years old. */
function loadLibrary(): Promise<typeof import('pdfjs-dist')> {
  library ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]).then(
    ([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    },
    (error: unknown) => {
      library = null;
      throw error;
    },
  );
  return library;
}

export interface OpenedPdf {
  document: PDFDocumentProxy;
  close(): void;
}

/**
 * Opens a PDF and reads only the parts of it that are looked at. `onLost` runs when a later part
 * cannot be read.
 */
export async function openPdf(
  bytes: DocumentBytes,
  password: string | null,
  onLost: () => void,
): Promise<OpenedPdf> {
  const pdfjs = await loadLibrary();
  if (bytes.size === 0) throw new DocumentError('unreadable');
  let task: PDFDocumentLoadingTask | null = null;
  let failReading: (error: unknown) => void = () => {};
  const readingFailed = new Promise<never>((_resolve, reject) => {
    failReading = reject;
  });
  readingFailed.catch(() => {});

  const transport = new pdfjs.PDFDataRangeTransport(
    bytes.size,
    await bytes.read(0, Math.min(RANGE_BYTES, bytes.size)),
  );
  transport.requestDataRange = (start, end) => {
    bytes.read(start, end).then(
      (part) => transport.onDataRange(start, part),
      (error: unknown) => failReading(error),
    );
  };
  task = pdfjs.getDocument({
    range: transport,
    rangeChunkSize: RANGE_BYTES,
    disableAutoFetch: true,
    disableStream: true,
    password: password ?? undefined,
    cMapUrl: `${ASSETS}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    wasmUrl: `${ASSETS}wasm/`,
    iccUrl: `${ASSETS}iccs/`,
  });
  const close = () => void task?.destroy().catch(() => {});
  try {
    const document = await Promise.race([task.promise, readingFailed]);
    readingFailed.catch(onLost);
    return { document, close };
  } catch (error) {
    close();
    if (error instanceof pdfjs.PasswordException) {
      throw new DocumentError(
        error.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? 'wrong-password' : 'locked',
      );
    }
    throw error;
  }
}
