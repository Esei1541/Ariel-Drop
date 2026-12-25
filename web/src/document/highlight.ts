import { extensionOf } from './documentTypes';

/** Colour classes of the design: names, attributes, strings, numbers and comments. */
export type TokenKind = 'tag' | 'attr' | 'str' | 'num' | 'com';

export interface Token {
  text: string;
  kind: TokenKind | null;
}

/** What a line leaves open for the next one: a comment, a string or a tag. */
export type LineState = null | { until: string; kind: 'com' | 'str' } | 'tag';

interface CodeRules {
  line: string[];
  block: Array<[string, string]>;
  quotes: string[];
  /** Quotes that go on over several lines. */
  longQuotes: string[];
  keywords: ReadonlySet<string>;
  ignoreCase?: boolean;
}

type Language = 'markup' | 'json' | CodeRules;

const words = (list: string) => new Set(list.split(' '));
const SLASH: Pick<CodeRules, 'line' | 'block'> = { line: ['//'], block: [['/*', '*/']] };

const JS_WORDS = words(
  'as async await break case catch class const continue debugger default delete do else enum export ' +
    'extends false finally for from function get if implements import in instanceof interface let new ' +
    'null of private protected public readonly return set static super switch this throw true try type ' +
    'typeof undefined var void while yield',
);
const C_WORDS = words(
  'abstract alignas auto base bool boolean break byte case catch chan char class const constexpr ' +
    'continue decimal default defer delegate delete do double else enum event explicit export extends ' +
    'extern false final finally fixed float fn for foreach friend func go goto if impl implements import ' +
    'in inline int interface internal is let lock long loop map match mod mut namespace native new nil ' +
    'null nullptr object operator out override package params private protected pub public range readonly ' +
    'ref return sealed select self short signed sizeof static string struct super switch synchronized ' +
    'template this throw throws trait transient true try type typedef typename union unsafe unsigned use ' +
    'using var virtual void volatile where while',
);
const KOTLIN_WORDS = words(
  'abstract actual annotation as async await break by catch class companion const constructor continue ' +
    'data def do dynamic else enum expect extension external false final finally for fun func get guard if ' +
    'import in init inline inner interface internal is lateinit let nil null object open operator out ' +
    'override package private protected protocol public return sealed self set static struct super suspend ' +
    'switch this throw throws true try typealias val var vararg when where while',
);
const SCRIPT_WORDS = words(
  'and as assert async await begin break case class continue def del do done echo elif else elsif end ' +
    'ensure esac except export false False fi finally for from function global if import in is lambda ' +
    'local module next nil None nonlocal not null or param pass raise require rescue return self set then ' +
    'true True try undef unless until when while with yield',
);
const PHP_WORDS = words(
  'abstract and array as break case catch class const continue default do echo else elseif extends false ' +
    'final finally fn for foreach function global if implements include instanceof interface match ' +
    'namespace new null or private protected public readonly require require_once return static switch ' +
    'this throw trait true try use var while yield',
);
const SQL_WORDS = words(
  'add all alter and as asc begin between by case check column commit constraint create cross database ' +
    'default delete desc distinct drop else end exists false foreign from full group having if in index ' +
    'inner insert into is join key left like limit not null offset on or order outer primary references ' +
    'returning right rollback select set table then transaction trigger true union unique update values ' +
    'view when where with',
);
const BATCH_WORDS = words(
  'call cd copy defined del do echo else endlocal errorlevel exist exit for goto if in mkdir move not off ' +
    'on pause rd set setlocal shift start',
);
const VALUE_WORDS = words('false no null off on true yes');
const NO_WORDS: ReadonlySet<string> = new Set();

const JS: CodeRules = { ...SLASH, quotes: ['"', "'"], longQuotes: ['`'], keywords: JS_WORDS };
const C: CodeRules = { ...SLASH, quotes: ['"', "'"], longQuotes: ['`'], keywords: C_WORDS };
const KOTLIN: CodeRules = { ...SLASH, quotes: ['"', "'"], longQuotes: ['"""'], keywords: KOTLIN_WORDS };
const PYTHON: CodeRules = { line: ['#'], block: [], quotes: ['"', "'"], longQuotes: ['"""', "'''"], keywords: SCRIPT_WORDS };
const SCRIPT: CodeRules = { line: ['#'], block: [], quotes: ['"', "'"], longQuotes: [], keywords: SCRIPT_WORDS };
const VALUES: CodeRules = { line: ['#'], block: [], quotes: ['"', "'"], longQuotes: [], keywords: VALUE_WORDS };
const INI: CodeRules = { ...VALUES, line: ['#', ';'], ignoreCase: true };

const LANGUAGES: Record<string, Language> = {
  html: 'markup', htm: 'markup', xml: 'markup',
  json: 'json', jsonl: 'json',
  js: JS, mjs: JS, cjs: JS, jsx: JS, ts: JS, tsx: JS,
  java: C, rs: C, go: C, c: C, h: C, cpp: C, hpp: C, cs: C,
  kt: KOTLIN, kts: KOTLIN, swift: KOTLIN, gradle: KOTLIN,
  php: { ...SLASH, line: ['//', '#'], quotes: ['"', "'"], longQuotes: [], keywords: PHP_WORDS },
  css: { line: [], block: [['/*', '*/']], quotes: ['"', "'"], longQuotes: [], keywords: NO_WORDS },
  scss: { ...SLASH, quotes: ['"', "'"], longQuotes: [], keywords: NO_WORDS },
  py: PYTHON, rb: SCRIPT, sh: SCRIPT, bash: SCRIPT,
  ps1: { ...SCRIPT, block: [['<#', '#>']], ignoreCase: true },
  bat: { line: ['REM ', '::'], block: [], quotes: ['"'], longQuotes: [], keywords: BATCH_WORDS, ignoreCase: true },
  sql: { line: ['--'], block: [['/*', '*/']], quotes: ["'", '"'], longQuotes: [], keywords: SQL_WORDS, ignoreCase: true },
  yaml: VALUES, yml: VALUES, toml: VALUES, properties: VALUES,
  ini: INI, conf: INI, cfg: INI,
};

export type Highlighter = (line: string, state: LineState) => { tokens: Token[]; state: LineState };

class TokenList {
  readonly tokens: Token[] = [];
  add(text: string, kind: TokenKind | null): void {
    if (text === '') return;
    const last = this.tokens.at(-1);
    if (last && last.kind === kind) last.text += text;
    else this.tokens.push({ text, kind });
  }
}

/** Continues a comment or string that an earlier line opened. Returns where it ends. */
function finishOpen(line: string, open: { until: string; kind: 'com' | 'str' }, out: TokenList): number {
  const end = line.indexOf(open.until);
  if (end < 0) {
    out.add(line, open.kind);
    return -1;
  }
  out.add(line.slice(0, end + open.until.length), open.kind);
  return end + open.until.length;
}

const highlightMarkup: Highlighter = (line, state) => {
  const out = new TokenList();
  let at = 0;
  let inTag = state === 'tag';
  if (state !== null && state !== 'tag') {
    at = finishOpen(line, state, out);
    if (at < 0) return { tokens: out.tokens, state };
    inTag = state.kind === 'str';
  }
  while (at < line.length) {
    const rest = line.slice(at);
    if (!inTag) {
      if (rest.startsWith('<!--')) {
        const end = rest.indexOf('-->', 4);
        if (end < 0) {
          out.add(rest, 'com');
          return { tokens: out.tokens, state: { until: '-->', kind: 'com' } };
        }
        out.add(rest.slice(0, end + 3), 'com');
        at += end + 3;
        continue;
      }
      const open = /^<[/!?]?[A-Za-z][\w:.-]*/.exec(rest);
      if (open) {
        out.add(open[0], 'tag');
        at += open[0].length;
        inTag = true;
        continue;
      }
      const next = rest.indexOf('<', 1);
      out.add(next < 0 ? rest : rest.slice(0, next), null);
      at = next < 0 ? line.length : at + next;
      continue;
    }
    const close = /^[/?]?>/.exec(rest);
    if (close) {
      out.add(close[0], 'tag');
      at += close[0].length;
      inTag = false;
      continue;
    }
    const quote = rest[0];
    if (quote === '"' || quote === "'") {
      const end = rest.indexOf(quote, 1);
      if (end < 0) {
        out.add(rest, 'str');
        return { tokens: out.tokens, state: { until: quote, kind: 'str' } };
      }
      out.add(rest.slice(0, end + 1), 'str');
      at += end + 1;
      continue;
    }
    const name = /^[^\s"'=<>/?]+/.exec(rest);
    out.add(name ? name[0] : (quote as string), name ? 'attr' : null);
    at += name ? name[0].length : 1;
  }
  return { tokens: out.tokens, state: inTag ? 'tag' : null };
};

const JSON_TOKEN = /("(?:[^"\\]|\\.)*"?)(\s*:)?|-?\b\d[\d.]*(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b/g;

const highlightJson: Highlighter = (line) => {
  const out = new TokenList();
  let at = 0;
  for (const match of line.matchAll(JSON_TOKEN)) {
    out.add(line.slice(at, match.index), null);
    const [text, string, colon] = match;
    if (string === undefined) out.add(text, 'num');
    else {
      out.add(string, colon === undefined ? 'str' : 'tag');
      out.add(colon ?? '', null);
    }
    at = match.index + text.length;
  }
  out.add(line.slice(at), null);
  return { tokens: out.tokens, state: null };
};

function startsWith(line: string, at: number, mark: string, ignoreCase = false): boolean {
  const part = line.substr(at, mark.length);
  return ignoreCase ? part.toLowerCase() === mark.toLowerCase() : part === mark;
}

const WORD = /[A-Za-z_$][\w$]*/y;
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\w*%?/y;

function highlightCode(rules: CodeRules): Highlighter {
  return (line, state) => {
    const out = new TokenList();
    let at = 0;
    if (state !== null && state !== 'tag') {
      at = finishOpen(line, state, out);
      if (at < 0) return { tokens: out.tokens, state };
    }
    scan: while (at < line.length) {
      const afterSpace = at === 0 || /[\s;{}()[\],]/.test(line[at - 1] as string);
      for (const mark of rules.line) {
        // `#` and the like inside a word or an address start no comment.
        if (startsWith(line, at, mark, rules.ignoreCase) && (mark === '//' ? line[at - 1] !== ':' : afterSpace)) {
          out.add(line.slice(at), 'com');
          break scan;
        }
      }
      for (const [open, close] of rules.block) {
        if (!startsWith(line, at, open)) continue;
        const end = line.indexOf(close, at + open.length);
        if (end < 0) {
          out.add(line.slice(at), 'com');
          return { tokens: out.tokens, state: { until: close, kind: 'com' } };
        }
        out.add(line.slice(at, end + close.length), 'com');
        at = end + close.length;
        continue scan;
      }
      for (const quote of rules.longQuotes) {
        if (!startsWith(line, at, quote)) continue;
        const end = line.indexOf(quote, at + quote.length);
        if (end < 0) {
          out.add(line.slice(at), 'str');
          return { tokens: out.tokens, state: { until: quote, kind: 'str' } };
        }
        out.add(line.slice(at, end + quote.length), 'str');
        at = end + quote.length;
        continue scan;
      }
      const char = line[at] as string;
      if (rules.quotes.includes(char)) {
        let end = at + 1;
        while (end < line.length && line[end] !== char) end += line[end] === '\\' ? 2 : 1;
        // A quote without an end, as in `don't`, is no string.
        if (end < line.length) {
          out.add(line.slice(at, end + 1), 'str');
          at = end + 1;
          continue;
        }
      }
      WORD.lastIndex = at;
      const word = WORD.exec(line)?.[0];
      if (word !== undefined) {
        const known = rules.keywords.has(word) || (rules.ignoreCase && rules.keywords.has(word.toLowerCase()));
        out.add(word, known ? 'tag' : null);
        at += word.length;
        continue;
      }
      NUMBER.lastIndex = at;
      const number = NUMBER.exec(line)?.[0];
      if (number !== undefined) {
        out.add(number, 'num');
        at += number.length;
        continue;
      }
      out.add(char, null);
      at += 1;
    }
    return { tokens: out.tokens, state: null };
  };
}

/** Null for plain text, which has no colours. */
export function highlighterFor(fileName: string): Highlighter | null {
  const language = LANGUAGES[extensionOf(fileName)];
  if (language === undefined) return null;
  if (language === 'markup') return highlightMarkup;
  return language === 'json' ? highlightJson : highlightCode(language);
}
