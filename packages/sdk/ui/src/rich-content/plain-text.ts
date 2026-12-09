// One plain-text derivation for a rich-content doc, shared by the composer's
// character counter and the server's length rule so both count the same text
// (#3763). This mirrors `packages/sdk/contracts/src/rich-content/plain-text.ts`.
// The assembly test at `apps/platform-web/src/__tests__/assembly/rich-content-plain-text-parity.test.ts`
// checks both implementations and their results on the shared fixtures.

// Rule: only `text` nodes give text (any other node walks its `content`, so a
// stray `text` field on a paragraph is ignored), hard breaks become `\n`, marks
// and attrs are ignored, block nodes (paragraph, listItem, codeBlock, heading)
// are separated by `\n`, an empty block in the middle stays an empty line, and
// only the ends are trimmed. Nodes that carry no text of their own (mention,
// attachmentRef, image) contribute nothing.
// A table is TSV: a TAB between the cells of a row, a `\n` between rows, so the
// stored text pastes into a spreadsheet as it is.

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

// One output line. `row` marks a table row, whose leading and trailing TABs are empty cells and must survive the end trim.
interface Block {
  text: string;
  row: boolean;
}

function isRichNode(value: unknown): value is RichNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectBlocks(root: unknown): Block[] {
  const blocks: Block[] = [];
  let current = '';
  // Nesting depth inside block nodes. A top-level block is one line, empty or not.
  let blockDepth = 0;
  let blockContributed = false;

  const cut = (): void => {
    blocks.push({ text: current, row: false });
    current = '';
  };

  // A cell stays on one line so the text stays valid TSV: its blocks, hard breaks and TABs become single spaces.
  const cellText = (cell: unknown): string => {
    const inner = isRichNode(cell) && (cell.type === 'tableCell' || cell.type === 'tableHeader') ? cell.content : cell;
    return collectBlocks(inner)
      .map((block) => block.text)
      .filter((text) => text !== '')
      .join(' ')
      .replace(/[\t\r\n]+/g, ' ')
      .trim();
  };

  const visitTable = (table: RichNode): void => {
    if (current !== '') cut();
    if (!Array.isArray(table.content)) return;
    for (const child of table.content) {
      if (isRichNode(child) && child.type === 'tableRow') {
        if (current !== '') cut();
        const cells = Array.isArray(child.content) ? child.content : [];
        blocks.push({ text: cells.map(cellText).join('\t'), row: true });
        blockContributed = true;
      } else {
        // Anything else inside a table keeps its text, as in any other node.
        visit(child);
      }
    }
    if (current !== '') cut();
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
    if (value.type === 'table') {
      visitTable(value);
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
        // An empty block in the middle stays an empty line; the ends are trimmed by the caller.
        cut();
      }
    }
  };

  visit(root);
  cut();
  return blocks;
}

export function richContentPlainText(doc: TipTapDoc): string {
  const blocks = collectBlocks(doc);
  while (blocks.length > 0 && blocks[0]?.text === '') blocks.shift();
  while (blocks.length > 0 && blocks[blocks.length - 1]?.text === '') blocks.pop();
  const first = blocks[0];
  const last = blocks[blocks.length - 1];
  if (!first || !last) return '';
  // Plain `trim()`, except that the TABs of an empty first or last table cell stay.
  let text = blocks.map((block) => block.text).join('\n');
  if (!first.row) text = text.trimStart();
  if (!last.row) text = text.trimEnd();
  // Cells without any text leave only TABs and newlines: that is no content, not a table of blanks.
  return text.trim() === '' ? '' : text;
}
