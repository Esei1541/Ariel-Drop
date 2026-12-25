import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { desktop, isDesktop } from '../desktop/bridge';
import { isWideDocument } from '../document/documentTypes';
import { highlighterFor } from '../document/highlight';
import { renderMarkdown } from '../document/markdown';
import { openPdf, type PDFDocumentProxy } from '../document/pdf';
import {
  DocumentError,
  openDocumentBytes,
  type DocumentBytes,
  type DocumentFile,
} from '../document/source';
import { readWholeText, TextLoader } from '../document/textLoader';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { copyText } from '../utils/clipboard';
import { Icon } from './Icon';
import {
  DOCUMENT_ZOOMS,
  PagedDocument,
  type PagedDocumentHandle,
  type PageSize,
} from './PagedDocument';
import { TextDocument } from './TextDocument';

const COPIED_MS = 1600;
const FONT_MIN = 10;
const FONT_MAX = 24;
/** Letters of formatted Markdown are this much larger than those of its source. */
const MARKDOWN_EXTRA = 2;

type Content =
  | { type: 'pages'; pdf: PDFDocumentProxy; firstSize: PageSize }
  | { type: 'text'; text: TextLoader }
  | { type: 'markdown'; html: string; source: string; text: TextLoader };

type Phase =
  | { name: 'opening' }
  | { name: 'failed' }
  | { name: 'locked'; wrong: boolean }
  | { name: 'ready'; content: Content };

/** Bytes of a text that is in memory already. */
function bytesOf(text: string): DocumentBytes {
  const bytes = new TextEncoder().encode(text);
  return {
    size: bytes.length,
    read: async (start, end) => bytes.slice(start, end),
    close: () => {},
  };
}

/** Opens a document. `closers` collects what has to be let go of when the viewer closes. */
async function openContent(
  file: DocumentFile,
  password: string | null,
  signal: AbortSignal,
  closers: Array<() => void>,
  onLost: () => void,
): Promise<Content> {
  const bytes = await openDocumentBytes(file, password, signal);
  closers.push(bytes.close);
  if (file.documentKind === 'text') {
    const text = new TextLoader(bytes, highlighterFor(file.originalName));
    await text.next();
    return { type: 'text', text };
  }
  if (file.documentKind === 'markdown') {
    const source = await readWholeText(bytes);
    const text = new TextLoader(bytesOf(source), null);
    await text.next();
    return { type: 'markdown', html: await renderMarkdown(source), source, text };
  }
  // An office file is unlocked by the server, so that its PDF needs no password any more.
  const opened = await openPdf(bytes, file.documentKind === 'pdf' ? password : null, onLost);
  closers.push(opened.close);
  const { width, height } = (await opened.document.getPage(1)).getViewport({ scale: 1 });
  return { type: 'pages', pdf: opened.document, firstSize: { width, height } };
}

function CopyButton({ copy, withLabel }: { copy: () => Promise<string>; withLabel: boolean }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    const done = await copyText(copy()).then(
      () => true,
      () => false,
    );
    if (!mountedRef.current) return;
    setBusy(false);
    setCopied(done);
  };
  return (
    <button
      type="button"
      className={`vid-btn${copied ? ' on' : ''}`}
      aria-label="내용 복사"
      data-testid="document-copy"
      onClick={() => void start()}
    >
      <Icon name={copied ? 'check' : 'copy'} size={17} />
      {withLabel && <span>{copied ? '복사됨' : '복사'}</span>}
    </button>
  );
}

/** Shows a document inside the lightbox, or over the whole window. */
export function DocumentViewer({ file }: { file: DocumentFile }) {
  const mobile = useIsMobileViewport();
  const [attempt, setAttempt] = useState<{ password: string | null; retry: number }>({
    password: null,
    retry: 0,
  });
  const [phase, setPhase] = useState<Phase>({ name: 'opening' });
  const [full, setFull] = useState(false);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [wrap, setWrap] = useState(mobile);
  const [fontSize, setFontSize] = useState(mobile ? 12 : 14);
  const [showsSource, setShowsSource] = useState(false);
  const [thumbs, setThumbs] = useState(true);
  const pagedRef = useRef<PagedDocumentHandle>(null);
  const fileRef = useRef(file);
  fileRef.current = file;

  useEffect(() => {
    const abort = new AbortController();
    const closers: Array<() => void> = [];
    const closeAll = () => closers.splice(0).reverse().forEach((close) => close());
    setPhase({ name: 'opening' });
    const onLost = () => {
      if (abort.signal.aborted) return;
      closeAll();
      setPhase({ name: 'failed' });
    };
    openContent(fileRef.current, attempt.password, abort.signal, closers, onLost).then(
      (content) => {
        if (abort.signal.aborted) closeAll();
        else setPhase({ name: 'ready', content });
      },
      (error: unknown) => {
        closeAll();
        if (abort.signal.aborted) return;
        const problem = error instanceof DocumentError ? error.problem : 'unreadable';
        setPhase(
          problem === 'unreadable'
            ? { name: 'failed' }
            : { name: 'locked', wrong: problem === 'wrong-password' },
        );
      },
    );
    return () => {
      abort.abort();
      closeAll();
    };
  }, [attempt]);

  const setFullscreen = useCallback((next: boolean) => {
    setFull(next);
    setZoom(1);
    if (!next) setShowsSource(false);
  }, []);

  // Goes before the keys of the lightbox, which would close it or show another file.
  useEffect(() => {
    if (!full) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {
        setFullscreen(false);
        return;
      }
      if (!pagedRef.current) return;
      event.preventDefault();
      pagedRef.current.goTo(page + (event.key === 'ArrowLeft' ? -1 : 1));
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [full, page, setFullscreen]);

  const unlock = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get('password') ?? '');
    if (password === '') setPhase({ name: 'locked', wrong: true });
    else setAttempt((current) => ({ password, retry: current.retry + 1 }));
  };

  const content = phase.name === 'ready' ? phase.content : null;
  const pageCount = content?.type === 'pages' ? content.pdf.numPages : 0;
  const text =
    content?.type === 'text' || (content?.type === 'markdown' && showsSource) ? content.text : null;

  const wholeText = async () => {
    if (content?.type === 'markdown') return content.source;
    return content?.type === 'text' ? content.text.wholeText() : '';
  };

  /** Opens links outside, as the app has no tabs. */
  const onLinkClick = (event: MouseEvent<HTMLDivElement>) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link || !isDesktop) return;
    event.preventDefault();
    void desktop.openLink(link.getAttribute('href') ?? '').catch(() => {});
  };

  let body: ReactNode;
  if (phase.name === 'opening') {
    body = (
      <div className="docv-state" role="status" data-testid="document-opening">
        <div className="docv-state-title">문서를 여는 중</div>
        <div className="gauge-track">
          <div className="gauge-fill unknown" />
        </div>
      </div>
    );
  } else if (phase.name === 'failed') {
    body = (
      <div className="docv-state" data-testid="document-failed">
        <span className="docv-state-icon">
          <Icon name="circleAlert" size={34} />
        </span>
        <div className="docv-state-title" role="alert">
          문서를 열지 못했습니다.
        </div>
        <button
          type="button"
          className="ariel-btn pearl"
          data-testid="document-retry"
          onClick={() => setAttempt((current) => ({ ...current, retry: current.retry + 1 }))}
        >
          <Icon name="rotateCw" size={15} />
          <span>다시 시도</span>
        </button>
      </div>
    );
  } else if (phase.name === 'locked') {
    body = (
      <div className="docv-state" data-testid="document-locked">
        <span className="docv-state-icon">
          <Icon name="lock" size={34} />
        </span>
        <div className="docv-state-title">암호가 걸린 문서입니다.</div>
        <form className="docv-pass" onSubmit={unlock}>
          <input
            type="password"
            name="password"
            className="ariel-input"
            placeholder="문서 암호"
            aria-label="문서 암호"
            autoComplete="off"
            maxLength={1000}
            data-testid="document-password"
          />
          {phase.wrong && (
            <div className="docv-pass-error" role="alert">
              암호가 맞지 않습니다.
            </div>
          )}
          <button type="submit" className="ariel-btn royal">
            열기
          </button>
        </form>
      </div>
    );
  } else if (phase.content.type === 'pages') {
    body = (
      <PagedDocument
        ref={pagedRef}
        pdf={phase.content.pdf}
        firstSize={phase.content.firstSize}
        page={page}
        onPageChange={setPage}
        zoom={zoom}
        frame={`${full} ${mobile} ${thumbs}`}
        thumbs={full && !mobile && thumbs}
      />
    );
  } else if (text) {
    body = (
      <TextDocument
        text={text}
        wrap={wrap}
        fontSize={fontSize}
        onError={() => setPhase({ name: 'failed' })}
      />
    );
  } else if (phase.content.type === 'markdown') {
    body = (
      <div className="docv-scroll paper" tabIndex={0} data-testid="document-scroll">
        <div
          className="docv-md"
          data-testid="document-markdown"
          style={{ '--doc-fs': fontSize + MARKDOWN_EXTRA } as CSSProperties}
          onClick={onLinkClick}
          // Made by renderMarkdown, which lets no script or outside picture through.
          dangerouslySetInnerHTML={{ __html: phase.content.html }}
        />
      </div>
    );
  }

  const pager = (
    <div className="docv-group">
      <button
        type="button"
        className="vid-btn"
        aria-label="이전 쪽"
        disabled={page <= 1}
        onClick={() => pagedRef.current?.goTo(page - 1)}
      >
        <Icon name="chevronLeft" size={18} />
      </button>
      <span className="docv-num" data-testid="document-page-number">
        {page} / {pageCount}
      </span>
      <button
        type="button"
        className="vid-btn"
        aria-label="다음 쪽"
        disabled={page >= pageCount}
        onClick={() => pagedRef.current?.goTo(page + 1)}
      >
        <Icon name="chevronRight" size={18} />
      </button>
    </div>
  );

  if (!full) {
    const wide = content !== null && isWideDocument(file.documentKind, file.originalName);
    return (
      <div
        className={`docv inline${mobile ? ' mobile' : ''}${wide ? ' wide' : ''}`}
        data-testid="document-viewer"
        onClick={(event) => event.stopPropagation()}
      >
        {/* The key keeps what is drawn when the bars around it change. */}
        <div key="body" className="docv-body">
          {body}
        </div>
        {content && (
          <div className="docv-bar">
            {content.type === 'pages' ? pager : <CopyButton copy={wholeText} withLabel />}
            <button
              type="button"
              className="vid-btn"
              aria-label="전체화면"
              data-testid="document-fullscreen"
              onClick={() => setFullscreen(true)}
            >
              <Icon name="maximize" size={17} />
            </button>
          </div>
        )}
      </div>
    );
  }

  const isPaged = content?.type === 'pages';
  const zoomIndex = DOCUMENT_ZOOMS.indexOf(zoom);
  const tools = isPaged ? (
    <>
      {pager}
      <div className="docv-group">
        <button
          type="button"
          className="vid-btn"
          aria-label="축소"
          disabled={zoomIndex <= 0}
          onClick={() => setZoom(DOCUMENT_ZOOMS[zoomIndex - 1] ?? zoom)}
        >
          <Icon name="minus" size={17} />
        </button>
        <button
          type="button"
          className="vid-btn docv-num"
          aria-label="원래 크기로"
          data-testid="document-zoom"
          onClick={() => setZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          className="vid-btn"
          aria-label="확대"
          disabled={zoomIndex >= DOCUMENT_ZOOMS.length - 1}
          onClick={() => setZoom(DOCUMENT_ZOOMS[zoomIndex + 1] ?? zoom)}
        >
          <Icon name="plus" size={17} />
        </button>
      </div>
    </>
  ) : (
    content && (
      <>
        {content.type === 'markdown' && (
          <div className="docv-seg" role="group" aria-label="보기 방식">
            <button
              type="button"
              className={showsSource ? '' : 'active'}
              aria-pressed={!showsSource}
              onClick={() => setShowsSource(false)}
            >
              서식
            </button>
            <button
              type="button"
              className={showsSource ? 'active' : ''}
              aria-pressed={showsSource}
              onClick={() => setShowsSource(true)}
            >
              원문
            </button>
          </div>
        )}
        {text && (
          <button
            type="button"
            className={`vid-btn${wrap ? ' on' : ''}`}
            aria-pressed={wrap}
            data-testid="document-wrap"
            onClick={() => setWrap((current) => !current)}
          >
            <Icon name="wrapText" size={17} />
            <span>줄바꿈</span>
          </button>
        )}
        <div className="docv-group">
          <span className="docv-type">
            <Icon name="letterSize" size={18} />
          </span>
          <button
            type="button"
            className="vid-btn"
            aria-label="글자 작게"
            disabled={fontSize <= FONT_MIN}
            onClick={() => setFontSize((current) => current - 1)}
          >
            <Icon name="minus" size={17} />
          </button>
          <span className="docv-num short" data-testid="document-font-size">
            {fontSize}
          </span>
          <button
            type="button"
            className="vid-btn"
            aria-label="글자 크게"
            disabled={fontSize >= FONT_MAX}
            onClick={() => setFontSize((current) => current + 1)}
          >
            <Icon name="plus" size={17} />
          </button>
        </div>
      </>
    )
  );

  return (
    <div
      className={`docv full${mobile ? ' mobile' : ''}`}
      data-testid="document-viewer"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="docv-bar top">
        <div className="docv-group name">
          <button
            type="button"
            className="vid-btn"
            aria-label="전체화면 나가기"
            onClick={() => setFullscreen(false)}
          >
            <Icon name="arrowLeft" size={20} />
          </button>
          {isPaged && !mobile && (
            <button
              type="button"
              className={`vid-btn${thumbs ? ' on' : ''}`}
              aria-label="쪽 미리보기"
              aria-pressed={thumbs}
              onClick={() => setThumbs((current) => !current)}
            >
              <Icon name="panelLeft" size={18} />
            </button>
          )}
          <span className="docv-name">{file.originalName}</span>
        </div>
        <div className="docv-group tools">
          {!mobile && tools}
          {content && !isPaged && <CopyButton copy={wholeText} withLabel={!mobile} />}
          {!mobile && (
            <button
              type="button"
              className="vid-btn"
              aria-label="전체화면 종료"
              onClick={() => setFullscreen(false)}
            >
              <Icon name="minimize" size={18} />
            </button>
          )}
        </div>
      </div>
      <div key="body" className="docv-body">
        {body}
      </div>
      {mobile && content && <div className="docv-bar">{tools}</div>}
    </div>
  );
}
