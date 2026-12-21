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

export const KERNEL_THINGS = [
  'main-writer', 'draft-setter', 'pane-writer', 'pane-switchSpace', 'preview-switchSpace', 'lent-output',
  'pane-buffer', 'preview-address',
  'retryScope', 'basis-notice',
  'isCurrentAt',
  'parked-filters',
] as const;

export const SHELL_THINGS = [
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

export const VALID_EXPECTS = ['refused', 'runs', 'dropped', 'settles'] as const;

export const VALID_GUARDS = [
  'base-parity',
  'K8-generation-gate',
  'lent-alive',
  'M1-entry',
  'M1-instance',
  'M2-isCurrentAt',
  'M3-post',
  'K7-notice-owner',
  'M4-onWritten',
  'M6-pending',
  'M6-openReview',
  'M6-slot-identity',
  'M6-originShown',
  'M6-originLive',
  'M6-handle-isOpen',
  'M6-frame-key',
  'M7-settles-always',
] as const;

export const VALID_FAULTS = [
  'none',
  'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7',
  'P8', 'P9', 'P10', 'P11', 'P12', 'P13', 'P14',
] as const;

export type Thing = typeof THINGS[number];
export type Boundary = typeof BOUNDARIES[number];
export type Guard = typeof VALID_GUARDS[number];
export type FaultId = typeof VALID_FAULTS[number];
export type CellExpect = typeof VALID_EXPECTS[number];

export type Cell =
  | { expect: CellExpect; guard: Guard | readonly Guard[]; fault: FaultId | readonly FaultId[] }
  | { na: string }
  | { todo: string };

type TableFile = {
  things: readonly Thing[];
  boundaries: readonly Boundary[];
  table: Record<Thing, Record<Boundary, Cell>>;
};

const __dirname = dirname(fileURLToPath(import.meta.url));
const TABLE_PATH = resolve(__dirname, 'visit-table.json');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const guardSet = new Set<string>(VALID_GUARDS);
const faultSet = new Set<string>(VALID_FAULTS);
const expectSet = new Set<string>(VALID_EXPECTS);
const thingSet = new Set<string>(THINGS);
const boundarySet = new Set<string>(BOUNDARIES);

function validateStringOrList<T extends string>(
  raw: unknown,
  allowed: ReadonlySet<string>,
  label: string,
): T | T[] {
  if (typeof raw === 'string') {
    if (!allowed.has(raw)) throw new Error(`Invalid ${label}: ${String(raw)}`);
    return raw as T;
  }
  if (Array.isArray(raw) && raw.length > 0 && raw.every((item): item is string => typeof item === 'string' && allowed.has(item))) {
    return [...raw] as T[];
  }
  throw new Error(`Invalid ${label}: ${JSON.stringify(raw)}`);
}

function validateCell(raw: unknown, key: string): Cell {
  if (!isRecord(raw)) throw new Error(`Cell ${key} must be an object`);
  if ('todo' in raw) {
    if (typeof raw.todo !== 'string' || raw.todo.trim().length === 0) throw new Error(`Invalid todo in ${key}`);
    return { todo: raw.todo };
  }
  if ('na' in raw) {
    if (typeof raw.na !== 'string' || raw.na.trim().length === 0) throw new Error(`Invalid na reason in ${key}`);
    return { na: raw.na };
  }
  if (typeof raw.expect !== 'string' || !expectSet.has(raw.expect)) {
    throw new Error(`Invalid expect in ${key}: ${String(raw.expect)}`);
  }
  const guard = validateStringOrList<Guard>(raw.guard, guardSet, `guard in ${key}`);
  const fault = validateStringOrList<FaultId>(raw.fault, faultSet, `fault in ${key}`);
  const faults = Array.isArray(fault) ? fault : [fault];
  if (faults.includes('none') && (raw.expect !== 'runs' || guard !== 'base-parity')) {
    throw new Error(`Cell ${key} may use fault 'none' only for base-parity 'runs' rows`);
  }
  return { expect: raw.expect as CellExpect, guard, fault };
}

export function parseVisitTable(raw: unknown): TableFile {
  if (!isRecord(raw)) throw new Error('visit-table.json must be an object');
  if (!Array.isArray(raw.things) || raw.things.length !== THINGS.length || raw.things.some((t, i) => t !== THINGS[i])) {
    throw new Error('visit-table.json things axis mismatch');
  }
  if (!Array.isArray(raw.boundaries) || raw.boundaries.length !== BOUNDARIES.length || raw.boundaries.some((b, i) => b !== BOUNDARIES[i])) {
    throw new Error('visit-table.json boundaries axis mismatch');
  }
  if (!isRecord(raw.table)) throw new Error('visit-table.json table must be an object');
  const tableKeys = Object.keys(raw.table).sort();
  const expectedThings = [...THINGS].sort();
  if (tableKeys.length !== expectedThings.length || tableKeys.some((k, i) => k !== expectedThings[i])) {
    throw new Error('visit-table.json table rows mismatch');
  }
  const validated = {} as Record<Thing, Record<Boundary, Cell>>;
  for (const thing of THINGS) {
    const row = raw.table[thing];
    if (!isRecord(row)) throw new Error(`visit-table.json row ${thing} must be an object`);
    const bKeys = Object.keys(row).sort();
    const expectedBounds = [...BOUNDARIES].sort();
    if (bKeys.length !== expectedBounds.length || bKeys.some((k, i) => k !== expectedBounds[i])) {
      throw new Error(`visit-table.json boundaries mismatch for ${thing}`);
    }
    const rowOut = {} as Record<Boundary, Cell>;
    for (const boundary of BOUNDARIES) {
      rowOut[boundary] = validateCell(row[boundary], `${thing} × ${boundary}`);
    }
    validated[thing] = rowOut;
  }
  return { things: [...THINGS], boundaries: [...BOUNDARIES], table: validated };
}

export function loadVisitTable(): TableFile {
  return parseVisitTable(JSON.parse(readFileSync(TABLE_PATH, 'utf8')) as unknown);
}

export const VISIT_TABLE_FILE = loadVisitTable();
export const TABLE: Record<Thing, Record<Boundary, Cell>> = VISIT_TABLE_FILE.table;

export const cellKey = (thing: Thing, boundary: Boundary): string => `${thing} × ${boundary}`;

export function isExecutableCell(thing: Thing, boundary: Boundary): boolean {
  const cell = TABLE[thing][boundary];
  return !('na' in cell) && !('todo' in cell);
}

export function createCellRecorder(domain: 'kernel' | 'shell') {
  const allowed = new Set<string>(domain === 'kernel' ? KERNEL_THINGS : SHELL_THINGS);
  const executed = new Set<string>();
  return {
    executed,
    record(thing: Thing, boundary: Boundary) {
      if (!allowed.has(thing)) throw new Error(`Cell ${cellKey(thing, boundary)} does not belong to ${domain}`);
      if (!isExecutableCell(thing, boundary)) {
        throw new Error(`Cell ${cellKey(thing, boundary)} is marked na/todo and should not be recorded as executable`);
      }
      executed.add(cellKey(thing, boundary));
    },
    assertComplete() {
      const things = domain === 'kernel' ? KERNEL_THINGS : SHELL_THINGS;
      const missing: string[] = [];
      for (const thing of things) {
        for (const boundary of BOUNDARIES) {
          if (isExecutableCell(thing, boundary) && !executed.has(cellKey(thing, boundary))) {
            missing.push(cellKey(thing, boundary));
          }
        }
      }
      expect(missing, `unexecuted ${domain} cells:\n${missing.join('\n')}`).toEqual([]);
    },
  };
}

export function assertTableComplete({ allowTodo = false }: { allowTodo?: boolean } = {}) {
  expect(VISIT_TABLE_FILE.things).toEqual([...THINGS]);
  expect(VISIT_TABLE_FILE.boundaries).toEqual([...BOUNDARIES]);
  const rows = Object.keys(TABLE);
  expect(rows.sort()).toEqual([...THINGS].sort());
  let cells = 0;
  const todos: string[] = [];
  for (const thing of THINGS) {
    if (!thingSet.has(thing)) throw new Error(`Unknown thing: ${thing}`);
    const row = TABLE[thing];
    expect(Object.keys(row).sort(), `boundaries for ${thing}`).toEqual([...BOUNDARIES].sort());
    for (const boundary of BOUNDARIES) {
      if (!boundarySet.has(boundary)) throw new Error(`Unknown boundary: ${boundary}`);
      cells += 1;
      const cell = validateCell(row[boundary], cellKey(thing, boundary));
      if ('todo' in cell) todos.push(`${cellKey(thing, boundary)}: ${cell.todo}`);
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
  notice: readonly string[] | unknown;
  usageTrail: unknown;
  paneEvents: readonly string[];
  adapterWrites: readonly string[];
  openDialogs: readonly string[];
  activeElement: Element | null;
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
  const domToasts = Array.from(document.querySelectorAll('[data-toast-item]')).map(el => (el.textContent ?? '').trim());
  const domNotices = Array.from(document.querySelectorAll('[role="alert"], [role="status"]')).map(el => (el.textContent ?? '').trim());
  const dialogs = extra.openDialogs ?? Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]'))
    .map(el => el.getAttribute('aria-label') ?? el.textContent ?? '');
  return {
    url: window.location.pathname + window.location.search + window.location.hash,
    historyIndex: typeof state?.apIdx === 'number' ? state.apIdx : null,
    sessionStorage: dumpStorage(window.sessionStorage),
    localStorage: dumpStorage(window.localStorage),
    toasts: [...(extra.toasts ?? domToasts)],
    notice: extra.notice !== undefined ? extra.notice : domNotices,
    usageTrail: extra.usageTrail ?? null,
    paneEvents: [...(extra.paneEvents ?? [])],
    adapterWrites: [...(extra.adapterWrites ?? [])],
    openDialogs: [...dialogs],
    activeElement: document.activeElement,
  };
}
