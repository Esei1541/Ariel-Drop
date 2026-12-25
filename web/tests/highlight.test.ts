import { describe, expect, it } from 'vitest';
import { highlighterFor, type LineState } from '../src/document/highlight';

// HighlightTest.kt of the Android app holds the same samples.

/** `kind:text` of every coloured part, line by line. */
function colours(fileName: string, text: string): string[] {
  const highlight = highlighterFor(fileName)!;
  let state: LineState = null;
  return text.split('\n').flatMap((line) => {
    const result = highlight(line, state);
    state = result.state;
    expect(result.tokens.map((token) => token.text).join('')).toBe(line);
    return result.tokens.filter((token) => token.kind).map((token) => `${token.kind}:${token.text}`);
  });
}

describe('highlight', () => {
  it('leaves plain text alone', () => {
    for (const name of ['a.txt', 'a.log', 'a.csv', 'a.md', 'LICENSE']) expect(highlighterFor(name)).toBeNull();
  });

  it('colours HTML, also over several lines', () => {
    expect(colours('a.html', '<!doctype html>\n<img src="a.jpg"\n  alt=\'b\' hidden/> 1 < 2')).toEqual([
      'tag:<!doctype', 'attr:html', 'tag:>', 'tag:<img', 'attr:src', 'str:"a.jpg"', 'attr:alt', "str:'b'",
      'attr:hidden', 'tag:/>',
    ]);
    expect(colours('a.xml', '<!-- one\ntwo --><a>x</a>')).toEqual([
      'com:<!-- one', 'com:two -->', 'tag:<a>', 'tag:</a>',
    ]);
  });

  it('tells names from values in JSON', () => {
    expect(colours('a.json', '{"a:b": "c", "d" : [1, -2.5e3, true, null, "\\"x"]}')).toEqual([
      'tag:"a:b"', 'str:"c"', 'tag:"d"', 'num:1', 'num:-2.5e3', 'num:true', 'num:null', 'str:"\\"x"',
    ]);
  });

  it.each([
    ['a.ts', "const a = 'x'; // https://b\nlet s = `1\n2`; /* c\nd */ 0xff", ['tag:const', "str:'x'", 'com:// https://b', 'tag:let', 'str:`1', 'str:2`', 'com:/* c', 'com:d */', 'num:0xff']],
    ['a.kt', 'val url = "https://a" // b', ['tag:val', 'str:"https://a"', 'com:// b']],
    ['a.py', 'def f(): # don\'t\n  """a\n  b""" + 1', ['tag:def', "com:# don't", 'str:"""a', 'str:  b"""', 'num:1']],
    ['a.sh', 'echo "$#" a#b #c', ['tag:echo', 'str:"$#"', 'com:#c']],
    ['a.sql', "SELECT 1 -- a\nFROM t WHERE x = 'y'", ['tag:SELECT', 'num:1', 'com:-- a', 'tag:FROM', 'tag:WHERE', "str:'y'"]],
    ['a.ini', '; a\nk = true', ['com:; a', 'tag:true']],
    ['a.bat', 'rem a\n@echo OFF', ['com:rem a', 'tag:echo', 'tag:OFF']],
    ['a.css', 'a { width: 10px; } /* b */', ['num:10px', 'com:/* b */']],
    ['a.yml', "a: it's # b\nc: 3", ['com:# b', 'num:3']],
  ])('colours %s', (name, text, expected) => {
    expect(colours(name, text)).toEqual(expected);
  });
});
