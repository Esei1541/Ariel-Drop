import type { Token, Tokens } from 'marked';

const LINK = /^(?:https?:|mailto:)/i;

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * Makes HTML of a Markdown text. HTML inside it shows as the text it is, and pictures from elsewhere
 * as their description, so that opening a file runs and loads nothing.
 */
export async function renderMarkdown(text: string): Promise<string> {
  const [{ Marked }, { default: createPurifier }] = await Promise.all([
    import('marked'),
    import('dompurify'),
  ]);
  const marked = new Marked({
    gfm: true,
    renderer: {
      html: ({ text: html }: Tokens.HTML | Tokens.Tag) => escapeHtml(html),
      image: ({ text: description }: Tokens.Image) => escapeHtml(description),
      link({ href, tokens }: Tokens.Link) {
        const label = this.parser.parseInline(tokens as Token[]);
        return LINK.test(href)
          ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
          : label;
      },
    },
  });
  return createPurifier.sanitize(await marked.parse(text), {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['target'],
    FORBID_TAGS: ['style', 'img', 'form'],
  });
}
