import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DownloadPanel } from '../src/components/DownloadPanel';
import { LightboxModal, type LightboxFile } from '../src/components/LightboxModal';
import { UploadPanel } from '../src/components/UploadPanel';
import { renderMarkdown } from '../src/document/markdown';
import { TextLoader } from '../src/document/textLoader';
import type { DocumentBytes } from '../src/document/source';
import type { BundleDto, DocumentKind, FileDto } from '../src/types/api';
import { MOBILE_MEDIA_QUERY } from '../src/hooks/useIsMobileViewport';
import { makeStorage } from './storageFixtures';

/** Stands in for pdf.js, which draws nothing in jsdom. A PDF starting with "locked" has a password. */
const pdf = vi.hoisted(() => ({
  pages: 3,
  opened: [] as (string | undefined)[],
  destroyed: 0,
  /** Asks for a part of the open PDF, as pdf.js does for a page further on. */
  ask: (_start: number, _end: number) => {},
  got: [] as number[],
}));
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: 'worker.mjs' }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => {
  class PasswordException extends Error {
    constructor(readonly code: number) {
      super('password');
    }
  }
  return {
    GlobalWorkerOptions: {},
    PasswordException,
    PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
    PDFDataRangeTransport: class {
      constructor(
        readonly length: number,
        readonly first: Uint8Array,
      ) {}
      onDataRange(_start: number, part: Uint8Array) {
        pdf.got.push(part.length);
      }
    },
    getDocument: ({
      range,
      password,
    }: {
      range: { first: Uint8Array; requestDataRange: (start: number, end: number) => void };
      password?: string;
    }) => {
      pdf.ask = (start, end) => range.requestDataRange(start, end);
      pdf.opened.push(password);
      const content = new TextDecoder().decode(range.first);
      const locked = content.startsWith('locked') && password !== 'right';
      const page = {
        getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 140 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
        cleanup: () => {},
      };
      const promise = locked
        ? Promise.reject(new PasswordException(password === undefined ? 1 : 2))
        : content.startsWith('broken')
          ? Promise.reject(new Error('broken'))
          : Promise.resolve({ numPages: pdf.pages, getPage: async () => page });
      promise.catch(() => {});
      return {
        promise,
        destroy: async () => {
          pdf.destroyed += 1;
        },
      };
    },
  };
});

function makeFile(name: string, kind: DocumentKind | null, extra: Partial<FileDto> = {}): FileDto {
  return {
    id: name,
    bundleId: 'b1',
    originalName: name,
    mimeType: 'application/octet-stream',
    size: 100,
    sha256: name,
    hasThumbnail: false,
    width: null,
    height: null,
    sortOrder: 0,
    createdAt: 0,
    downloadUrl: `/api/v1/files/${name}/download`,
    thumbnailUrl: null,
    previewUrl: null,
    documentKind: kind,
    documentUrl: kind ? `/api/v1/files/${name}/document` : null,
    ...extra,
  };
}

const requests: { url: string; init: RequestInit }[] = [];
/** Answers by the end of the address. A function may answer differently each time. */
let answers: Record<string, () => Response | Promise<Response>> = {};
const failure = (status: number, code: string) => () =>
  new Response(JSON.stringify({ error: { code, message: code } }), { status });
const text = (body: string) => () => new Response(body, { status: 200 });

beforeEach(() => {
  requests.length = 0;
  pdf.opened.length = 0;
  pdf.destroyed = 0;
  pdf.got.length = 0;
  answers = {};
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    requests.push({ url, init });
    const key = Object.keys(answers).find((end) => url.endsWith(end));
    if (!key) throw new Error(`unexpected request ${url}`);
    return answers[key]!();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (files: LightboxFile[], index = 0) => {
  const onClose = vi.fn();
  render(<LightboxModal files={files} initialIndex={index} onClose={onClose} />);
  return onClose;
};
const asMobile = () =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === MOBILE_MEDIA_QUERY,
    addEventListener() {},
    removeEventListener() {},
  }));

describe('Document viewer', () => {
  it('turns pages, goes full screen and comes back with Escape', async () => {
    answers['plan.pdf/document'] = text('%PDF');
    const onClose = show([makeFile('plan.pdf', 'pdf'), makeFile('b.txt', 'text')]);
    expect(screen.getByTestId('document-opening')).toHaveTextContent('문서를 여는 중');
    expect(await screen.findByTestId('document-page-number')).toHaveTextContent('1 / 3');
    expect(requests[0]!.init.headers).toEqual({ Range: `bytes=0-${256 * 1024 - 1}` });
    fireEvent.click(screen.getByLabelText('다음 쪽'));
    expect(screen.getByTestId('document-page-number')).toHaveTextContent('2 / 3');

    fireEvent.click(screen.getByTestId('document-fullscreen'));
    expect(screen.getByTestId('document-page-number')).toHaveTextContent('2 / 3');
    expect(screen.getByTestId('document-thumbs').children).toHaveLength(3);
    fireEvent.click(screen.getByLabelText('확대'));
    expect(screen.getByTestId('document-zoom')).toHaveTextContent('125%');
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(screen.getByTestId('document-page-number')).toHaveTextContent('3 / 3');
    expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('plan.pdf');

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('document-viewer')).toHaveClass('inline');
    answers['b.txt/document'] = text('hello');
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(await screen.findByTestId('document-text')).toHaveTextContent('hello');
    expect(pdf.destroyed).toBe(1);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('puts short answers together and tells when a later part is lost', async () => {
    const size = 1_000_000;
    let online = true;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (!online) throw new TypeError('Failed to fetch');
      const [start, end] = /(\d+)-(\d+)/.exec((init.headers as { Range: string }).Range)!.slice(1).map(Number);
      const last = Math.min(end!, start! + 299_999, size - 1);
      return new Response(new Uint8Array(last - start! + 1), {
        status: 206,
        headers: { 'Content-Range': `bytes ${start}-${last}/${size}` },
      });
    });
    show([makeFile('big.pdf', 'pdf')]);
    await screen.findByTestId('document-page-number');
    pdf.ask(200_000, 900_000);
    await waitFor(() => expect(pdf.got).toEqual([700_000]));
    online = false;
    pdf.ask(900_000, size);
    expect(await screen.findByTestId('document-failed')).toBeInTheDocument();
    expect(pdf.destroyed).toBe(1);
  });

  it('asks for the password of a PDF and keeps the arrow keys in its field', async () => {
    answers['a.pdf/document'] = text('locked');
    show([makeFile('a.pdf', 'pdf'), makeFile('b.pdf', 'pdf')]);
    const field = await screen.findByTestId('document-password');
    expect(screen.queryByText('암호가 맞지 않습니다.')).toBeNull();
    fireEvent.keyDown(field, { key: 'ArrowRight' });
    expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('a.pdf');
    fireEvent.change(field, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByText('열기'));
    expect(await screen.findByText('암호가 맞지 않습니다.')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('document-password'), { target: { value: 'right' } });
    fireEvent.click(screen.getByText('열기'));
    expect(await screen.findByTestId('document-page-number')).toBeInTheDocument();
    expect(pdf.opened).toEqual([undefined, 'wrong', 'right']);
    // The password of a PDF stays in the browser.
    expect(requests.every(({ init }) => init.method === undefined)).toBe(true);
  });

  it('has the server unlock an office file', async () => {
    answers['a.docx/document'] = failure(423, 'DOCUMENT_PASSWORD_REQUIRED');
    answers['a.docx/document/unlock'] = failure(422, 'DOCUMENT_PASSWORD_WRONG');
    show([makeFile('a.docx', 'office')]);
    fireEvent.change(await screen.findByTestId('document-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByText('열기'));
    expect(await screen.findByText('암호가 맞지 않습니다.')).toBeInTheDocument();
    answers['a.docx/document/unlock'] = text('%PDF');
    fireEvent.change(screen.getByTestId('document-password'), { target: { value: 'pw2' } });
    fireEvent.click(screen.getByText('열기'));
    expect(await screen.findByTestId('document-page-number')).toBeInTheDocument();
    expect(requests.at(-1)!.init).toMatchObject({ method: 'POST', body: '{"password":"pw2"}' });
    expect(pdf.opened).toEqual([undefined]);
  });

  it('tries again after a lost connection, and on request after an error', async () => {
    let lost = 2;
    answers['a.hwp/document'] = () => {
      if (lost-- > 0) throw new TypeError('Failed to fetch');
      return failure(422, 'DOCUMENT_UNREADABLE')();
    };
    show([makeFile('a.hwp', 'office')]);
    expect(await screen.findByText('문서를 열지 못했습니다.')).toBeInTheDocument();
    expect(requests).toHaveLength(3);
    answers['a.hwp/document'] = text('%PDF');
    fireEvent.click(screen.getByTestId('document-retry'));
    expect(await screen.findByTestId('document-page-number')).toBeInTheDocument();
  });

  it('shows a text with numbers and colours and copies all of it', async () => {
    const written: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (value: string) => void written.push(value) } });
    const body = '<p class="a">가</p>\r\n\r\nend\n';
    answers['a.html/document'] = text(body);
    show([makeFile('a.html', 'text')]);
    const shown = await screen.findByTestId('document-text');
    expect([...shown.querySelectorAll('i')].map((el) => el.textContent)).toEqual(['1', '2', '3']);
    expect(shown.querySelector('.tk-tag')).toHaveTextContent('<p');
    expect(shown).not.toHaveClass('wrap');
    fireEvent.click(screen.getByTestId('document-copy'));
    await screen.findByText('복사됨');
    expect(written).toEqual(['<p class="a">가</p>\n\nend\n']);

    fireEvent.click(screen.getByTestId('document-fullscreen'));
    fireEvent.click(screen.getByTestId('document-wrap'));
    expect(screen.getByTestId('document-text')).toHaveClass('wrap');
    fireEvent.click(screen.getByLabelText('글자 크게'));
    expect(screen.getByTestId('document-font-size')).toHaveTextContent('15');
  });

  it('wraps lines from the start on a phone', async () => {
    asMobile();
    answers['a.log/document'] = text('x');
    show([makeFile('a.log', 'text')]);
    expect(await screen.findByTestId('document-text')).toHaveClass('wrap');
    expect(screen.getByTestId('document-viewer')).toHaveClass('mobile');
  });

  it('shows Markdown formatted, and its source on request', async () => {
    answers['a.md/document'] = text('# 제목\n\n- 하나');
    show([makeFile('a.md', 'markdown')]);
    expect((await screen.findByTestId('document-markdown')).querySelector('h1')).toHaveTextContent('제목');
    fireEvent.click(screen.getByTestId('document-fullscreen'));
    expect(screen.queryByTestId('document-wrap')).toBeNull();
    fireEvent.click(screen.getByText('원문'));
    expect(screen.getByTestId('document-text')).toHaveTextContent('# 제목');
  });

  it('opens an empty text and not an empty PDF', async () => {
    answers['a.txt/document'] = text('');
    answers['a.pdf/document'] = text('');
    show([makeFile('a.txt', 'text'), makeFile('a.pdf', 'pdf')]);
    expect(await screen.findByTestId('document-text')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(await screen.findByTestId('document-failed')).toBeInTheDocument();
  });

  it('loads no neighbouring document and lets a mouse select text', async () => {
    answers['a.txt/document'] = text('hello');
    show([makeFile('a.txt', 'text'), makeFile('b.docx', 'office')]);
    const shown = await screen.findByTestId('document-text');
    const drag = (pointerType: string) => {
      for (const [type, clientX] of [['pointerdown', 300], ['pointermove', 100], ['pointerup', 100]] as const) {
        const event = new MouseEvent(type, { bubbles: true, button: 0, clientX });
        fireEvent(shown, Object.assign(event, { pointerId: 1, pointerType }));
      }
    };
    drag('mouse');
    expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('a.txt');
    expect(requests).toHaveLength(1);
    answers['b.docx/document'] = text('%PDF');
    drag('touch');
    expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('b.docx');
    await screen.findByTestId('document-page-number');
  });
});

describe('Documents on the screens', () => {
  const bundle = (files: FileDto[]): BundleDto => ({
    id: 'b1', title: '묶음', memo: null, totalSize: 1, fileCount: files.length, createdAt: 0,
    uploadedByDeviceId: null, bookmarked: false, tags: [], archiveUrl: '/zip', files,
  });
  const panel = (files: FileDto[]) =>
    render(
      <DownloadPanel
        {...({
          storages: [makeStorage()], storage: makeStorage(), bundles: [bundle(files)], loading: false,
          onTriggerDialogue: () => {}, onBackHome: () => {}, onRefresh: () => {},
        } as unknown as Parameters<typeof DownloadPanel>[0])}
      />,
    );

  it('opens a stored document, and none of a server that cannot show them', async () => {
    answers['a.txt/document'] = text('hello');
    const old = makeFile('old.pdf', null);
    delete old.documentKind;
    delete old.documentUrl;
    panel([makeFile('a.txt', 'text'), old, makeFile('c.zip', null)]);
    expect(screen.queryByTestId('file-preview-btn-old.pdf')).toBeNull();
    expect(screen.queryByTestId('file-preview-btn-c.zip')).toBeNull();
    fireEvent.click(screen.getByTestId('file-preview-btn-a.txt'));
    expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 1');
    expect(await screen.findByTestId('document-text')).toHaveTextContent('hello');
  });

  it('opens picked files, for which the server only makes PDFs', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    answers['/documents/convert'] = text('%PDF');
    const { container } = render(
      <UploadPanel
        {...({
          storages: [makeStorage()], storage: makeStorage(), onTriggerDialogue: () => {}, onBackHome: () => {},
        } as unknown as Parameters<typeof UploadPanel>[0])}
      />,
    );
    const input = container.ownerDocument.querySelector('input[type=file]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['본문'], '메모.txt'), new File(['x'], '회의록.hwp')] } });
    });
    fireEvent.click(screen.getByLabelText('메모.txt 미리보기'));
    expect(await screen.findByTestId('document-text')).toHaveTextContent('본문');
    expect(requests).toHaveLength(0);
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await screen.findByTestId('document-page-number');
    expect(requests[0]!.init.method).toBe('POST');
    expect(((requests[0]!.init.body as FormData).get('file') as File).name).toBe('회의록.hwp');
  });
});

describe('Document contents', () => {
  it('makes Markdown harmless', async () => {
    const host = document.createElement('div');
    host.innerHTML = await renderMarkdown(
      '<script>x()</script>\n\n<b onclick="x()">굵게</b> ![설명](https://a/b.png)\n\n' +
        '[좋은](https://a.b "t") [나쁜](javascript:x()) [파일](file:///a)\n\n1. 하나\n\n| a |\n| - |\n| b |',
    );
    expect(host.querySelector('script, img, b, [onclick]')).toBeNull();
    expect(host).toHaveTextContent('<script>x()</script>');
    expect(host).toHaveTextContent('설명');
    const links = [...host.querySelectorAll('a')];
    expect(links.map((link) => [link.getAttribute('href'), link.target, link.rel])).toEqual([
      ['https://a.b', '_blank', 'noopener noreferrer'],
    ]);
    expect(host.querySelector('ol li')).toHaveTextContent('하나');
    expect(host.querySelector('td')).toHaveTextContent('b');
  });

  const bytesOf = (value: string): DocumentBytes => {
    const bytes = new TextEncoder().encode(value);
    return { size: bytes.length, read: async (start, end) => bytes.slice(start, end), close: () => {} };
  };

  it('reads a large text in pieces with every line once', async () => {
    const whole = Array.from({ length: 60_000 }, (_, i) => `줄 ${i + 1}`).join('\n');
    const loader = new TextLoader(bytesOf(whole), null);
    await loader.next();
    expect(loader.finished).toBe(false);
    const known = loader.rows.length;
    expect(await loader.wholeText()).toBe(whole);
    expect(loader.rows).toHaveLength(60_000);
    expect(loader.rows[known]!.number).toBe(known + 1);
    expect(loader.rows.at(-1)).toEqual({ number: 60_000, tokens: [{ text: '줄 60000', kind: null }] });
  });

  it('breaks a line of megabytes into rows that share its number', async () => {
    const long = 'a'.repeat(700_000);
    const loader = new TextLoader(bytesOf(`${long}\nb`), null);
    expect(await loader.wholeText()).toBe(`${long}\nb`);
    expect(loader.rows.map((row) => row.number).filter((number) => number !== null)).toEqual([1, 2]);
    expect(loader.rows.slice(0, -1).map((row) => row.tokens[0]?.text ?? '').join('')).toBe(long);
    await waitFor(() => expect(loader.finished).toBe(true));
  });
});
