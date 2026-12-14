import { Controls, Description, Primary, Stories, Subtitle, Title, Unstyled } from '@storybook/addon-docs/blocks';
import { parse, postprocess, preprocess } from 'micromark';
import { rules, sources } from 'virtual:design-sources';
import type { Doc } from '../.storybook/design-sources';

/** Design rules use explicit IDs. Contract and ADR citations use their existing phrase lookup. */
export type Quote = [kind: 'rule', id: string] | [doc: Doc, phrase: string];
export const REPO = 'https://github.com/hjung3113/analytics-platform/blob/main/';
/** Shown instead of invented rules when the design files hold no sentence to quote (owner decision, #2828). */
export const NO_RULE = '문서화된 사용 규칙 없음 — 규칙이 필요하면 DESIGN.md 또는 docs/contract에 먼저 추가';

/** A document's whole text: its § files in index row order, joined with a line break. */
export function text(doc: Doc): string {
  return sources[doc].map(part => part.text).join('\n');
}

/**
 * The first part of `doc` with a block (a paragraph, list item, heading, table row or code line, its wrapped lines joined) that holds `phrase`:
 * that block's table cell or sentence, links reduced to their text and bold marks dropped, and the § file it comes from.
 * `text` is null when the source no longer says it; `file` is then the document's first file, so a missing quote still links somewhere real.
 */
export function cite([doc, phrase]: Quote): { text: string | null; file: string; anchor?: string } {
  if (doc === 'rule') {
    const rule = Object.hasOwn(rules, phrase) ? rules[phrase] : undefined;
    if (!rule) return { text: null, file: 'DESIGN.md' };
    const line = sources[rule.file as Doc][0].text.split(/\r?\n/)[rule.line];
    return { text: quoteIn(line, rule.phrase), file: rule.file, anchor: rule.anchor };
  }
  for (const { file, text: content } of sources[doc]) {
    const text = quoteIn(content, phrase);
    if (text !== null) return { text, file };
  }
  return { text: null, file: sources[doc][0].file };
}

function quoteIn(content: string, phrase: string): string | null {
  const block = blocks(content).find(block => block.includes(phrase));
  if (!block) return null;
  const parts = block.startsWith('|') ? block.split('|') : block.split(/(?<=\.)\s+/);
  return parts.find(part => part.includes(phrase))!.trim().replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replaceAll('**', '');
}

const blockCache = new Map<string, string[]>();

/**
 * The blocks of a document part that a quote can come from, in reading order. micromark (CommonMark) says which lines form one block:
 * a paragraph, a list item's paragraph or a heading is one block with its wrapped lines joined by one space; a paragraph that is a table
 * gives one block per row; each line of a fenced or indented code block is its own block and fence markers are none. List markers,
 * continuation indentation and blockquote markers are dropped. Parsed once per part.
 */
export function blocks(content: string): string[] {
  const cached = blockCache.get(content);
  if (cached) return cached;
  const out: string[] = [];
  const rawLines = content.split(/\r?\n/);
  const prefix = new Map<number, number>(); // line number → characters of list and blockquote prefix before the text
  let open: { code: true } | { code: false; type: string; first: number; last: number } | null = null;
  let codeLines: string[] = [];
  let codeLine = '';
  const closeCodeLine = () => { if (codeLine.trim()) codeLines.push(codeLine.trim()); codeLine = ''; };
  for (const [kind, token, context] of postprocess(parse().document().write(preprocess()(content, undefined, true)))) {
    if (kind === 'enter' && /^(listItemPrefix|listItemIndent|blockQuotePrefix)$/.test(token.type)) {
      prefix.set(token.start.line, (prefix.get(token.start.line) ?? 0) + context.sliceSerialize(token).length);
      continue;
    }
    if (open?.code) {
      if (kind === 'exit' && /^(codeFenced|codeIndented)$/.test(token.type)) { closeCodeLine(); out.push(...codeLines); open = null; }
      else if (kind === 'enter' && token.type === 'codeFlowValue') codeLine += context.sliceSerialize(token);
      else if (token.type === 'lineEnding') closeCodeLine();
      continue;
    }
    if (kind === 'enter' && /^(codeFenced|codeIndented)$/.test(token.type)) { open = { code: true }; codeLines = []; codeLine = ''; continue; }
    if (kind === 'enter' && /^(paragraph|atxHeading|setextHeading)$/.test(token.type)) { open = { code: false, type: token.type, first: token.start.line, last: token.end.line }; continue; }
    if (!open || kind !== 'exit' || token.type !== open.type) continue;
    // A setext heading's token includes its underline line, which is not its text.
    const count = (open.type === 'setextHeading' ? open.last - 1 : open.last) - open.first + 1;
    const first = open.first;
    const lines = rawLines.slice(first - 1, first - 1 + count).map((text, i) => text.slice(prefix.get(first + i) ?? 0).trim()).filter(Boolean);
    if (open.type === 'paragraph' && lines[0]?.startsWith('|')) out.push(...lines);
    else out.push(open.type === 'paragraph' ? lines.join(' ') : lines.join(' ').replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, ''));
    open = null;
  }
  blockCache.set(content, out);
  return out;
}

function Rules({ title, quotes }: { title: string; quotes: Quote[] }) {
  return <div className="min-w-0 flex-1 rounded-md border border-border-subtle p-4">
    <h4 className="t-card-title mb-2">{title}</h4>
    {quotes.length === 0 ? <p className="text-sm text-text-secondary">{NO_RULE}</p> : <ul className="space-y-2 text-sm">{quotes.map(q => {
      const { text, file, anchor } = cite(q);
      return <li key={q[1]} className={text ? 'text-text-primary' : 'text-text-danger'}>
        {text ?? `원문에서 사라진 문장: ${q[1]}`} <a className="t-caption text-text-muted" href={REPO + file + (anchor ? `#${anchor}` : '')}>{q[0] === 'rule' ? 'DESIGN.md' : file}</a>
      </li>;
    })}</ul>}
  </div>;
}

/** 사용 지침: Do/Don't lines quoted from DESIGN.md and docs/contract at build time (no second copy of a rule); an empty list shows `NO_RULE`. */
export function Guidance({ dos, donts }: { dos: Quote[]; donts: Quote[] }) {
  return <Unstyled><section className="my-6">
    <h3 className="t-section-title mb-3">사용 지침</h3>
    {dos.length + donts.length === 0
      ? <p className="rounded-md border border-border-subtle p-4 text-sm text-text-secondary">{NO_RULE}</p>
      : <div className="flex gap-4"><Rules title="Do" quotes={dos} /><Rules title="Don't" quotes={donts} /></div>}
  </section></Unstyled>;
}

/** Autodocs page of a component: overview, primary story, Props, 사용 지침 and every story. */
export const guidedPage = (dos: Quote[] = [], donts: Quote[] = []) => function GuidedPage() {
  return <><Title /><Subtitle /><Description /><Primary /><Controls /><Guidance dos={dos} donts={donts} /><Stories /></>;
};
