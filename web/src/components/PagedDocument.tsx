import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from 'react';
import type { PDFDocumentProxy } from '../document/pdf';

export const DOCUMENT_ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/** Beyond this a page is drawn less sharp instead of taking all the memory of a phone. */
const MAX_CANVAS_PIXELS = 16_000_000;
const REDRAW_DELAY_MS = 150;

export interface PageSize {
  width: number;
  height: number;
}

interface PageProps {
  pdf: PDFDocumentProxy;
  number: number;
  size: PageSize;
  onSize: (number: number, size: PageSize) => void;
  /** Element whose view decides whether the page is drawn. */
  root: HTMLElement | null;
  /** How far outside of the view pages are drawn already. */
  margin: string;
}

/** One page, drawn while it is in view or close to it. */
function Page({ pdf, number, size, onSize, root, margin }: PageProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const page = pageRef.current;
    if (!page || !root) return undefined;
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry?.isIntersecting ?? false),
      { root, rootMargin: margin },
    );
    observer.observe(page);
    return () => observer.disconnect();
  }, [root, margin]);

  useEffect(() => {
    const page = pageRef.current;
    if (!page || !near) return undefined;
    const observer = new ResizeObserver(() => setWidth(page.clientWidth));
    observer.observe(page);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    if (!near) {
      // Gives the memory of the picture back.
      canvas.width = 0;
      canvas.height = 0;
      return undefined;
    }
    if (width === 0) return undefined;
    let cancelled = false;
    let cancelDrawing = () => {};
    const draw = async () => {
      const page = await pdf.getPage(number);
      if (cancelled) return;
      const natural = page.getViewport({ scale: 1 });
      onSize(number, { width: natural.width, height: natural.height });
      let scale = (width / natural.width) * (window.devicePixelRatio || 1);
      const pixels = natural.width * natural.height * scale * scale;
      if (pixels > MAX_CANVAS_PIXELS) scale *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
      const viewport = page.getViewport({ scale });
      // Drawn apart, so that the page does not turn blank until the sharper one is ready.
      const drawn = document.createElement('canvas');
      drawn.width = Math.max(1, Math.floor(viewport.width));
      drawn.height = Math.max(1, Math.floor(viewport.height));
      const task = page.render({ canvas: drawn, viewport });
      cancelDrawing = () => task.cancel();
      await task.promise;
      if (cancelled) return;
      canvas.width = drawn.width;
      canvas.height = drawn.height;
      canvas.getContext('2d')?.drawImage(drawn, 0, 0);
      drawn.width = 0;
      page.cleanup();
    };
    const timer = window.setTimeout(
      () => void draw().catch(() => {}),
      canvas.width > 0 ? REDRAW_DELAY_MS : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      cancelDrawing();
    };
  }, [pdf, number, near, width, onSize]);

  const landscape = size.width > size.height;
  return (
    <div
      ref={pageRef}
      className={`docv-page${landscape ? ' land' : ''}`}
      style={{ aspectRatio: `${size.width} / ${size.height}` }}
      data-testid="document-page"
    >
      <canvas ref={canvasRef} />
    </div>
  );
}

export interface PagedDocumentHandle {
  goTo: (page: number) => void;
}

interface PagedDocumentProps {
  pdf: PDFDocumentProxy;
  firstSize: PageSize;
  page: number;
  onPageChange: (page: number) => void;
  zoom: number;
  /** Changes when the frame around the document does, which has to keep the page in view. */
  frame: string;
  thumbs: boolean;
  ref?: Ref<PagedDocumentHandle>;
}

export function PagedDocument({
  pdf,
  firstSize,
  page,
  onPageChange,
  zoom,
  frame,
  thumbs,
  ref,
}: PagedDocumentProps) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [thumbList, setThumbList] = useState<HTMLDivElement | null>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<ReadonlyMap<number, PageSize>>(new Map());
  const pageRef = useRef(page);
  pageRef.current = page;
  /** Where the last jump went. Until the reader scrolls on from there, its page is the current one. */
  const jumpTopRef = useRef<number | null>(null);
  const numbers = Array.from({ length: pdf.numPages }, (_, i) => i + 1);

  const rememberSize = useCallback((number: number, size: PageSize) => {
    setSizes((current) => {
      const known = current.get(number);
      if (known && known.width === size.width && known.height === size.height) return current;
      return new Map(current).set(number, size);
    });
  }, []);

  const topOf = (number: number) => {
    const pages = pagesRef.current?.children;
    const [first, target] = [pages?.[0], pages?.[number - 1]];
    return first instanceof HTMLElement && target instanceof HTMLElement
      ? target.offsetTop - first.offsetTop
      : 0;
  };

  const goTo = useCallback(
    (number: number) => {
      if (!scroller || number < 1 || number > pdf.numPages) return;
      scroller.scrollTop = topOf(number);
      jumpTopRef.current = scroller.scrollTop;
      onPageChange(number);
    },
    [scroller, pdf, onPageChange],
  );
  useImperativeHandle(ref, () => ({ goTo }), [goTo]);

  const onScroll = () => {
    if (!scroller) return;
    const { scrollTop, clientHeight, scrollHeight } = scroller;
    if (jumpTopRef.current !== null && Math.abs(scrollTop - jumpTopRef.current) < 2) return;
    jumpTopRef.current = null;
    let current = 1;
    if (scrollTop > 1) {
      current = pdf.numPages;
      const atEnd = scrollTop + clientHeight >= scrollHeight - 2;
      while (current > 1 && !atEnd && topOf(current) > scrollTop + clientHeight * 0.4) current -= 1;
    }
    if (current !== pageRef.current) onPageChange(current);
  };

  // The frame grows and shrinks around the same document, which stays at its page.
  useLayoutEffect(() => {
    if (scroller) goTo(pageRef.current);
  }, [scroller, frame]);

  // Zooming keeps the middle of the view where it is.
  const shownZoomRef = useRef(zoom);
  const middleRef = useRef({ x: 0.5, y: 0 });
  if (scroller && shownZoomRef.current !== zoom) {
    middleRef.current = {
      x: (scroller.scrollLeft + scroller.clientWidth / 2) / scroller.scrollWidth,
      y: (scroller.scrollTop + scroller.clientHeight / 2) / scroller.scrollHeight,
    };
  }
  useLayoutEffect(() => {
    if (!scroller || shownZoomRef.current === zoom) return;
    shownZoomRef.current = zoom;
    const { x, y } = middleRef.current;
    scroller.scrollLeft = x * scroller.scrollWidth - scroller.clientWidth / 2;
    scroller.scrollTop = y * scroller.scrollHeight - scroller.clientHeight / 2;
    jumpTopRef.current = scroller.scrollTop;
  }, [scroller, zoom]);

  useEffect(() => {
    const thumb = thumbList?.children[page - 1];
    if (!thumbList || !(thumb instanceof HTMLElement)) return;
    const { scrollTop, clientHeight } = thumbList;
    if (thumb.offsetTop < scrollTop || thumb.offsetTop + thumb.offsetHeight > scrollTop + clientHeight) {
      thumbList.scrollTop = thumb.offsetTop - 16;
    }
  }, [thumbList, page]);

  return (
    <>
      {thumbs && (
        <div className="docv-thumbs" ref={setThumbList} data-testid="document-thumbs">
          {numbers.map((number) => (
            <button
              key={number}
              type="button"
              className={`docv-thumb${number === page ? ' active' : ''}`}
              aria-label={`${number}쪽`}
              aria-current={number === page ? 'page' : undefined}
              onClick={() => goTo(number)}
            >
              <Page
                pdf={pdf}
                number={number}
                size={sizes.get(number) ?? firstSize}
                onSize={rememberSize}
                root={thumbList}
                margin="100%"
              />
              <span>{number}</span>
            </button>
          ))}
        </div>
      )}
      <div
        className="docv-scroll paged"
        ref={setScroller}
        tabIndex={0}
        data-testid="document-scroll"
        onScroll={onScroll}
      >
        <div className="docv-fit">
          <div className="docv-pages" ref={pagesRef} style={{ '--zoom': zoom } as CSSProperties}>
            {numbers.map((number) => (
              <Page
                key={number}
                pdf={pdf}
                number={number}
                size={sizes.get(number) ?? firstSize}
                onSize={rememberSize}
                root={scroller}
                margin="60%"
              />
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
