import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';
import {
  appendSearchTag,
  listTagSearch,
  mergeSearchTags,
  type TagSearch,
} from '../utils/bundleQuery';
import { TAG_SEPARATOR } from '../utils/tags';

/**
 * Keeps an empty slot between pills reachable for the caret. It lives in the page only and never
 * gets into the search, its texts or a copy.
 */
const ANCHOR = '\u200B';
/** Longest fade over an edge that hides more of the line. */
const MAX_FADE = 8;
/** Room kept between the caret and the edges. */
const CARET_ROOM = 8;

const REMOVE_ICON =
  '<svg aria-hidden="true" class="icon" width="11" height="11" viewBox="0 0 24 24" fill="none" ' +
  'stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M18 6 6 18M6 6l12 12"/></svg>';

/** A place in the line: a slot, counted over the pills before it, and a letter of its text. */
interface Caret {
  slot: number;
  offset: number;
}

interface EditorSelection {
  start: Caret;
  end: Caret;
  focus: Caret;
  collapsed: boolean;
}

export interface TagSearchEditorHandle {
  /** Ends the letter an input method is composing, so that it cannot come back later. */
  endComposition: () => void;
  /** What is shown right now, which may be newer than the query of the last render. */
  current: () => TagSearch;
  /** Gives the field the focus at its last caret, without opening the suggestions. */
  focus: () => void;
  /** Puts a tag in place of the text at the caret. */
  insertTag: (tag: string) => void;
  /** Adds a tag of a bundle card behind the last pill. */
  appendTag: (tag: string) => void;
  clear: () => void;
}

interface TagSearchEditorProps {
  ref?: Ref<TagSearchEditorHandle>;
  search: TagSearch;
  placeholder: string;
  onChange: (search: TagSearch) => void;
  /** Reports the slot of the caret, whose text the suggestions belong to. */
  onSlotChange: (slot: number) => void;
  /** Asks to open or close the suggestions. */
  onSuggest: (open: boolean) => void;
}

function isPill(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.classList.contains('search-tag-pill');
}

function createPill(tag: string): HTMLElement {
  const pill = document.createElement('span');
  pill.className = 'tag-chip search-tag-pill';
  pill.setAttribute('contenteditable', 'false');
  pill.dataset.tag = tag;
  const label = document.createElement('span');
  label.textContent = `#${tag}`;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'tag-remove';
  remove.tabIndex = -1;
  remove.setAttribute('aria-label', `${tag} 태그 제거`);
  remove.innerHTML = REMOVE_ICON;
  pill.append(label, remove);
  return pill;
}

/** Reads pills and texts back from the page. Whatever is no pill counts as text. */
function parseNodes(nodes: Iterable<Node>): TagSearch {
  const tags: string[] = [];
  const slots = [''];
  for (const node of nodes) {
    if (isPill(node)) {
      tags.push(node.dataset.tag ?? '');
      slots.push('');
    } else {
      slots[slots.length - 1] += (node.textContent ?? '').replace(/[\u200B\r\n]/g, '');
    }
  }
  return { tags, slots };
}

function isSameSearch(a: TagSearch, b: TagSearch): boolean {
  return JSON.stringify([a.tags, a.slots]) === JSON.stringify([b.tags, b.slots]);
}

function endOf({ slots }: TagSearch): Caret {
  const slot = slots.length - 1;
  return { slot, offset: slots[slot]!.length };
}

function caretAt(editor: HTMLElement, node: Node, offset: number): Caret {
  const range = document.createRange();
  range.setStart(editor, 0);
  range.setEnd(node, offset);
  return endOf(parseNodes(range.cloneContents().childNodes));
}

function readSelection(editor: HTMLElement): EditorSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.focusNode) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
  const start = caretAt(editor, range.startContainer, range.startOffset);
  const end = caretAt(editor, range.endContainer, range.endOffset);
  return {
    start,
    end,
    focus: caretAt(editor, selection.focusNode, selection.focusOffset),
    collapsed: start.slot === end.slot && start.offset === end.offset,
  };
}

/** Fades only the edges that hide something. */
function updateFade(editor: HTMLElement) {
  const fade = (hidden: number) => (hidden <= 2 ? 0 : Math.min(MAX_FADE, Math.round(hidden)));
  const left = fade(editor.scrollLeft);
  const right = fade(editor.scrollWidth - editor.clientWidth - editor.scrollLeft);
  const mask =
    left > 0 || right > 0
      ? `linear-gradient(to right, ${left > 0 ? 'transparent' : '#000'} 0, #000 ${left}px, ` +
        `#000 calc(100% - ${right}px), ${right > 0 ? 'transparent' : '#000'} 100%)`
      : 'none';
  editor.style.setProperty('-webkit-mask-image', mask);
  editor.style.setProperty('mask-image', mask);
}

/**
 * Drives the editable line. The pills, texts and caret held here lead, and the page follows them as
 * [text, pill, text, ...]. Only typed letters go the other way: the browser puts them in, and the
 * page is read back. React renders none of the content, which would break input methods.
 */
class TagEditor {
  search: TagSearch;
  caret: Caret;
  /** An input method is composing a letter. The page must stay untouched until it is done. */
  private composing = false;
  /** The view does not follow the caret while the mouse is held down. */
  private pressed = false;
  /** Where a press beside the texts puts the caret once it turns out to be a click. */
  private clickCaret: Caret | null = null;
  /** The focus comes from here, not from the user. */
  private focusing = false;

  constructor(
    private readonly editor: HTMLElement,
    search: TagSearch,
    private readonly report: Pick<TagSearchEditorProps, 'onChange' | 'onSlotChange' | 'onSuggest'>,
  ) {
    this.search = search;
    this.caret = endOf(search);
  }

  /** Binds the native events. React has no `beforeinput` of its own. */
  connect(): () => void {
    const { editor } = this;
    const controller = new AbortController();
    const { signal } = controller;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
    ) => editor.addEventListener(type, handler, { signal });
    on('compositionstart', () => {
      this.composing = true;
    });
    on('compositionend', () => {
      this.composing = false;
      this.applyEdit();
    });
    on('beforeinput', (event) => this.handleBeforeInput(event));
    on('input', () => {
      this.report.onSuggest(true);
      this.applyEdit();
    });
    on('keydown', (event) => this.handleKeyDown(event));
    on('paste', (event) => this.handlePaste(event));
    on('copy', (event) => this.handleCopy(event));
    on('cut', (event) => this.handleCopy(event));
    on('mousedown', (event) => this.handleMouseDown(event));
    on('click', (event) => this.handleClick(event));
    on('focus', () => this.handleFocus());
    on('dragstart', (event) => event.preventDefault());
    on('drop', (event) => this.handleDrop(event));
    editor.addEventListener('scroll', () => updateFade(editor), { signal, passive: true });
    document.addEventListener('selectionchange', () => this.handleSelectionChange(), { signal });
    window.addEventListener('resize', () => this.revealCaret(), { signal });
    window.addEventListener(
      'mouseup',
      () => {
        if (!this.pressed) return;
        this.pressed = false;
        this.handleSelectionChange();
      },
      { signal },
    );
    return () => controller.abort();
  }

  /** Takes over a search that did not come from here. */
  accept(search: TagSearch) {
    if (isSameSearch(search, this.search)) return;
    this.search = search;
    this.setCaret(endOf(search));
  }

  /** Puts the held search on the page where it differs, keeping the caret of typed text. */
  sync() {
    if (this.composing) return;
    const { editor } = this;
    const { tags, slots } = this.search;
    editor.normalize();
    for (const node of editor.childNodes) {
      if (!(node instanceof Text) || node.data === ANCHOR) continue;
      for (let at = node.data.indexOf(ANCHOR); at >= 0; at = node.data.indexOf(ANCHOR)) {
        node.deleteData(at, 1);
      }
    }
    const nodes = [...editor.childNodes];
    const count = tags.length > 0 ? tags.length * 2 + 1 : Number(slots[0] !== '');
    const same =
      nodes.length === count &&
      nodes.every((node, index) =>
        index % 2 === 1
          ? isPill(node) && node.dataset.tag === tags[(index - 1) / 2]
          : node instanceof Text && node.data === (slots[index / 2] || ANCHOR),
      );
    if (same) return;
    editor.replaceChildren(
      ...(tags.length === 0
        ? [slots[0]!].filter((text) => text !== '')
        : slots.flatMap((text, index) => [
            ...(index === 0 ? [] : [createPill(tags[index - 1]!)]),
            text || ANCHOR,
          ])),
    );
    if (document.activeElement === editor) this.placeCaret();
  }

  /** Scrolls only as far as the caret lies outside of the view. */
  revealCaret() {
    const { editor } = this;
    if (editor.scrollWidth <= editor.clientWidth) {
      editor.scrollLeft = 0;
    } else {
      const x = this.caretX() - editor.getBoundingClientRect().left;
      const right = editor.clientWidth - CARET_ROOM;
      if (x < CARET_ROOM) editor.scrollLeft -= Math.ceil(CARET_ROOM - x);
      else if (x > right) editor.scrollLeft += Math.ceil(x - right);
    }
    updateFade(editor);
  }

  endComposition() {
    if (!this.composing) return;
    this.editor.blur();
    this.composing = false;
  }

  focus() {
    if (document.activeElement !== this.editor) {
      this.focusing = true;
      this.editor.focus({ preventScroll: true });
      this.focusing = false;
    }
    this.placeCaret();
  }

  insertTag(tag: string) {
    this.endComposition();
    this.focus();
    // An old tag may still hold a blank. Its words find it.
    this.insertTags(tag.split(/\s+/));
  }

  appendTag(tag: string) {
    this.endComposition();
    const next = appendSearchTag(this.search, tag);
    // Text that stays in the field keeps the caret as well.
    this.update(next, next.slots[this.caret.slot] ? this.caret : endOf(next));
    this.report.onSuggest(false);
  }

  clear() {
    this.endComposition();
    this.update({ tags: [], slots: [''] }, { slot: 0, offset: 0 });
    this.report.onSuggest(true);
    this.focus();
  }

  private setCaret(caret: Caret) {
    this.caret = caret;
    this.report.onSlotChange(caret.slot);
  }

  private update(search: TagSearch, caret: Caret) {
    this.search = search;
    this.setCaret(caret);
    this.sync();
    this.revealCaret();
    this.report.onChange(search);
  }

  /** The caret always goes behind the anchor of an empty slot. */
  private caretPoint(): [Node, number] {
    const node = this.editor.childNodes[this.caret.slot * 2];
    if (!(node instanceof Text)) return [this.editor, 0];
    return [node, node.data === ANCHOR ? 1 : Math.min(this.caret.offset, node.length)];
  }

  private placeCaret() {
    window.getSelection()?.collapse(...this.caretPoint());
    this.revealCaret();
  }

  private moveCaret(caret: Caret) {
    this.setCaret(caret);
    this.placeCaret();
  }

  private pills(): HTMLElement[] {
    return [...this.editor.querySelectorAll<HTMLElement>('.search-tag-pill')];
  }

  /** Browsers may report an empty box for a caret. The edge of the pill beside it helps out then. */
  private caretX(): number {
    const { editor } = this;
    const selection = window.getSelection();
    const live =
      document.activeElement === editor &&
      selection?.focusNode &&
      editor.contains(selection.focusNode);
    const range = document.createRange();
    if (live) range.setStart(selection.focusNode!, selection.focusOffset);
    else range.setStart(...this.caretPoint());
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.width || rect.height) return rect.left;
    const pills = this.pills();
    const before = pills[this.caret.slot - 1];
    if (before) return before.getBoundingClientRect().right;
    return (pills[0] ?? editor).getBoundingClientRect().left;
  }

  /**
   * Turns the text of the caret's slot into pills at its place and leaves the caret in the rest.
   * The suggestions close until something is typed again.
   */
  private insertTags(texts: string[], rest = '', offset = 0) {
    const { tags, slots } = this.search;
    const { slot } = this.caret;
    const added = mergeSearchTags(tags, texts).slice(tags.length);
    this.update(
      {
        tags: tags.toSpliced(slot, 0, ...added),
        slots: slots.toSpliced(slot, 1, ...added.map(() => ''), rest),
      },
      { slot: slot + added.length, offset },
    );
    this.report.onSuggest(rest !== '');
  }

  private commitSlot() {
    this.insertTags(this.search.slots[this.caret.slot]!.split(TAG_SEPARATOR));
  }

  /** Puts pasted text at the caret. With a separator in it, all of its words become pills. */
  private insertText(raw: string) {
    const text = raw.replace(/[\r\n]+/g, ' ').replaceAll(ANCHOR, '');
    const { slot, offset } = this.caret;
    const current = this.search.slots[slot]!;
    const joined = current.slice(0, offset) + text + current.slice(offset);
    if (TAG_SEPARATOR.test(joined)) {
      this.insertTags(joined.split(TAG_SEPARATOR));
      return;
    }
    this.update(
      { tags: this.search.tags, slots: this.search.slots.with(slot, joined) },
      { slot, offset: offset + text.length },
    );
    this.report.onSuggest(true);
  }

  /** Takes a pill out and joins the texts beside it, with the caret between them. */
  private removePill(index: number) {
    const { tags, slots } = this.search;
    this.update(
      {
        tags: tags.toSpliced(index, 1),
        slots: slots.toSpliced(index, 2, slots[index]! + slots[index + 1]!),
      },
      { slot: index, offset: slots[index]!.length },
    );
  }

  /** Takes the selected texts and pills out of the held search only. */
  private dropSelection({ start, end }: EditorSelection) {
    const { tags, slots } = this.search;
    const span = end.slot - start.slot;
    const joined =
      (slots[start.slot] ?? '').slice(0, start.offset) + (slots[end.slot] ?? '').slice(end.offset);
    this.search = {
      tags: tags.toSpliced(start.slot, span),
      slots: slots.toSpliced(start.slot, span + 1, joined),
    };
    this.setCaret(start);
  }

  /** Deletes a selection or what the caret touches. False leaves letters to the browser. */
  private deleteAtCaret(forward: boolean): boolean {
    const selection = readSelection(this.editor);
    if (!selection) return false;
    if (!selection.collapsed) {
      this.dropSelection(selection);
      this.update(this.search, this.caret);
      return true;
    }
    const { slot, offset } = selection.focus;
    const text = this.search.slots[slot] ?? '';
    if (offset === (forward ? text.length : 0)) {
      const index = forward ? slot : slot - 1;
      if (index >= 0 && index < this.search.tags.length) this.removePill(index);
      return true;
    }
    if ([...text].length !== 1) return false;
    // With its last letter the text node would go, and the caret would jump into another slot.
    this.update(
      { tags: this.search.tags, slots: this.search.slots.with(slot, '') },
      { slot, offset: 0 },
    );
    this.report.onSuggest(true);
    return true;
  }

  /** Reads the page after the browser changed it. A typed separator makes pills at its place. */
  private applyEdit() {
    const search = parseNodes(this.editor.childNodes);
    const read = readSelection(this.editor)?.focus ?? this.caret;
    let slot = Math.min(read.slot, search.slots.length - 1);
    if (!TAG_SEPARATOR.test(search.slots[slot]!)) {
      const split = search.slots.findIndex((text) => TAG_SEPARATOR.test(text));
      if (split >= 0) slot = split;
    }
    const text = search.slots[slot]!;
    const offset = slot === read.slot ? Math.min(read.offset, text.length) : text.length;
    const words = text.split(TAG_SEPARATOR);
    if (!this.composing && words.length > 1) {
      this.search = search;
      this.setCaret({ slot, offset });
      const rest = words.pop()!;
      this.insertTags(words, rest, Math.max(0, rest.length - (text.length - offset)));
    } else if (isSameSearch(search, this.search)) {
      // Only a composition ended. Another result would redraw the list under a press on a card.
      this.setCaret({ slot, offset });
      this.sync();
      this.revealCaret();
    } else {
      this.update(search, { slot, offset });
    }
  }

  private handleKeyDown(event: KeyboardEvent) {
    // Keys of an input method neither add nor delete pills.
    if (this.composing || event.isComposing || event.keyCode === 229) return;
    const selection = readSelection(this.editor);
    if (!selection) return;
    if (event.key === 'Backspace' || event.key === 'Delete') {
      if (this.deleteAtCaret(event.key === 'Delete')) event.preventDefault();
      return;
    }
    const { slot, offset } = selection.focus;
    if (event.key === 'Enter') {
      event.preventDefault();
      this.setCaret({ slot, offset });
      this.commitSlot();
      return;
    }
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const { slots } = this.search;
    let target: Caret | null = null;
    if (event.key === 'Home') target = { slot: 0, offset: 0 };
    else if (event.key === 'End') target = endOf(this.search);
    else if (event.key === 'ArrowLeft' && selection.collapsed && offset === 0 && slot > 0) {
      target = { slot: slot - 1, offset: slots[slot - 1]!.length };
    } else if (
      event.key === 'ArrowRight' &&
      selection.collapsed &&
      offset === slots[slot]?.length &&
      slot < slots.length - 1
    ) {
      target = { slot: slot + 1, offset: 0 };
    }
    if (target === null) return;
    event.preventDefault();
    this.moveCaret(target);
  }

  /** Keyboards of phones often name no key, so deleting and Enter are handled here as well. */
  private handleBeforeInput(event: InputEvent) {
    const { inputType, data } = event;
    if (inputType === 'insertParagraph' || inputType === 'insertLineBreak') {
      event.preventDefault();
      if (!this.composing) this.commitSlot();
    } else if (inputType.startsWith('format')) {
      event.preventDefault();
    } else if (this.composing) {
      return;
    } else if (/^delete.*(Backward|Forward)$/.test(inputType)) {
      if (this.deleteAtCaret(inputType.endsWith('Forward'))) event.preventDefault();
    } else if (inputType === 'insertText' && data) {
      // Typing over a selection with pills takes them out of the search too.
      const selection = readSelection(this.editor);
      if (!selection || selection.start.slot === selection.end.slot) return;
      event.preventDefault();
      this.dropSelection(selection);
      this.insertText(data);
      this.placeCaret();
    }
  }

  private handlePaste(event: ClipboardEvent) {
    event.preventDefault();
    const selection = readSelection(this.editor);
    if (selection) this.dropSelection(selection);
    this.insertText(event.clipboardData?.getData('text/plain') ?? '');
    // The same content again leaves the page as it is, and with it the selection.
    if (document.activeElement === this.editor) this.placeCaret();
  }

  private handleCopy(event: ClipboardEvent) {
    const selection = readSelection(this.editor);
    if (!selection) return;
    event.preventDefault();
    if (selection.collapsed) return;
    const copied = parseNodes(
      window.getSelection()!.getRangeAt(0).cloneContents().childNodes,
    );
    event.clipboardData?.setData('text/plain', listTagSearch(copied, '#').join(' '));
    if (event.type === 'cut') {
      this.dropSelection(selection);
      this.update(this.search, this.caret);
    }
  }

  /**
   * The left half of a pill belongs to the slot before it and the right half to the one behind it,
   * and the gaps between pills go the same way.
   */
  private caretFromX(x: number): { caret: Caret; onText: boolean } {
    const slot = this.pills().filter((pill) => {
      const { left, right } = pill.getBoundingClientRect();
      return (left + right) / 2 <= x;
    }).length;
    const text = this.search.slots[slot];
    const node = this.editor.childNodes[slot * 2];
    if (!text || !node) return { caret: { slot, offset: 0 }, onText: false };
    const range = document.createRange();
    range.selectNodeContents(node);
    const { left, right } = range.getBoundingClientRect();
    const offset = x < (left + right) / 2 ? 0 : text.length;
    return { caret: { slot, offset }, onText: x >= left && x <= right };
  }

  private handleMouseDown(event: MouseEvent) {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    this.clickCaret = null;
    if (event.target.closest('.tag-remove')) {
      event.preventDefault();
      return;
    }
    if (event.target.closest('.search-tag-pill')) {
      event.preventDefault();
      this.endComposition();
      const { caret } = this.caretFromX(event.clientX);
      this.editor.focus({ preventScroll: true });
      this.moveCaret(caret);
      return;
    }
    // The browser handles the press, as it may become a selection. A click corrects the slot.
    this.pressed = true;
    const { caret, onText } = this.caretFromX(event.clientX);
    if (!onText) this.clickCaret = caret;
  }

  private handleClick(event: MouseEvent) {
    const remove = event.target instanceof Element && event.target.closest('.tag-remove');
    if (remove) {
      const index = this.pills().findIndex((pill) => pill.contains(remove));
      const wasFocused = document.activeElement === this.editor;
      this.endComposition();
      if (wasFocused) this.focus();
      this.removePill(index);
      return;
    }
    const caret = this.clickCaret;
    this.clickCaret = null;
    if (caret && readSelection(this.editor)?.collapsed !== false) this.moveCaret(caret);
    this.report.onSuggest(true);
  }

  private handleFocus() {
    if (!this.focusing) this.report.onSuggest(true);
    // The Tab key continues at the last caret. A selection from before another window stays.
    const node = window.getSelection()?.focusNode;
    if (!this.pressed && (!node || node === this.editor || !this.editor.contains(node))) {
      this.placeCaret();
    }
  }

  private handleDrop(event: DragEvent) {
    event.preventDefault();
    this.setCaret(this.caretFromX(event.clientX).caret);
    this.focus();
    this.insertText(event.dataTransfer?.getData('text/plain') ?? '');
  }

  /** Follows the caret with the suggestions and the view. */
  private handleSelectionChange() {
    if (document.activeElement !== this.editor || this.composing || this.pressed) return;
    const selection = readSelection(this.editor);
    if (!selection || selection.focus.slot >= this.search.slots.length) return;
    this.setCaret(selection.focus);
    this.revealCaret();
  }
}

/** One line where tags are pills and text can be typed before, between and after them. */
export function TagSearchEditor({
  ref,
  search,
  placeholder,
  onChange,
  onSlotChange,
  onSuggest,
}: TagSearchEditorProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<TagEditor | null>(null);
  const reportRef = useRef({ onChange, onSlotChange, onSuggest });
  reportRef.current = { onChange, onSlotChange, onSuggest };
  const { tags, slots } = search;

  useLayoutEffect(() => {
    const editor = new TagEditor(elementRef.current!, { tags, slots }, {
      onChange: (next) => reportRef.current.onChange(next),
      onSlotChange: (slot) => reportRef.current.onSlotChange(slot),
      onSuggest: (open) => reportRef.current.onSuggest(open),
    });
    editorRef.current = editor;
    reportRef.current.onSlotChange(editor.caret.slot);
    return editor.connect();
    // Later searches reach the editor through the effect below.
  }, []);

  // The class for the leading text moves the first pill, so the view follows after every render.
  useLayoutEffect(() => {
    const editor = editorRef.current!;
    editor.accept({ tags, slots });
    editor.sync();
    editor.revealCaret();
  }, [slots, tags]);

  useImperativeHandle(
    ref,
    () => ({
      endComposition: () => editorRef.current?.endComposition(),
      current: () => editorRef.current!.search,
      focus: () => editorRef.current?.focus(),
      insertTag: (tag) => editorRef.current?.insertTag(tag),
      appendTag: (tag) => editorRef.current?.appendTag(tag),
      clear: () => editorRef.current?.clear(),
    }),
    [],
  );

  const isEmpty = tags.length === 0 && slots.every((text) => text === '');
  return (
    <div
      ref={elementRef}
      className={`search-inline-editor ${isEmpty ? 'is-empty' : ''} ${
        slots[0] ? 'has-lead-text' : ''
      }`}
      contentEditable
      role="textbox"
      aria-multiline="false"
      aria-label={placeholder}
      tabIndex={0}
      spellCheck={false}
      autoCapitalize="off"
      enterKeyHint="search"
      data-placeholder={placeholder}
      data-testid="download-search-input"
    />
  );
}
