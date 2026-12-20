import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

export const THINGS = [
  'main-writer', 'draft-setter', 'pane-writer', 'pane-switchSpace', 'preview-switchSpace', 'lent-output',
  'pane-buffer', 'preview-address',
  'retryScope', 'basis-notice',
  'isCurrentAt',
  'parked-filters',
  'review-start', 'review-slot', 'review-focus', 'review-toast', 'frame-submission',
] as const;

export const BOUNDARIES = [
  'departure-sync', 'departure-committed', 'leave-and-return', 'pop-away-and-back', 'same-visit-edit',
  'session-change', 'revision-same-session',
  'hidden', 'hidden-then-revealed',
  'pane-replacement',
  'precommit-acceptance',
  'control',
] as const;

export type Thing = typeof THINGS[number];
export type Boundary = typeof BOUNDARIES[number];

export type Guard =
  | 'base-parity'
  | 'K8-generation-gate'
  | 'lent-alive'
  | 'M1-entry'
  | 'M1-instance'
  | 'M2-isCurrentAt'
  | 'M3-post'
  | 'K7-notice-owner'
  | 'M4-onWritten'
  | 'M6-pending'
  | 'M6-openReview'
  | 'M6-slot-identity'
  | 'M6-originShown'
  | 'M6-originLive'
  | 'M6-handle-isOpen'
  | 'M6-frame-key'
  | 'M7-settles-always';

export type FaultId =
  | 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7'
  | 'P8' | 'P9' | 'P10' | 'P11' | 'P12' | 'P13' | 'P14';

export type Cell =
  | { expect: 'refused' | 'runs' | 'dropped' | 'settles'; guard: Guard | readonly Guard[]; fault: FaultId | readonly FaultId[] }
  | { na: string }
  | { todo: string };

type TableFile = {
  things: readonly Thing[];
  boundaries: readonly Boundary[];
  table: Record<Thing, Record<Boundary, Cell>>;
};

const __dirname = dirname(fileURLToPath(import.meta.url));
const TABLE_PATH = resolve(__dirname, 'visit-table.json');

export function loadVisitTable(): TableFile {
  return JSON.parse(readFileSync(TABLE_PATH, 'utf8')) as TableFile;
}

export const VISIT_TABLE_FILE = loadVisitTable();
export const TABLE: Record<Thing, Record<Boundary, Cell>> = VISIT_TABLE_FILE.table;

export function assertTableComplete({ allowTodo = false }: { allowTodo?: boolean } = {}) {
  expect(VISIT_TABLE_FILE.things).toEqual([...THINGS]);
  expect(VISIT_TABLE_FILE.boundaries).toEqual([...BOUNDARIES]);
  const rows = Object.keys(TABLE);
  expect(rows.sort()).toEqual([...THINGS].sort());
  let cells = 0;
  const todos: string[] = [];
  for (const thing of THINGS) {
    const row = TABLE[thing];
    expect(Object.keys(row).sort(), `boundaries for ${thing}`).toEqual([...BOUNDARIES].sort());
    for (const boundary of BOUNDARIES) {
      cells += 1;
      const cell = row[boundary];
      if ('todo' in cell) todos.push(`${thing} × ${boundary}: ${cell.todo}`);
      else if ('na' in cell) expect(cell.na.trim().length, `na reason for ${thing} × ${boundary}`).toBeGreaterThan(0);
      else {
        expect(['refused', 'runs', 'dropped', 'settles']).toContain(cell.expect);
        const guards = Array.isArray(cell.guard) ? cell.guard : [cell.guard];
        const faults = Array.isArray(cell.fault) ? cell.fault : [cell.fault];
        expect(guards.length, `guard for ${thing} × ${boundary}`).toBeGreaterThan(0);
        expect(faults.length, `fault for ${thing} × ${boundary}`).toBeGreaterThan(0);
      }
    }
  }
  expect(cells).toBe(THINGS.length * BOUNDARIES.length);
  if (!allowTodo) expect(todos, `incomplete table cells:\n${todos.join('\n')}`).toEqual([]);
}

export type WorldSnapshot = {
  url: string;
  historyIndex: number | null;
  sessionStorage: string;
  localStorage: string;
  toasts: readonly string[];
  notice: unknown;
  usageTrail: unknown;
  paneEvents: readonly string[];
  adapterWrites: readonly string[];
  openDialogs: readonly string[];
  activeTag: string | null;
};

function dumpStorage(storage: Storage): string {
  const entries: [string, string][] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null) entries.push([key, storage.getItem(key) ?? '']);
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

export function captureWorldSnapshot(extra: {
  toasts?: readonly string[];
  notice?: unknown;
  usageTrail?: unknown;
  paneEvents?: readonly string[];
  adapterWrites?: readonly string[];
  openDialogs?: readonly string[];
} = {}): WorldSnapshot {
  const state = window.history.state as { apIdx?: number } | null;
  const dialogs = extra.openDialogs ?? Array.from(document.querySelectorAll('[role="dialog"]')).map(el => el.getAttribute('aria-label') ?? el.textContent ?? '');
  const active = document.activeElement;
  return {
    url: window.location.pathname + window.location.search + window.location.hash,
    historyIndex: typeof state?.apIdx === 'number' ? state.apIdx : null,
    sessionStorage: dumpStorage(window.sessionStorage),
    localStorage: dumpStorage(window.localStorage),
    toasts: [...(extra.toasts ?? [])],
    notice: extra.notice ?? null,
    usageTrail: extra.usageTrail ?? null,
    paneEvents: [...(extra.paneEvents ?? [])],
    adapterWrites: [...(extra.adapterWrites ?? [])],
    openDialogs: [...dialogs],
    activeTag: active ? `${active.tagName}#${active.id}` : null,
  };
}
