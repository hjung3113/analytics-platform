import type { HighlightTarget } from './barHighlight';

export const HIGHLIGHT_COLORS = [1, 2, 3, 4, 5] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];
export const MAX_HIGHLIGHT_LINES = 50;

export type HighlightLine = {
  readonly id: string;
  readonly target: HighlightTarget;
  readonly color: HighlightColor;
  readonly off: boolean;
};

export type HighlightList = {
  readonly lines: readonly HighlightLine[];
  readonly grey: boolean;
};

export const EMPTY_HIGHLIGHT_LIST: HighlightList = { lines: [], grey: false };

export type AddHighlightResult =
  | { readonly status: 'added' | 'shown' | 'existing'; readonly list: HighlightList; readonly line: HighlightLine }
  | { readonly status: 'full'; readonly list: HighlightList; readonly line?: undefined };

let nextLineId = 0;
const createLineId = () => `hl-${++nextLineId}`;

function pickColor(lines: readonly HighlightLine[]): HighlightColor {
  const counts = [0, 0, 0, 0, 0, 0];
  for (const line of lines) counts[line.color] = (counts[line.color] ?? 0) + 1;
  let best: HighlightColor = 1;
  for (const color of HIGHLIGHT_COLORS) {
    if ((counts[color] ?? 0) < (counts[best] ?? 0)) best = color;
  }
  return best;
}

export function addHighlight(list: HighlightList, target: HighlightTarget): AddHighlightResult {
  const existing = list.lines.find(
    line => line.target.field === target.field && line.target.value === target.value,
  );
  if (existing) {
    if (!existing.off) return { status: 'existing', list, line: existing };
    const line: HighlightLine = { ...existing, off: false };
    return {
      status: 'shown',
      list: { ...list, lines: list.lines.map(item => item.id === existing.id ? line : item) },
      line,
    };
  }
  if (list.lines.length >= MAX_HIGHLIGHT_LINES) return { status: 'full', list };
  const line: HighlightLine = { id: createLineId(), target, color: pickColor(list.lines), off: false };
  return { status: 'added', list: { ...list, lines: [line, ...list.lines] }, line };
}

export function moveHighlight(list: HighlightList, id: string, beforeId: string | null): HighlightList {
  const from = list.lines.findIndex(line => line.id === id);
  const item = list.lines[from];
  if (!item || id === beforeId) return list;
  if (beforeId === null) {
    if (from === list.lines.length - 1) return list;
    const lines = list.lines.filter((_, i) => i !== from);
    lines.push(item);
    return { ...list, lines };
  }
  const to = list.lines.findIndex(line => line.id === beforeId);
  if (to < 0 || from === to - 1) return list;
  const lines = list.lines.filter((_, i) => i !== from);
  lines.splice(from < to ? to - 1 : to, 0, item);
  return { ...list, lines };
}

export function recolorHighlight(list: HighlightList, id: string, color: HighlightColor): HighlightList {
  const index = list.lines.findIndex(line => line.id === id);
  const current = list.lines[index];
  if (!current || current.color === color) return list;
  return { ...list, lines: list.lines.map((line, i) => i === index ? { ...line, color } : line) };
}

export function setHighlightOff(list: HighlightList, id: string, off: boolean): HighlightList {
  const index = list.lines.findIndex(line => line.id === id);
  const current = list.lines[index];
  if (!current || current.off === off) return list;
  return { ...list, lines: list.lines.map((line, i) => i === index ? { ...line, off } : line) };
}

export function removeHighlight(list: HighlightList, id: string): HighlightList {
  if (!list.lines.some(line => line.id === id)) return list;
  return { ...list, lines: list.lines.filter(line => line.id !== id) };
}

export function setHighlightGrey(list: HighlightList, grey: boolean): HighlightList {
  if (list.grey === grey) return list;
  return { ...list, grey };
}
