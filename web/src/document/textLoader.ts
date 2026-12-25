import { TextPieceDecoder } from './decodeText';
import type { Highlighter, LineState, Token } from './highlight';
import type { DocumentBytes } from './source';

const PIECE_BYTES = 256 * 1024;
/** Longer lines are laid out in parts, since browsers take very long for a line of megabytes. */
const MAX_ROW_LENGTH = 20_000;

export interface TextRow {
  /** Null for what goes on from the row before. */
  number: number | null;
  tokens: Token[];
}

/** Reads a text piece by piece and turns it into coloured rows. */
export class TextLoader {
  /** Everything read so far. It outlives the views that show it. */
  readonly rows: TextRow[] = [];
  private readonly decoder = new TextPieceDecoder();
  private offset = 0;
  private rest = '';
  private lineNumber = 0;
  /** Rows of the last line that are out already, while the line itself goes on. */
  private restIsContinued = false;
  private state: LineState = null;
  private readonly pieces: string[] = [];
  private reading: Promise<void> | null = null;

  constructor(
    private readonly bytes: DocumentBytes,
    private readonly highlight: Highlighter | null,
  ) {}

  get finished(): boolean {
    return this.offset >= this.bytes.size && this.lineNumber > 0;
  }

  /** Reads the next rows. Calls that come meanwhile wait for the same ones. */
  next(): Promise<void> {
    this.reading ??= this.readPiece().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async readPiece(): Promise<void> {
    if (this.finished) return;
    const end = Math.min(this.offset + PIECE_BYTES, this.bytes.size);
    const piece = await this.bytes.read(this.offset, end);
    this.offset = end;
    const last = end >= this.bytes.size;
    const text = this.decoder.decode(piece, last);
    this.pieces.push(text);

    const lines = (this.rest + text).split('\n');
    this.rest = last ? '' : (lines.pop() as string);
    // The line ending of the last line opens no further one.
    if (last && lines.length > 1 && lines.at(-1) === '') lines.pop();
    for (const line of lines) this.addRows(line, true);
    if (this.rest.length >= MAX_ROW_LENGTH) {
      const whole = this.rest.length - (this.rest.length % MAX_ROW_LENGTH);
      this.addRows(this.rest.slice(0, whole), false);
      this.rest = this.rest.slice(whole);
    }
  }

  private addRows(line: string, ends: boolean): void {
    for (let at = 0; at === 0 || at < line.length; at += MAX_ROW_LENGTH) {
      const text = line.slice(at, at + MAX_ROW_LENGTH);
      let tokens: Token[] = text === '' ? [] : [{ text, kind: null }];
      if (this.highlight) ({ tokens, state: this.state } = this.highlight(text, this.state));
      const continued = at > 0 || this.restIsContinued;
      if (!continued) this.lineNumber += 1;
      this.rows.push({ number: continued ? null : this.lineNumber, tokens });
    }
    this.restIsContinued = !ends;
  }

  /** The whole text, for which this reads all that was not shown yet. */
  async wholeText(): Promise<string> {
    while (!this.finished) await this.next();
    return this.pieces.join('');
  }
}

/** Reads a whole text, as Markdown needs it at once. */
export async function readWholeText(bytes: DocumentBytes): Promise<string> {
  return new TextLoader(bytes, null).wholeText();
}
