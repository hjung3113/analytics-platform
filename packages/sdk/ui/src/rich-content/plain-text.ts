// One plain-text derivation for a rich-content doc, shared by the composer's
// character counter and the server's length rule so both count the same text
// (#3763). This is a verbatim copy of
// `packages/feature/shared/src/rich-content/plain-text.ts`: ADR-0016 forbids
// `@ap/ui` from importing `@ap/feature-shared`, and the assembly test
// `apps/platform-web/src/__tests__/assembly/rich-content-plain-text-parity.test.ts`
// runs both on the shared fixtures.
//
// Rule: text nodes are concatenated, hard breaks become `\n`, marks and attrs
// are ignored, block nodes (paragraph, listItem, codeBlock, heading) are
// separated by `\n`, and the result is trimmed. Nodes that carry no text of
// their own (mention, attachmentRef, image) contribute nothing.

import type { TipTapDoc } from './RichEditor';

const BLOCK_NODE_TYPES: Readonly<Record<string, true>> = {
  paragraph: true,
  listItem: true,
  codeBlock: true,
  heading: true,
};

interface RichNode {
  type?: unknown;
  text?: unknown;
  content?: unknown;
}

function isRichNode(value: unknown): value is RichNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function richContentPlainText(doc: TipTapDoc): string {
  const blocks: string[] = [];
  let current = '';

  const flush = (): void => {
    if (current !== '') {
      blocks.push(current);
      current = '';
    }
  };

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    if (!isRichNode(value)) return;

    if (typeof value.text === 'string') {
      current += value.text;
      return;
    }
    if (value.type === 'hardBreak') {
      current += '\n';
      return;
    }
    const isBlock = typeof value.type === 'string' && value.type in BLOCK_NODE_TYPES;
    if (isBlock) flush();
    visit(value.content);
    if (isBlock) flush();
  };

  visit(doc);
  flush();
  return blocks.join('\n').trim();
}
