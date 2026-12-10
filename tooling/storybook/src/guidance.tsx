import { Controls, Description, Primary, Stories, Subtitle, Title, Unstyled } from '@storybook/addon-docs/blocks';
import { sources } from 'virtual:design-sources';
import type { Doc } from '../.storybook/design-sources';

/** One quoted rule: the document and a phrase that occurs once in it. */
export type Quote = [doc: Doc, phrase: string];
export const REPO = 'https://github.com/hjung3113/analytics-platform/blob/main/';
/** Shown instead of invented rules when the design files hold no sentence to quote (owner decision, #2828). */
export const NO_RULE = '문서화된 사용 규칙 없음 — 규칙이 필요하면 DESIGN.md 또는 docs/contract에 먼저 추가';

/** A document's whole text: its § files in index row order, joined with a line break. */
export function text(doc: Doc): string {
  return sources[doc].map(part => part.text).join('\n');
}

/**
 * The first part of `doc` with a logical block (a paragraph, list item or table row, its wrapped lines joined) that holds `phrase`:
 * that block's table cell or sentence, links reduced to their text and bold marks dropped, and the § file it comes from.
 * `text` is null when the source no longer says it; `file` is then the document's first file, so a missing quote still links somewhere real.
 */
export function cite([doc, phrase]: Quote): { text: string | null; file: string } {
  for (const { file, text: content } of sources[doc]) {
    const block = blocks(content).find(block => block.includes(phrase));
    if (!block) continue;
    const parts = block.startsWith('|') ? block.split('|') : block.replace(/^[-*]\s+/, '').split(/(?<=\.)\s+/);
    return { text: parts.find(part => part.includes(phrase))!.trim().replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replaceAll('**', ''), file };
  }
  return { text: null, file: sources[doc][0].file };
}

/** The logical blocks of a document part: a blank line or a list item ends one, and a soft-wrapped line continues it. A table is one block of rows. */
function blocks(content: string): string[] {
  const out: string[] = [];
  let open = false;
  for (const line of content.split('\n')) {
    if (!line.trim()) { open = false; continue; }
    if (!open || /^[-*+]|\d+[.)]/.test(line.trimStart())) { out.push(line.trim()); open = true; } else out[out.length - 1] += ` ${line.trim()}`;
  }
  return out;
}

function Rules({ title, quotes }: { title: string; quotes: Quote[] }) {
  return <div className="min-w-0 flex-1 rounded-md border border-border-subtle p-4">
    <h4 className="t-card-title mb-2">{title}</h4>
    {quotes.length === 0 ? <p className="text-sm text-text-secondary">{NO_RULE}</p> : <ul className="space-y-2 text-sm">{quotes.map(q => {
      const { text, file } = cite(q);
      return <li key={q[1]} className={text ? 'text-text-primary' : 'text-text-danger'}>
        {text ?? `원문에서 사라진 문장: ${q[1]}`} <a className="t-caption text-text-muted" href={REPO + file}>{file}</a>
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
