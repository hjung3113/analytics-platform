// Rule: only `text` nodes give text (any other node walks its `content`, so a
// stray `text` field on a paragraph is ignored), hard breaks become `\n`, marks
// and attrs are ignored, block nodes (paragraph, listItem, codeBlock, heading)
// are separated by `\n`, an empty block in the middle stays an empty line, and
// only the ends are trimmed. Nodes that carry no text of their own (mention,
// attachmentRef, image) contribute nothing.

import type { RichContentDocument } from './sanitize.js';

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

export function richContentPlainText(doc: RichContentDocument): string {
  const blocks: string[] = [];
  let current = '';
  // Nesting depth inside block nodes. A top-level block is one line, empty or not.
  let blockDepth = 0;
  let blockContributed = false;

  const cut = (): void => {
    blocks.push(current);
    current = '';
  };

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    if (!isRichNode(value)) return;

    if (value.type === 'text') {
      if (typeof value.text === 'string') current += value.text;
      return;
    }
    if (value.type === 'hardBreak') {
      current += '\n';
      return;
    }
    const isBlock = typeof value.type === 'string' && value.type in BLOCK_NODE_TYPES;
    if (isBlock) {
      // Loose text before a top-level block ends its line.
      if (blockDepth === 0) {
        if (current !== '') cut();
        blockContributed = false;
      }
      blockDepth += 1;
    }
    visit(value.content);
    if (isBlock) {
      blockDepth -= 1;
      if (current !== '') {
        cut();
        blockContributed = true;
      } else if (blockDepth === 0 && !blockContributed) {
        // An empty block in the middle stays an empty line; the ends are trimmed below.
        cut();
      }
    }
  };

  visit(doc);
  cut();
  while (blocks.length > 0 && blocks[0] === '') blocks.shift();
  while (blocks.length > 0 && blocks[blocks.length - 1] === '') blocks.pop();
  return blocks.join('\n').trim();
}
