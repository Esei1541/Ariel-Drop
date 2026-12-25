import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { TextLoader, TextRow } from '../document/textLoader';

/** Rows in one block. The browser skips the layout of blocks out of view. */
const BLOCK_ROWS = 200;
/** How far before the end more is loaded, in heights of the view. */
const LOAD_AHEAD = 2;

const Block = memo(function Block({ rows }: { rows: TextRow[]; count: number }) {
  return (
    <div className="docv-block" style={{ '--rows': rows.length } as CSSProperties}>
      {rows.map((row, index) => (
        <div className="docv-line" key={index}>
          <i>{row.number}</i>
          <code>
            {row.tokens.length === 0
              ? ' '
              : row.tokens.map((token, at) =>
                  token.kind ? (
                    <span key={at} className={`tk-${token.kind}`}>
                      {token.text}
                    </span>
                  ) : (
                    token.text
                  ),
                )}
          </code>
        </div>
      ))}
    </div>
  );
});

interface TextDocumentProps {
  text: TextLoader;
  wrap: boolean;
  fontSize: number;
  onError: () => void;
}

export function TextDocument({ text, wrap, fontSize, onError }: TextDocumentProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(text.rows.length);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadIfNear = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    // The copy button may have read on.
    if (text.rows.length > count) {
      setCount(text.rows.length);
      return;
    }
    if (text.finished) return;
    const { scrollTop, clientHeight, scrollHeight } = scroller;
    if (scrollHeight - scrollTop - clientHeight > clientHeight * LOAD_AHEAD) return;
    text.next().then(
      () => {
        if (scrollerRef.current) setCount(text.rows.length);
      },
      () => {
        if (scrollerRef.current) onErrorRef.current();
      },
    );
  };
  useEffect(loadIfNear, [text, count, wrap, fontSize]);

  const blocks = [];
  for (let at = 0; at < count; at += BLOCK_ROWS) {
    const rows = text.rows.slice(at, Math.min(at + BLOCK_ROWS, count));
    blocks.push(<Block key={at} rows={rows} count={rows.length} />);
  }
  const lastNumber = text.rows.findLast((row) => row.number !== null)?.number ?? 1;

  return (
    <div
      className="docv-scroll paper"
      ref={scrollerRef}
      tabIndex={0}
      data-testid="document-scroll"
      onScroll={loadIfNear}
    >
      <div
        className={`docv-text${wrap ? ' wrap' : ''}`}
        data-testid="document-text"
        style={{ '--digits': String(lastNumber).length, '--doc-fs': fontSize } as CSSProperties}
      >
        {blocks}
      </div>
    </div>
  );
}
