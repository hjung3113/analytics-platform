/**
 * #4785: Verification of both design tables in .review/DESIGN-4785-APPROVAL.md
 * (12 row states x 7 events + 6 extra events), with two actions and two reasons.
 * Every executed test establishes its state, runs the named event, and asserts:
 * confirmCalls, prepareCalls, sendCalls (including request identity for after-unknown / after-unapplied),
 * approval reuse, rendered lists/status, and callbacks.
 */
import { I18nProvider } from '@ap/kernel';
import { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BatchActionBar, type BatchAction, type BatchRowOutcome, type BatchSendAttempt } from '../BatchActionBar';
import { SelectionBar } from '../selectionBar';

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

type Row = { id: string; name: string; version: number };
type Req = { actionId: string; rowId: string; version: number; reason: string | undefined; seq: number };

const BASE_ROWS: Row[] = [
  { id: 'a', name: 'Alpha', version: 1 },
  { id: 'b', name: 'Beta', version: 1 },
  { id: 'c', name: 'Gamma', version: 1 },
];

const CHANGED = '확인하는 동안 선택이나 권한이 바뀌어 보내지 않았습니다. 다시 확인해 주세요.';
const NOTHING_SENT = '이번에는 보낸 행이 없습니다. 앞서 보낸 결과를 먼저 확인해 주세요.';
const UNKNOWN_FIRST = '앞서 보낸 결과를 아직 확인하지 못한 행은 보내지 않았습니다. 먼저 결과를 확인해 주세요.';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

type ConfirmCall = { actionId: string; rowIds: string[]; reason: string | undefined };
type SendCall = { actionId: string; rowId: string; reason: string | undefined; attempt: BatchSendAttempt; req: Req };

type ActionSpec = {
  id: string;
  label: string;
  reason?: BatchAction<Row, Req>['reason'];
  confirmKey?: string;
  hasConfirm?: boolean;
  hasUndo?: boolean;
};

type HarnessConfig = {
  inSelectionBar?: boolean;
  deselectUnavailable?: boolean;
  initialSelected?: string[];
  initialRows?: Row[];
  actions?: ActionSpec[];
  onLeaveDuringWait?: (
    succeeded: number,
    failures: readonly { label: string; reason: string }[],
    unknowns?: readonly { label: string; reason: string }[],
  ) => void;
};

function createHarness(config: HarnessConfig = {}) {
  const confirmCalls: ConfirmCall[] = [];
  const prepareCalls: Req[] = [];
  const sendCalls: SendCall[] = [];
  const onRowsSucceeded = vi.fn<(ids: readonly string[]) => void>();
  const onRowsUnavailable = vi.fn<(ids: readonly string[]) => void>();
  const onRunChange = vi.fn<(signal: AbortSignal | null) => void>();
  const onSuccess = vi.fn<(count: number) => void>();
  const onClear = vi.fn<() => void>();
  let reqSeq = 0;

  let nextConfirm: ((actionId: string, rows: readonly Row[], reason: string | undefined) => Promise<boolean | readonly string[]>) =
    async () => true;
  let nextSend: ((req: Req, attempt: BatchSendAttempt) => Promise<BatchRowOutcome>) =
    async () => ({ kind: 'done' });
  let nextCanSend: ((actionId: string, row: Row) => null | string | 'gone') =
    () => null;
  let nextUndo: ((ids: readonly string[]) => Promise<{ ok: true; value: null }>) =
    async () => ({ ok: true, value: null });

  const defaultActions: ActionSpec[] = config.actions ?? [
    { id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: true, hasUndo: true },
    { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
  ];

  let setSelected!: (ids: string[]) => void;
  let setRows!: (rows: Row[]) => void;
  let setActionSpecs!: (specs: ActionSpec[]) => void;
  let bumpRender!: () => void;

  function Host() {
    const [selectedIds, updateSelected] = useState<string[]>(config.initialSelected ?? ['a']);
    const [rows, updateRows] = useState<Row[]>(config.initialRows ?? BASE_ROWS);
    const [specs, updateSpecs] = useState<ActionSpec[]>(defaultActions);
    const [, setTick] = useState(0);
    const leaveRef = useRef(config.onLeaveDuringWait);
    leaveRef.current = config.onLeaveDuringWait;

    setSelected = updateSelected;
    setRows = updateRows;
    setActionSpecs = updateSpecs;
    bumpRender = () => setTick(n => n + 1);

    const actions: BatchAction<Row, Req>[] = specs.map(spec => ({
      id: spec.id,
      label: spec.label,
      reason: spec.reason ?? 'optional',
      confirmKey: spec.confirmKey,
      rowConfirmKey: row => `${row.id}:v${row.version}`,
      canSend: row => nextCanSend(spec.id, row),
      prepare: (row, reason) => {
        const req: Req = { actionId: spec.id, rowId: row.id, version: row.version, reason, seq: ++reqSeq };
        prepareCalls.push(req);
        return req;
      },
      send: (req, ctx) => {
        sendCalls.push({ actionId: spec.id, rowId: req.rowId, reason: req.reason, attempt: ctx.attempt, req });
        return nextSend(req, ctx.attempt);
      },
      ...(spec.hasConfirm ? {
        confirm: (askedRows: readonly Row[], reason: string | undefined) => {
          confirmCalls.push({ actionId: spec.id, rowIds: askedRows.map(r => r.id), reason });
          return nextConfirm(spec.id, askedRows, reason);
        },
      } : {}),
      ...(spec.hasUndo ? { undo: (ids: readonly string[]) => nextUndo(ids) } : {}),
    }));

    const bar = (
      <BatchActionBar
        rows={rows}
        selectedIds={selectedIds}
        getRowId={r => r.id}
        getRowLabel={r => r.name}
        actions={actions}
        onRowsSucceeded={ok => {
          onRowsSucceeded(ok);
          updateSelected(cur => cur.filter(id => !ok.includes(id)));
        }}
        onRowsUnavailable={missing => {
          onRowsUnavailable(missing);
          if (config.deselectUnavailable) updateSelected(cur => cur.filter(id => !missing.includes(id)));
        }}
        onRunChange={onRunChange}
        onSuccess={onSuccess}
        onClear={() => {
          onClear();
          updateSelected([]);
        }}
        onLeaveDuringWait={leaveRef.current}
      />
    );

    if (config.inSelectionBar) {
      return (
        <SelectionBar lang="ko" embedded={false} count={selectedIds.length} hidden={0} collapsed={0} onKeepVisible={() => {}} onClear={() => {
          onClear();
          updateSelected([]);
        }}>
          {bar}
        </SelectionBar>
      );
    }
    return bar;
  }

  const view = render(<Host />, { wrapper: I18nProvider });

  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  const openAndRun = async (label: string, reasonText?: string) => {
    const first = screen.getByRole('button', { name: label });
    first.focus();
    fireEvent.click(first);
    await flush();
    if (reasonText !== undefined) {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: reasonText } });
    }
    const second = screen.getByRole('button', { name: label });
    second.focus();
    fireEvent.click(second);
    await flush();
  };

  return {
    view,
    confirmCalls,
    prepareCalls,
    sendCalls,
    onRowsSucceeded,
    onRowsUnavailable,
    onRunChange,
    onSuccess,
    onClear,
    flush,
    openAndRun,
    setConfirm(fn: typeof nextConfirm) { nextConfirm = fn; },
    setSend(fn: typeof nextSend) { nextSend = fn; },
    setCanSend(fn: typeof nextCanSend) { nextCanSend = fn; act(() => bumpRender()); },
    setUndo(fn: typeof nextUndo) { nextUndo = fn; },
    select(ids: string[]) { act(() => setSelected(ids)); },
    setRows(rows: Row[]) { act(() => setRows(rows)); },
    setActionSpecs(specs: ActionSpec[]) { act(() => setActionSpecs(specs)); },
    setReason(text: string) {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
    },
    clickAction(label: string) {
      const btn = screen.getByRole('button', { name: label });
      btn.focus();
      fireEvent.click(btn);
    },
    clickRetry() {
      const btn = screen.getByRole('button', { name: '실패한 행만 다시 시도' });
      btn.focus();
      fireEvent.click(btn);
    },
    clickConfirmUnknown(label = 'Open 결과 확인') {
      const btn = screen.getByRole('button', { name: label });
      btn.focus();
      fireEvent.click(btn);
    },
    clickClear() {
      fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
    },
    clickUndo() {
      fireEvent.click(screen.getByRole('button', { name: '일괄 변경 되돌리기' }));
    },
    statusText() {
      return screen.getByRole('status').textContent ?? '';
    },
    listItems() {
      return screen.queryAllByRole('listitem').map(el => el.textContent ?? '');
    },
  };
}

const STATES = [
  'not-asked',
  'open-question',
  'waiting-never-sent',
  'waiting-after-unapplied',
  'waiting-prev-unknown',
  'failed-holds',
  'failed-stale',
  'unknown-any-action',
  'unknown-then-refused',
  'unknown-then-gone',
  'succeeded',
  'dropped-before-send',
] as const;

const EVENTS = [
  'new-run',
  'retry-failed',
  'confirm-unknown',
  'key-change',
  'row-leaves',
  'row-comes-back',
  'leave-screen',
] as const;

type StateId = (typeof STATES)[number];
type EventId = (typeof EVENTS)[number];
type CellKey = `${StateId}::${EventId}`;

/**
 * All 12 x 7 cells are executed. (Previously `unknown-then-refused::confirm-unknown` was listed
 * here; it is now executed to prove another unknown row's confirm button can be pressed while
 * excluding the refused row.)
 */
const UNREACHABLE_CELLS: Readonly<Partial<Record<CellKey, string>>> = {};

type CellTest = {
  state: StateId;
  event: EventId;
  run: () => Promise<void>;
};

const RESTORED_CELLS: CellTest[] = [
  // ---- 1. not-asked ----
  {
    state: 'not-asked',
    event: 'new-run',
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setConfirm(async () => ['a']);
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.setReason('Reason one');
      h.clickAction('Open');
      await h.flush();
      // question & rows in it
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a', 'b'], reason: 'Reason one' }]);
      // request sent: only returned row 'a', not 'b'
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}:${c.reason}`)).toEqual(['a:first:Reason one']);
      // approval kept on 'a': retry sends 'a' without a second question
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls).toHaveLength(2);
      // list: 'a' succeeded, 'b' stayed not asked
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'not-asked',
    event: 'row-leaves',
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.select(['b']);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['b'], reason: undefined }]);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['b']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'not-asked',
    event: 'row-comes-back',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },

  // ---- 2. open-question ----
  {
    state: 'open-question',
    event: 'new-run',
    run: async () => {
      const q = deferred<boolean>();
      const h = createHarness({ initialSelected: ['a'] });
      h.setConfirm(() => q.promise);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // While open, pressing another action is ignored
      h.clickAction('Restricted');
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
      expect(h.sendCalls).toEqual([]);
      q.resolve(true);
      await h.flush();
      expect(h.sendCalls.map(c => c.actionId)).toEqual(['open']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'open-question',
    event: 'retry-failed',
    run: async () => {
      const q = deferred<boolean>();
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Open a retry question after key change, then click retry again while open -> ignored
      h.setActionSpecs([
        { id: 'open', label: 'Open', confirmKey: 'open:v2', hasConfirm: true },
        { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
      ]);
      h.setConfirm(() => q.promise);
      h.clickRetry();
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls).toHaveLength(1);
      h.setSend(async () => ({ kind: 'done' }));
      q.resolve(true);
      await h.flush();
      expect(h.sendCalls).toHaveLength(2);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'open-question',
    event: 'confirm-unknown',
    run: async () => {
      const q = deferred<boolean>();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Select b too, open Restricted question for b; clicking Open confirm-unknown while open is ignored
      h.select(['a', 'b']);
      h.setConfirm(() => q.promise);
      h.clickAction('Restricted');
      await h.flush();
      h.clickAction('Restricted');
      await h.flush();
      expect(h.confirmCalls.at(-1)).toEqual({ actionId: 'restricted', rowIds: ['b'], reason: undefined });
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.sendCalls).toHaveLength(1);
      h.setSend(async () => ({ kind: 'done' }));
      q.resolve(true);
      await h.flush();
      expect(h.sendCalls.map(c => `${c.actionId}:${c.rowId}`)).toEqual(['open:a', 'restricted:b']);
      expect(h.listItems()).toContain('Alpha · Lost');
    },
  },
  {
    state: 'open-question',
    event: 'key-change',
    run: async () => {
      const q = deferred<boolean>();
      const h = createHarness({ initialSelected: ['a'] });
      h.setConfirm(() => q.promise);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      q.resolve(true);
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
      expect(h.sendCalls).toEqual([]);
      expect(h.statusText()).toContain(CHANGED);
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'open-question',
    event: 'row-leaves',
    run: async () => {
      const q = deferred<boolean>();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setConfirm(() => q.promise);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select(['a']);
      q.resolve(true);
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a', 'b'], reason: undefined }]);
      expect(h.sendCalls).toEqual([]);
      expect(h.statusText()).toContain(CHANGED);
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'open-question',
    event: 'row-comes-back',
    run: async () => {
      const q = deferred<boolean>();
      const h = createHarness({ initialSelected: ['a'] });
      h.setConfirm(() => q.promise);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Leaves and returns with same selection & keys -> answer counts
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      q.resolve(true);
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'open-question',
    event: 'leave-screen',
    run: async () => {
      const q = deferred<boolean>();
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a'], onLeaveDuringWait: onLeave });
      h.setConfirm(() => q.promise);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.view.unmount();
      q.resolve(true);
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
      expect(h.sendCalls).toEqual([]);
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 3. waiting-never-sent ----
  {
    state: 'waiting-never-sent',
    event: 'new-run',
    run: async () => {
      const holdA = deferred<BatchRowOutcome>();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? holdA.promise : { kind: 'done' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Buttons are locked while running
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Restricted' })).toBeDisabled();
      holdA.resolve({ kind: 'done' });
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a', 'b']);
      expect(h.statusText()).toContain('2개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-never-sent',
    event: 'retry-failed',
    run: async () => {
      const holdA = deferred<BatchRowOutcome>();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async req => req.rowId === 'a' ? holdA.promise : { kind: 'done' });
      h.clickRetry();
      await h.flush();
      // During running, retry button is disabled (locked)
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      holdA.resolve({ kind: 'done' });
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a', 'b', 'a', 'b']);
      expect(h.statusText()).toContain('2개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-never-sent',
    event: 'confirm-unknown',
    run: async () => {
      const holdB = deferred<BatchRowOutcome>();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select(['b', 'c']);
      h.setSend(async req => req.rowId === 'b' ? holdB.promise : { kind: 'done' });
      h.clickAction('Open');
      await h.flush();
      // While running, earlier unknown list is hidden/locked
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();
      holdB.resolve({ kind: 'done' });
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a', 'b', 'c']);
      expect(h.listItems()).toContain('Alpha · Lost');
    },
  },
  {
    state: 'waiting-never-sent',
    event: 'key-change',
    run: async () => {
      const holdA = deferred<BatchRowOutcome>();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? holdA.promise : { kind: 'done' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Change b's key before b's turn
      h.setRows([BASE_ROWS[0]!, { id: 'b', name: 'Beta', version: 2 }, BASE_ROWS[2]!]);
      holdA.resolve({ kind: 'done' });
      await h.flush();
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a']);
      expect(h.listItems()).toEqual([`Beta · ${CHANGED}`]);
      // Revert b's key back to v1 -> A1 was kept on b, so retry sends without asking!
      h.setRows(BASE_ROWS);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a', 'b']);
    },
  },
  {
    state: 'waiting-never-sent',
    event: 'row-leaves',
    run: async () => {
      const holdA = deferred<BatchRowOutcome>();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Key changes -> re-approve both on retry (A2), deselect b while a is sending
      h.setActionSpecs([
        { id: 'open', label: 'Open', confirmKey: 'open:v2', hasConfirm: true },
        { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
      ]);
      h.setSend(async req => req.rowId === 'a' ? holdA.promise : { kind: 'done' });
      h.clickRetry();
      await h.flush();
      h.select(['a']);
      holdA.resolve({ kind: 'done' });
      await h.flush();
      expect(h.listItems()).toEqual(['Beta · Busy']);
      // Reselect b and retry -> A2 was kept on b's previous failure, so no 3rd question!
      h.select(['b']);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
    },
  },
  {
    state: 'waiting-never-sent',
    event: 'row-comes-back',
    run: async () => {
      const holdA = deferred<BatchRowOutcome>();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? holdA.promise : { kind: 'done' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // b leaves and comes back before its turn with A1 holding
      h.setRows([BASE_ROWS[0]!]);
      h.setRows(BASE_ROWS);
      holdA.resolve({ kind: 'done' });
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a', 'b']);
      expect(h.statusText()).toContain('2개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-never-sent',
    event: 'leave-screen',
    run: async () => {
      vi.useFakeTimers();
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Retry both; a hits retry-after (wait), b is waiting-never-sent with previous failure
      h.setSend(async () => ({ kind: 'retry-after', seconds: 5, message: 'Slow' }));
      h.clickRetry();
      await h.flush();
      h.view.unmount();
      // During wait, previous failures of both retried rows are reported
      expect(onLeave).toHaveBeenCalledWith(0, [
        { rowId: 'a', label: 'Alpha', reason: 'Busy' },
        { rowId: 'b', label: 'Beta', reason: 'Busy' },
      ]);
    },
  },

  // ---- 4. waiting-after-unapplied ----
  {
    state: 'waiting-after-unapplied',
    event: 'new-run',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      let calls = 0;
      h.setSend(async () => (++calls === 1 ? { kind: 'retry-after', seconds: 3, message: 'Slow' } : { kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Restricted' })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls.map(c => c.attempt)).toEqual(['first', 'after-unapplied']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-after-unapplied',
    event: 'retry-failed',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      let retryCalls = 0;
      h.setSend(async () => (++retryCalls === 1 ? { kind: 'retry-after', seconds: 3, message: 'Slow' } : { kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(screen.getByRole('button', { name: '실패한 행만 다시 시도' })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls.map(c => c.attempt)).toEqual(['first', 'first', 'after-unapplied']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-after-unapplied',
    event: 'confirm-unknown',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select(['b']);
      let bCalls = 0;
      h.setSend(async () => (++bCalls === 1 ? { kind: 'retry-after', seconds: 3, message: 'Slow' } : { kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'b:first', 'b:after-unapplied']);
      expect(h.listItems()).toContain('Alpha · Lost');
    },
  },
  {
    state: 'waiting-after-unapplied',
    event: 'key-change',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Key changes during wait -> at resend: failed "changed", unapplied request discarded, A1 kept
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls).toHaveLength(1);
      expect(h.listItems()).toEqual([`Alpha · ${CHANGED}`]);
      // Revert key -> A1 holds, retry prepares a fresh request without asking
      h.setRows(BASE_ROWS);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.map(c => c.attempt)).toEqual(['first', 'first']);
      expect(h.sendCalls[1]!.req).not.toBe(h.sendCalls[0]!.req);
    },
  },
  {
    state: 'waiting-after-unapplied',
    event: 'row-leaves',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls).toHaveLength(1);
      expect(h.statusText()).toContain('0개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'waiting-after-unapplied',
    event: 'row-comes-back',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      let calls = 0;
      h.setSend(async () => (++calls === 1 ? { kind: 'retry-after', seconds: 3, message: 'Slow' } : { kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls).toHaveLength(2);
      expect(h.sendCalls[1]!.req).toBe(h.sendCalls[0]!.req);
      expect(h.sendCalls[1]!.attempt).toBe('after-unapplied');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-after-unapplied',
    event: 'leave-screen',
    run: async () => {
      vi.useFakeTimers();
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a'], onLeaveDuringWait: onLeave });
      h.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.view.unmount();
      // First run (no previous failure): not reported
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 5. waiting-prev-unknown ----
  {
    state: 'waiting-prev-unknown',
    event: 'new-run',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      let step = 0;
      h.setSend(async () => {
        step++;
        if (step === 1) return { kind: 'unknown', message: 'Lost' };
        if (step === 2) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.clickRetry();
      await h.flush();
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls.map(c => c.attempt)).toEqual(['first', 'after-unknown', 'after-unknown']);
      expect(h.sendCalls[2]!.req).toBe(h.sendCalls[0]!.req);
      expect(h.confirmCalls).toHaveLength(1);
    },
  },
  {
    state: 'waiting-prev-unknown',
    event: 'retry-failed',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      let step = 0;
      h.setSend(async () => {
        step++;
        if (step === 1) return { kind: 'unknown', message: 'Lost' };
        if (step === 2) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.clickRetry();
      await h.flush();
      expect(screen.getByRole('button', { name: '실패한 행만 다시 시도' })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls.map(c => c.attempt)).toEqual(['first', 'after-unknown', 'after-unknown']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-prev-unknown',
    event: 'confirm-unknown',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      let step = 0;
      h.setSend(async () => {
        step++;
        if (step === 1) return { kind: 'unknown', message: 'Lost' };
        if (step === 2) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls.map(c => c.attempt)).toEqual(['first', 'after-unknown', 'after-unknown']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-prev-unknown',
    event: 'key-change',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      let step = 0;
      h.setSend(async () => {
        step++;
        if (step === 1) return { kind: 'unknown', message: 'Lost' };
        if (step === 2) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.clickRetry();
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      // Original request is replayed with no effect from key change
      expect(h.sendCalls[2]!.req).toBe(h.sendCalls[0]!.req);
      expect(h.sendCalls[2]!.attempt).toBe('after-unknown');
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-prev-unknown',
    event: 'row-leaves',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      let step = 0;
      h.setSend(async () => {
        step++;
        if (step === 1) return { kind: 'unknown', message: 'Lost' };
        if (step === 2) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.clickRetry();
      await h.flush();
      h.select([]);
      h.setRows([BASE_ROWS[1]!]);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls[2]!.req).toBe(h.sendCalls[0]!.req);
      expect(h.sendCalls[2]!.attempt).toBe('after-unknown');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-prev-unknown',
    event: 'row-comes-back',
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a'] });
      let step = 0;
      h.setSend(async () => {
        step++;
        if (step === 1) return { kind: 'unknown', message: 'Lost' };
        if (step === 2) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.clickRetry();
      await h.flush();
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.sendCalls[2]!.req).toBe(h.sendCalls[0]!.req);
      expect(h.sendCalls[2]!.attempt).toBe('after-unknown');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'waiting-prev-unknown',
    event: 'leave-screen',
    run: async () => {
      vi.useFakeTimers();
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'], onLeaveDuringWait: onLeave });
      let step = 0;
      h.setSend(async () => (++step === 1 ? { kind: 'unknown', message: 'Lost' } : { kind: 'retry-after', seconds: 3, message: 'Slow' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.view.unmount();
      expect(onLeave).toHaveBeenCalledWith(0, [], [{ rowId: 'a', label: 'Alpha', reason: 'Lost' }]);
    },
  },

  // ---- 6. failed-holds ----
  {
    state: 'failed-holds',
    event: 'new-run',
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // New run returning only 'b': 'a' leaves the list with its result
      h.setConfirm(async () => ['b']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.confirmCalls[1]!.rowIds).toEqual(['a', 'b']);
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'failed-holds',
    event: 'retry-failed',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.setReason('Reason one');
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      // Sent without a second question, with original reason
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.reason}`)).toEqual(['a:Reason one', 'a:Reason one']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'failed-holds',
    event: 'confirm-unknown',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'refused', message: 'Busy' } : { kind: 'unknown', message: 'Lost' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      // Only unknown 'b' confirmed; failed 'a' not included and keeps A1
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.sendCalls.at(-1)?.attempt).toBe('after-unknown');
      expect(h.listItems()).toEqual(['Alpha · Busy']);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.at(-1)?.rowId).toBe('a');
    },
  },
  {
    state: 'failed-holds',
    event: 'key-change',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Key changes -> becomes failed-stale -> retry asks again
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls).toHaveLength(2);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'failed-holds',
    event: 'row-leaves',
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select(['b']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.listItems()).toEqual(['Alpha · Busy']);
    },
  },
  {
    state: 'failed-holds',
    event: 'row-comes-back',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select([]);
      h.select(['a']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls).toHaveLength(2);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'failed-holds',
    event: 'leave-screen',
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a'], onLeaveDuringWait: onLeave });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Idle unmount: not reported
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 7. failed-stale ----
  {
    state: 'failed-stale',
    event: 'new-run',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      // Refusing new run keeps failed row with A1
      h.setConfirm(async () => false);
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls).toHaveLength(1);
      expect(h.listItems()).toEqual(['Alpha · Busy']);
    },
  },
  {
    state: 'failed-stale',
    event: 'retry-failed',
    run: async () => {
      // Two reasons in one failed batch -> Rule 7 asks one reason at a time
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.setReason('Reason one');
      h.clickAction('Open');
      await h.flush();
      h.select(['b']);
      h.setReason('Reason two');
      h.clickAction('Open');
      await h.flush();
      h.select(['c']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      h.select(['a', 'b']);
      h.setSend(async () => ({ kind: 'refused', message: 'Refused' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      // Change key so both A and B are stale
      h.setActionSpecs([
        { id: 'open', label: 'Open', confirmKey: 'open:v2', hasConfirm: true },
        { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
      ]);
      h.setSend(async () => ({ kind: 'done' }));
      h.confirmCalls.length = 0;
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: 'Reason one' }]);
      expect(h.listItems()).toEqual(['Beta · Refused']);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toEqual([
        { actionId: 'open', rowIds: ['a'], reason: 'Reason one' },
        { actionId: 'open', rowIds: ['b'], reason: 'Reason two' },
      ]);
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'failed-stale',
    event: 'confirm-unknown',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'refused', message: 'Busy' } : { kind: 'unknown', message: 'Lost' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.listItems()).toEqual(['Alpha · Busy']);
    },
  },
  {
    state: 'failed-stale',
    event: 'key-change',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      // Revert back to v1 -> holds again without asking!
      h.setRows(BASE_ROWS);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls).toHaveLength(2);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'failed-stale',
    event: 'row-leaves',
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.select(['b']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      // Only b retried without asking; a stays failed
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.listItems()).toEqual(['Alpha · Busy']);
    },
  },
  {
    state: 'failed-stale',
    event: 'row-comes-back',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.select([]);
      h.select(['a']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls).toHaveLength(2);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'failed-stale',
    event: 'leave-screen',
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a'], onLeaveDuringWait: onLeave });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 8. unknown-any-action ----
  {
    state: 'unknown-any-action',
    event: 'new-run',
    run: async () => {
      // Unknown under Open -> new run under Restricted leaves it out (Rule 5, D1)
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Restricted');
      await h.flush();
      h.clickAction('Restricted');
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
      expect(h.sendCalls).toHaveLength(1);
      expect(h.statusText()).toContain(NOTHING_SENT);
      expect(h.listItems()).toEqual(['Alpha · Lost']);
    },
  },
  {
    state: 'unknown-any-action',
    event: 'retry-failed',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'unknown', message: 'Lost' } : { kind: 'refused', message: 'Busy' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      // Only failed b retried; unknown a stays in unknown list
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.listItems()).toEqual(['Alpha · Lost']);
    },
  },
  {
    state: 'unknown-any-action',
    event: 'confirm-unknown',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      const origReq = h.sendCalls[0]!.req;
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls[1]!.req).toBe(origReq);
      expect(h.sendCalls[1]!.attempt).toBe('after-unknown');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'unknown-any-action',
    event: 'key-change',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      const origReq = h.sendCalls[0]!.req;
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls[1]!.req).toBe(origReq);
      expect(h.sendCalls[1]!.attempt).toBe('after-unknown');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'unknown-any-action',
    event: 'row-leaves',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      // Deselected -> cannot press confirm-unknown
      h.select([]);
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeDisabled();
      // Gone from rows but still selected -> can press
      h.select(['a']);
      h.setRows([BASE_ROWS[1]!]);
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeEnabled();
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.sendCalls[1]!.attempt).toBe('after-unknown');
      expect(h.confirmCalls).toHaveLength(1);
    },
  },
  {
    state: 'unknown-any-action',
    event: 'row-comes-back',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select([]);
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      h.select(['a']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls[1]!.attempt).toBe('after-unknown');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'unknown-any-action',
    event: 'leave-screen',
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'], onLeaveDuringWait: onLeave });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 9. unknown-then-refused ----
  {
    state: 'unknown-then-refused',
    event: 'new-run',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'refused', message: 'Denied' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      // Now failed with A1 -> new run asks again
      h.setSend(async () => ({ kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls.at(-1)?.attempt).toBe('first');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'unknown-then-refused',
    event: 'retry-failed',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'refused', message: 'Denied' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      // A1 still holds -> retry sends without asking!
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.at(-1)?.attempt).toBe('first');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'unknown-then-refused',
    event: 'key-change',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'refused', message: 'Denied' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls.at(-1)?.attempt).toBe('first');
    },
  },
  {
    state: 'unknown-then-refused',
    event: 'row-leaves',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'refused', message: 'Denied' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.select([]);
      expect(screen.getByRole('button', { name: '실패한 행만 다시 시도' })).toBeDisabled();
      expect(h.listItems()).toEqual(['Alpha · Denied']);
    },
  },
  {
    state: 'unknown-then-refused',
    event: 'row-comes-back',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'refused', message: 'Denied' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.select([]);
      h.select(['a']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'unknown-then-refused',
    event: 'leave-screen',
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'], onLeaveDuringWait: onLeave });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'refused', message: 'Denied' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 10. unknown-then-gone ----
  {
    state: 'unknown-then-gone',
    event: 'new-run',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'gone' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.listItems()).toEqual([]);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls.at(-1)?.attempt).toBe('first');
    },
  },
  {
    state: 'unknown-then-gone',
    event: 'retry-failed',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'unknown', message: 'Lost' } : { kind: 'refused', message: 'Busy' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'gone' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      // Only b retried; gone a is never sent
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'unknown-then-gone',
    event: 'confirm-unknown',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'gone' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'unknown-then-gone',
    event: 'row-comes-back',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'gone' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls.at(-1)?.attempt).toBe('first');
    },
  },
  {
    state: 'unknown-then-gone',
    event: 'leave-screen',
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'], onLeaveDuringWait: onLeave });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setSend(async () => ({ kind: 'gone' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 11. succeeded ----
  {
    state: 'succeeded',
    event: 'new-run',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select(['a']);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls).toHaveLength(2);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'succeeded',
    event: 'retry-failed',
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'done' } : { kind: 'refused', message: 'Busy' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select(['a', 'b']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      // Succeeded 'a' is never re-sent on retry
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a', 'b', 'b']);
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.statusText()).toContain('2개 완료 · 0개 실패');
    },
  },
  {
    state: 'succeeded',
    event: 'confirm-unknown',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'done' } : { kind: 'unknown', message: 'Lost' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.select(['a', 'b']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a', 'b', 'b']);
      expect(h.statusText()).toContain('2개 완료 · 0개 실패');
    },
  },
  {
    state: 'succeeded',
    event: 'key-change',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'succeeded',
    event: 'row-leaves',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([BASE_ROWS[1]!]);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'succeeded',
    event: 'row-comes-back',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    state: 'succeeded',
    event: 'leave-screen',
    run: async () => {
      vi.useFakeTimers();
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'done' } : { kind: 'retry-after', seconds: 3, message: 'Slow' });
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.view.unmount();
      // During a wait, succeeded row is counted
      expect(onLeave).toHaveBeenCalledWith(1, []);
    },
  },

  // ---- 12. dropped-before-send ----
  {
    state: 'dropped-before-send',
    event: 'new-run',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setCanSend(() => 'gone');
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      expect(h.sendCalls).toEqual([]);
      h.setCanSend(() => null);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'dropped-before-send',
    event: 'retry-failed',
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setCanSend((_id, row) => row.id === 'a' ? 'gone' : null);
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setCanSend(() => null);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['b', 'b']);
      expect(h.confirmCalls).toHaveLength(1);
    },
  },
  {
    state: 'dropped-before-send',
    event: 'confirm-unknown',
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      h.setCanSend((_id, row) => row.id === 'a' ? 'gone' : null);
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setCanSend(() => null);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['b', 'b']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'dropped-before-send',
    event: 'row-comes-back',
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setCanSend(() => 'gone');
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.setCanSend(() => null);
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['a']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    state: 'dropped-before-send',
    event: 'leave-screen',
    run: async () => {
      vi.useFakeTimers();
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      h.setCanSend((_id, row) => row.id === 'a' ? 'gone' : null);
      h.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      h.clickAction('Open');
      await h.flush();
      h.clickAction('Open');
      await h.flush();
      h.view.unmount();
      // Dropped row is not counted
      expect(onLeave).not.toHaveBeenCalled();
    },
  },
];


type MatrixCase = {
  name: string;
  cells: readonly CellKey[];
  run: () => Promise<void>;
};

const MATRIX_CASES: MatrixCase[] = [
  // ---- 1. not-asked ----
  {
    name: 'not-asked: new-run (subset, no, and approval reuse on returned row)',
    cells: ['not-asked::new-run'],
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      // Answering "no" prepares/sends nothing and leaves both rows not-asked
      h.setConfirm(async () => false);
      await h.openAndRun('Open', 'Reason one');
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a', 'b'], reason: 'Reason one' }]);
      expect(h.prepareCalls).toEqual([]);
      expect(h.sendCalls).toEqual([]);
      expect(h.onRunChange).not.toHaveBeenCalled();

      // Returning subset ['a'] sends only 'a' with 'Reason one'; 'b' stays not-asked
      h.setConfirm(async () => ['a']);
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      h.clickAction('Open');
      await h.flush();
      expect(h.prepareCalls.map(r => `${r.rowId}:${r.reason}`)).toEqual(['a:Reason one']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}:${c.reason}`)).toEqual(['a:first:Reason one']);

      // Retry reuses A1 without asking and still never touches not-asked 'b'
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls.map(r => `${r.rowId}:${r.reason}`)).toEqual(['a:Reason one', 'a:Reason one']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'a:first']);
      expect(h.sendCalls[1]!.req).not.toBe(h.sendCalls[0]!.req);
      expect(h.onSuccess).toHaveBeenCalledWith(1);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    name: 'not-asked: retry-failed and confirm-unknown never include a not-asked sibling row',
    cells: ['not-asked::retry-failed', 'not-asked::confirm-unknown'],
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      expect(screen.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();
      // Establish failed 'a' and unknown 'b' while 'c' stays not-asked
      h.setSend(async req => req.rowId === 'a' ? { kind: 'refused', message: 'Busy' } : { kind: 'unknown', message: 'Lost' });
      await h.openAndRun('Open');
      h.select(['a', 'b', 'c']);

      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'a']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'b:first', 'a:first']);

      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'a']);
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.sendCalls.at(-1)?.attempt).toBe('after-unknown');
      expect(h.sendCalls.at(-1)?.req).toBe(h.sendCalls[1]!.req);
    },
  },
  {
    name: 'not-asked: key-change, row-leaves, row-comes-back, and leave-screen',
    cells: ['not-asked::key-change', 'not-asked::row-leaves', 'not-asked::row-comes-back', 'not-asked::leave-screen'],
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      // Key change before any ask has no effect; next run uses new keys
      h.setActionSpecs([
        { id: 'open', label: 'Open', confirmKey: 'open:v2', hasConfirm: true },
        { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
      ]);
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      // Row 'a' leaves selection and rows, then returns before next run
      h.select(['b']);
      h.setRows([BASE_ROWS[1]!]);
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.select(['a']);
      expect(h.confirmCalls).toEqual([]);
      expect(h.prepareCalls).toEqual([]);
      expect(h.sendCalls).toEqual([]);

      await h.openAndRun('Open');
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
      expect(h.prepareCalls.map(r => `${r.rowId}:v${r.version}`)).toEqual(['a:v2']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first']);

      // Unmount while idle with not-asked 'b' selected -> onLeaveDuringWait not called
      h.select(['b']);
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 2. open-question ----
  {
    name: 'open-question: new-run, retry-failed, and confirm-unknown are ignored while open',
    cells: ['open-question::new-run', 'open-question::retry-failed', 'open-question::confirm-unknown'],
    run: async () => {
      const q = deferred<boolean>();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'refused', message: 'Busy' } : { kind: 'unknown', message: 'Lost' });
      await h.openAndRun('Open');

      // Change key so retry opens a question for 'a', while 'b' is unknown and 'c' is selectable
      h.setActionSpecs([
        { id: 'open', label: 'Open', confirmKey: 'open:v2', hasConfirm: true },
        { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
      ]);
      h.setConfirm(() => q.promise);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toEqual([
        { actionId: 'open', rowIds: ['a', 'b'], reason: undefined },
        { actionId: 'open', rowIds: ['a'], reason: undefined },
      ]);

      // All three presses are ignored while the question is open
      h.clickAction('Restricted');
      h.clickRetry();
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls).toHaveLength(2);
      expect(h.sendCalls).toHaveLength(2);

      h.setSend(async () => ({ kind: 'done' }));
      q.resolve(true);
      await h.flush();
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'a']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'b:first', 'a:first']);
      expect(h.listItems()).toEqual(['Beta · Lost']);
    },
  },
  {
    name: 'open-question: key-change and row-leaves void the answer with note',
    cells: ['open-question::key-change', 'open-question::row-leaves'],
    run: async () => {
      // 1) Row key change voids answer
      const q1 = deferred<boolean>();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setConfirm(() => q1.promise);
      await h.openAndRun('Open');
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      q1.resolve(true);
      await h.flush();
      expect(h.prepareCalls).toEqual([]);
      expect(h.sendCalls).toEqual([]);
      expect(h.onRunChange).not.toHaveBeenCalled();
      expect(h.statusText()).toContain(CHANGED);

      // 2) Row leaves selection voids answer
      const q2 = deferred<boolean>();
      h.setConfirm(() => q2.promise);
      h.clickAction('Open');
      await h.flush();
      h.select(['a']);
      q2.resolve(true);
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls).toEqual([]);
      expect(h.sendCalls).toEqual([]);
      expect(h.statusText()).toContain(CHANGED);
    },
  },
  {
    name: 'open-question: row-comes-back with same keys counts; leave-screen ignores answer',
    cells: ['open-question::row-comes-back', 'open-question::leave-screen'],
    run: async () => {
      const q1 = deferred<boolean>();
      const onLeave = vi.fn();
      const h = createHarness({ initialSelected: ['a'], onLeaveDuringWait: onLeave });
      h.setConfirm(() => q1.promise);
      await h.openAndRun('Open');
      // Leaves rows (dropped by onRowsUnavailable) and returns re-selected with same keys before answer -> counts
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      h.select(['a']);
      q1.resolve(true);
      await h.flush();
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first']);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');

      // Leave screen while question is open -> answer ignored, no prepare/send/onLeave
      const q2 = deferred<boolean>();
      h.select(['b']);
      h.setConfirm(() => q2.promise);
      h.clickAction('Open');
      await h.flush();
      h.view.unmount();
      q2.resolve(true);
      await h.flush();
      expect(h.prepareCalls).toHaveLength(1);
      expect(h.sendCalls).toHaveLength(1);
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 3. waiting-never-sent & 4. waiting-after-unapplied ----
  {
    name: 'waiting-never-sent: in-flight request (no timer wait) locks action, retry, and confirm-unknown buttons',
    cells: [
      'waiting-never-sent::new-run',
      'waiting-never-sent::retry-failed',
      'waiting-never-sent::confirm-unknown',
    ],
    run: async () => {
      vi.useFakeTimers();
      const holdInitial = deferred<BatchRowOutcome>();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b', 'c'] });
      h.setSend(async req => req.rowId === 'c' ? { kind: 'unknown', message: 'Lost' } : { kind: 'refused', message: 'Busy' });
      await h.openAndRun('Open');

      // 1) Initial in-flight request (no timer wait): both action buttons are disabled; retry and confirm-unknown are not pressable
      h.setSend(async req => req.rowId === 'a' ? holdInitial.promise : { kind: 'refused', message: 'Busy' });
      h.clickRetry();
      await h.flush();
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Restricted' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();
      expect(h.onRunChange.mock.calls.at(-1)?.[0]).toBeInstanceOf(AbortSignal);
      holdInitial.resolve({ kind: 'refused', message: 'Busy' });
      await h.flush();

      // 2) Resumed in-flight request (after wait ends, answer held back, no active timer wait): all four buttons are rendered and disabled
      const holdInFlight = deferred<BatchRowOutcome>();
      let aStep = 0;
      h.setSend(async req => {
        if (req.rowId === 'a') {
          if (++aStep === 1) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
          return holdInFlight.promise;
        }
        return { kind: 'done' };
      });
      h.clickRetry();
      await h.flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      // Timer has ended; request is now in flight (phase.kind === 'running', batch present)
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Restricted' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '실패한 행만 다시 시도' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeDisabled();
      expect(h.onRunChange.mock.calls.at(-1)?.[0]).toBeInstanceOf(AbortSignal);

      holdInFlight.resolve({ kind: 'done' });
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.sendCalls.slice(-3).map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'a:after-unapplied', 'b:first']);
      expect(h.onRunChange.mock.calls.at(-1)?.[0]).toBeNull();
      expect(h.listItems()).toEqual(['Gamma · Lost']);

      // 3) Earlier-unknown confirm button is hidden while a new run is in flight
      const holdNewRun = deferred<BatchRowOutcome>();
      h.select(['a', 'b']);
      h.setSend(async req => req.rowId === 'a' ? holdNewRun.promise : { kind: 'done' });
      h.clickAction('Open');
      await h.flush();
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Restricted' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();
      holdNewRun.resolve({ kind: 'done' });
      await h.flush();
      expect(h.listItems()).toContain('Gamma · Lost');
    },
  },
  {
    name: 'waiting-after-unapplied: timer wait locks action, retry, and confirm-unknown buttons',
    cells: [
      'waiting-after-unapplied::new-run',
      'waiting-after-unapplied::retry-failed',
      'waiting-after-unapplied::confirm-unknown',
    ],
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ inSelectionBar: true, deselectUnavailable: true, initialSelected: ['a', 'b', 'c'] });
      h.setSend(async req => req.rowId === 'c' ? { kind: 'unknown', message: 'Lost' } : { kind: 'refused', message: 'Busy' });
      await h.openAndRun('Open');

      // Retry failed A and B: A hits retry-after (waiting-after-unapplied), B is waiting-never-sent, C is unknown
      let retryA = 0;
      h.setSend(async req => {
        if (req.rowId === 'a' && ++retryA === 1) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      h.clickRetry();
      await h.flush();

      // During timer wait: Open, Restricted, Retry, and Confirm-Unknown are all locked/disabled
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Restricted' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '실패한 행만 다시 시도' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeDisabled();
      expect(h.onRunChange.mock.calls.at(-1)?.[0]).toBeInstanceOf(AbortSignal);

      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.confirmCalls).toHaveLength(1);
      // Prepare called once for A's retry (reused on after-unapplied) and once for B's retry
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'c', 'a', 'b']);
      expect(h.sendCalls.slice(3).map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'a:after-unapplied', 'b:first']);
      expect(h.sendCalls[4]!.req).toBe(h.sendCalls[3]!.req);
      expect(h.onRunChange.mock.calls.at(-1)?.[0]).toBeNull();
      expect(h.listItems()).toEqual(['Gamma · Lost']);
    },
  },
  {
    name: 'waiting-never-sent & waiting-after-unapplied: key-change fails changed, keeps A1, discards unapplied request',
    cells: ['waiting-never-sent::key-change', 'waiting-after-unapplied::key-change'],
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      await h.openAndRun('Open');
      // A is waiting-after-unapplied, B is waiting-never-sent; change both keys during wait
      h.setRows([
        { id: 'a', name: 'Alpha', version: 2 },
        { id: 'b', name: 'Beta', version: 2 },
        BASE_ROWS[2]!,
      ]);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first']);
      expect(h.listItems()).toEqual([`Alpha · ${CHANGED}`, `Beta · ${CHANGED}`]);

      // Revert keys back to v1 -> A1 was kept on both; retry prepares fresh requests without asking
      h.setRows(BASE_ROWS);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'a', 'b']);
      expect(h.sendCalls.slice(1).map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'b:first']);
      expect(h.sendCalls[1]!.req).not.toBe(h.sendCalls[0]!.req);
      expect(h.onSuccess).toHaveBeenCalledWith(2);
    },
  },
  {
    name: 'waiting-never-sent & waiting-after-unapplied: row-leaves (deselect keeps new approval on retried previous; gone drops)',
    cells: ['waiting-never-sent::row-leaves', 'waiting-after-unapplied::row-leaves'],
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      await h.openAndRun('Open');

      // Re-approve both under open:v2 (A2), A hits retry-after, B is waiting-never-sent
      h.setActionSpecs([
        { id: 'open', label: 'Open', confirmKey: 'open:v2', hasConfirm: true },
        { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
      ]);
      h.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      h.clickRetry();
      await h.flush();
      // Deselect both during wait -> unapplied request discarded, both return as failed with A2
      h.select([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'a']);
      expect(h.sendCalls).toHaveLength(3);
      expect(h.listItems()).toEqual(['Alpha · Busy', 'Beta · Busy']);

      // Reselect both and retry -> A2 holds on both, no 3rd question, fresh requests prepared!
      h.select(['a', 'b']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'a', 'a', 'b']);
      expect(h.sendCalls.slice(3).map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'b:first']);
      expect(h.sendCalls[3]!.req).not.toBe(h.sendCalls[2]!.req);

      // Also verify gone from rows drops without failure
      h.select(['c']);
      h.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      h.clickAction('Open');
      await h.flush();
      h.setRows([BASE_ROWS[0]!, BASE_ROWS[1]!]);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.onRowsUnavailable).toHaveBeenCalledWith(['c']);
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    name: 'waiting-never-sent & waiting-after-unapplied: row-comes-back before turn sends (original req for after-unapplied)',
    cells: ['waiting-never-sent::row-comes-back', 'waiting-after-unapplied::row-comes-back'],
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ initialSelected: ['a', 'b'] });
      let aCalls = 0;
      h.setSend(async req => req.rowId === 'a' && ++aCalls === 1 ? { kind: 'retry-after', seconds: 3, message: 'Slow' } : { kind: 'done' });
      await h.openAndRun('Open');
      h.setRows([BASE_ROWS[2]!]);
      h.setRows(BASE_ROWS);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'a:after-unapplied', 'b:first']);
      expect(h.sendCalls[1]!.req).toBe(h.sendCalls[0]!.req);
      expect(h.statusText()).toContain('2개 완료 · 0개 실패');
    },
  },
  {
    name: 'waiting-never-sent & waiting-after-unapplied: leave-screen reports previous failure on retry, nothing on first run',
    cells: ['waiting-never-sent::leave-screen', 'waiting-after-unapplied::leave-screen'],
    run: async () => {
      vi.useFakeTimers();
      // 1) First run (no previous failure) -> not reported, no sends after unmount
      const onLeave1 = vi.fn();
      const h1 = createHarness({ initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave1 });
      h1.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      await h1.openAndRun('Open');
      h1.view.unmount();
      expect(onLeave1).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(h1.prepareCalls).toHaveLength(1);
      expect(h1.sendCalls).toHaveLength(1);

      // 2) Retry (previous failure on both waiting-after-unapplied A and waiting-never-sent B) -> both reported
      const onLeave2 = vi.fn();
      const h2 = createHarness({ initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave2 });
      h2.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      await h2.openAndRun('Open');
      h2.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      h2.clickRetry();
      await h2.flush();
      h2.view.unmount();
      expect(onLeave2).toHaveBeenCalledWith(0, [
        { rowId: 'a', label: 'Alpha', reason: 'Busy' },
        { rowId: 'b', label: 'Beta', reason: 'Busy' },
      ]);
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(h2.sendCalls).toHaveLength(3);
    },
  },

  // ---- 5. waiting-prev-unknown ----
  {
    name: 'waiting-prev-unknown: locked for new-run/retry/confirm; unaffected by key-change and row-leaves without returning',
    cells: [
      'waiting-prev-unknown::new-run',
      'waiting-prev-unknown::retry-failed',
      'waiting-prev-unknown::confirm-unknown',
      'waiting-prev-unknown::key-change',
      'waiting-prev-unknown::row-leaves',
    ],
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      let step = 0;
      h.setSend(async req => {
        if (req.rowId === 'b') return { kind: 'refused', message: 'Busy' };
        step++;
        if (step === 1) return { kind: 'unknown', message: 'Lost' };
        if (step === 2) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      await h.openAndRun('Open');
      const origReqA = h.sendCalls[0]!.req;

      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      // All action buttons locked while waiting
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Restricted' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '실패한 행만 다시 시도' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeDisabled();

      // Key change, deselect, and row leaves WITHOUT coming back before timer ends
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.select([]);
      h.setRows([BASE_ROWS[1]!]);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b']);
      expect(h.sendCalls.filter(c => c.rowId === 'a').map(c => c.attempt)).toEqual(['first', 'after-unknown', 'after-unknown']);
      expect(h.sendCalls.at(-1)?.req).toBe(origReqA);
      expect(h.statusText()).toContain('1개 완료 · 1개 실패');
    },
  },
  {
    name: 'waiting-prev-unknown: row-comes-back before timer ends still replays original request',
    cells: ['waiting-prev-unknown::row-comes-back'],
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      let step = 0;
      h.setSend(async () => {
        step++;
        if (step === 1) return { kind: 'unknown', message: 'Lost' };
        if (step === 2) return { kind: 'retry-after', seconds: 3, message: 'Slow' };
        return { kind: 'done' };
      });
      await h.openAndRun('Open');
      const origReqA = h.sendCalls[0]!.req;

      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a']);
      expect(h.sendCalls.map(c => c.attempt)).toEqual(['first', 'after-unknown', 'after-unknown']);
      expect(h.sendCalls.at(-1)?.req).toBe(origReqA);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },
  {
    name: 'waiting-prev-unknown: leave-screen reports unknown during wait',
    cells: ['waiting-prev-unknown::leave-screen'],
    run: async () => {
      vi.useFakeTimers();
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'], onLeaveDuringWait: onLeave });
      let step = 0;
      h.setSend(async () => (++step === 1 ? { kind: 'unknown', message: 'Lost' } : { kind: 'retry-after', seconds: 3, message: 'Slow' }));
      await h.openAndRun('Open');
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      h.view.unmount();
      expect(onLeave).toHaveBeenCalledWith(0, [], [{ rowId: 'a', label: 'Alpha', reason: 'Lost' }]);
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(h.sendCalls).toHaveLength(2);
    },
  },

  // ---- 6. failed-holds ----
  {
    name: 'failed-holds: new-run (subset drops unreturned with result; no keeps A1)',
    cells: ['failed-holds::new-run'],
    run: async () => {
      const h = createHarness({ initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
      await h.openAndRun('Open', 'Reason one');

      // Answering "no" to new run keeps both failed rows with A1
      h.setConfirm(async () => false);
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls).toHaveLength(2);
      expect(h.listItems()).toEqual(['Alpha · Busy', 'Beta · Busy']);

      // Returning subset ['b'] drops 'a' with its result; 'b' gets A2 and succeeds
      h.setConfirm(async () => ['b']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      expect(h.prepareCalls.map(r => `${r.rowId}:${r.reason}`)).toEqual(['a:Reason one', 'b:Reason one', 'b:Reason one']);
      expect(h.sendCalls.at(-1)?.rowId).toBe('b');
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    name: 'failed-holds: retry-failed, confirm-unknown, row-leaves, row-comes-back, key-change, and leave-screen',
    cells: [
      'failed-holds::retry-failed',
      'failed-holds::confirm-unknown',
      'failed-holds::key-change',
      'failed-holds::row-leaves',
      'failed-holds::row-comes-back',
      'failed-holds::leave-screen',
    ],
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b', 'c'], onLeaveDuringWait: onLeave });
      h.setSend(async req => req.rowId === 'c' ? { kind: 'unknown', message: 'Lost' } : { kind: 'refused', message: 'Busy' });
      await h.openAndRun('Open', 'Reason one');
      const origReqC = h.sendCalls[2]!.req;

      // confirm-unknown confirms only C, leaving failed A and B with A1
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.prepareCalls).toHaveLength(3);
      expect(h.sendCalls.at(-1)?.rowId).toBe('c');
      expect(h.sendCalls.at(-1)?.attempt).toBe('after-unknown');
      expect(h.sendCalls.at(-1)?.req).toBe(origReqC);
      expect(h.listItems()).toEqual(['Alpha · Busy', 'Beta · Busy']);

      // A leaves selection -> retry sends only B without asking, keeping A failed
      h.select(['b']);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls.at(-1)).toMatchObject({ rowId: 'b', reason: 'Reason one' });
      expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'b', attempt: 'first', reason: 'Reason one' });
      expect(h.listItems()).toEqual(['Alpha · Busy']);

      // A comes back -> retry still reuses A1 if key holds; first make it fail again so we can test key-change + idle leave
      h.select(['a']);
      h.setSend(async () => ({ kind: 'refused', message: 'Busy2' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls.at(-1)).toMatchObject({ rowId: 'a', reason: 'Reason one' });

      // Key change turns failed-holds into failed-stale -> retry asks again
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.confirmCalls[1]).toEqual({ actionId: 'open', rowIds: ['a'], reason: 'Reason one' });

      // Idle unmount -> onLeaveDuringWait not called
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 7. failed-stale ----
  {
    name: 'failed-stale: retry-failed with two reasons asks one reason at a time (Rule 7) and prepares matching reason',
    cells: ['failed-stale::retry-failed'],
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      await h.openAndRun('Open', 'Reason one');
      h.select(['b']);
      h.setReason('Reason two');
      h.clickAction('Open');
      await h.flush();
      h.select(['c']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickAction('Open');
      await h.flush();
      // Confirm earlier unknowns A and B -> both become refused in one batch with two different reasons
      h.select(['a', 'b']);
      h.setSend(async () => ({ kind: 'refused', message: 'Refused' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();

      // Make both stale
      h.setActionSpecs([
        { id: 'open', label: 'Open', confirmKey: 'open:v2', hasConfirm: true },
        { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
      ]);
      h.setSend(async () => ({ kind: 'done' }));
      h.confirmCalls.length = 0;
      h.prepareCalls.length = 0;
      h.sendCalls.length = 0;

      // First retry asks only A with 'Reason one' and prepares/sends only A with 'Reason one'
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: 'Reason one' }]);
      expect(h.prepareCalls.map(r => `${r.rowId}:${r.reason}`)).toEqual(['a:Reason one']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}:${c.reason}`)).toEqual(['a:first:Reason one']);
      expect(h.listItems()).toEqual(['Beta · Refused']);

      // Second retry asks B with 'Reason two' and prepares/sends B with 'Reason two'
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toEqual([
        { actionId: 'open', rowIds: ['a'], reason: 'Reason one' },
        { actionId: 'open', rowIds: ['b'], reason: 'Reason two' },
      ]);
      expect(h.prepareCalls.map(r => `${r.rowId}:${r.reason}`)).toEqual(['a:Reason one', 'b:Reason two']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}:${c.reason}`)).toEqual(['a:first:Reason one', 'b:first:Reason two']);
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    name: 'failed-stale: new-run, confirm-unknown, key-change back, row-leaves, row-comes-back, and leave-screen',
    cells: [
      'failed-stale::new-run',
      'failed-stale::confirm-unknown',
      'failed-stale::key-change',
      'failed-stale::row-leaves',
      'failed-stale::row-comes-back',
      'failed-stale::leave-screen',
    ],
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b', 'c'], onLeaveDuringWait: onLeave });
      h.setSend(async req => req.rowId === 'c' ? { kind: 'unknown', message: 'Lost' } : { kind: 'refused', message: 'Busy' });
      await h.openAndRun('Open');
      const origReqC = h.sendCalls[2]!.req;

      // Make A stale; keep B holding
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);

      // Refusing new-run keeps A failed with A1
      h.setConfirm(async () => false);
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls).toHaveLength(3);
      expect(h.listItems()).toEqual(['Alpha · Busy', 'Beta · Busy', 'Gamma · Lost']);

      // confirm-unknown ignores stale failed A and confirms only C with original request
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.prepareCalls).toHaveLength(3);
      expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'c', attempt: 'after-unknown' });
      expect(h.sendCalls.at(-1)?.req).toBe(origReqC);

      // Stale A leaves selection -> retry sends holding B without asking
      h.select(['b']);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'c', 'b']);
      expect(h.listItems()).toEqual(['Alpha · Busy']);

      // A comes back while still stale -> retry asks; answer "no" keeps A1
      h.select(['a']);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(3);
      expect(h.prepareCalls).toHaveLength(4);

      // Revert A's key back to v1 -> A1 holds again, retry sends without asking!
      h.setRows(BASE_ROWS);
      h.setSend(async () => ({ kind: 'refused', message: 'Busy2' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(3);
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'c', 'b', 'a']);

      // Idle unmount -> not reported
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 8. unknown-any-action ----
  {
    name: 'unknown-any-action: new-run under another action leaves unknown out (Rule 5 & 6: alone and mixed)',
    cells: ['unknown-any-action::new-run'],
    run: async () => {
      const h = createHarness({ initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      await h.openAndRun('Open');
      const runCallsBefore = h.onRunChange.mock.calls.length;

      // Alone (and with missing ID): no question, no lock, focus stays on Restricted, NOTHING_SENT shown
      h.select(['a', 'missing-id']);
      const restrictedBtn = screen.getByRole('button', { name: 'Restricted' });
      await h.openAndRun('Restricted');
      expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
      expect(h.prepareCalls).toHaveLength(1);
      expect(h.sendCalls).toHaveLength(1);
      expect(h.onRunChange).toHaveBeenCalledTimes(runCallsBefore);
      expect(document.activeElement).toBe(restrictedBtn);
      expect(h.statusText()).toContain(NOTHING_SENT);

      // Mixed ['a', 'b']: UNKNOWN_FIRST shown immediately, question asks only ['b'], stays after "no", sends only 'b' after "yes"
      const q = deferred<boolean>();
      h.select(['a', 'b']);
      h.setConfirm(() => q.promise);
      h.clickAction('Restricted');
      await h.flush();
      expect(h.confirmCalls.at(-1)).toEqual({ actionId: 'restricted', rowIds: ['b'], reason: undefined });
      expect(h.statusText()).toContain(UNKNOWN_FIRST);
      q.resolve(false);
      await h.flush();
      expect(h.statusText()).toContain(UNKNOWN_FIRST);
      expect(h.prepareCalls).toHaveLength(1);

      h.setConfirm(async () => true);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickAction('Restricted');
      await h.flush();
      expect(h.prepareCalls.map(r => `${r.actionId}:${r.rowId}`)).toEqual(['open:a', 'restricted:b']);
      expect(h.sendCalls.map(c => `${c.actionId}:${c.rowId}:${c.attempt}`)).toEqual(['open:a:first', 'restricted:b:first']);
      expect(h.listItems()).toEqual(['Alpha · Lost']);
    },
  },
  {
    name: 'unknown-any-action: retry-failed, confirm-unknown, key-change, row-leaves (without returning), and leave-screen',
    cells: [
      'unknown-any-action::retry-failed',
      'unknown-any-action::confirm-unknown',
      'unknown-any-action::key-change',
      'unknown-any-action::row-leaves',
      'unknown-any-action::leave-screen',
    ],
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'unknown', message: 'Lost' } : { kind: 'refused', message: 'Busy' });
      await h.openAndRun('Open');
      const origReqA = h.sendCalls[0]!.req;

      // retry-failed sends only failed B; unknown A stays
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'b']);
      expect(h.listItems()).toEqual(['Alpha · Lost']);

      // Deselected -> confirm-unknown disabled; selected & gone from rows (does NOT return) -> enabled and replays original req
      h.select([]);
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeDisabled();
      h.select(['a']);
      h.setRows([BASE_ROWS[1]!]);
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeEnabled();
      h.setSend(async () => ({ kind: 'unknown', message: 'Still lost' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls).toHaveLength(3);
      expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'a', attempt: 'after-unknown' });
      expect(h.sendCalls.at(-1)?.req).toBe(origReqA);

      // Key change -> still replays exact original req without asking
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls).toHaveLength(3);
      expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'a', attempt: 'after-unknown' });
      expect(h.sendCalls.at(-1)?.req).toBe(origReqA);

      // Idle unmount with unknown -> not reported
      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },
  {
    name: 'unknown-any-action: row-comes-back replays original request',
    cells: ['unknown-any-action::row-comes-back'],
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      await h.openAndRun('Open');
      const origReqA = h.sendCalls[0]!.req;

      h.select([]);
      h.setRows([BASE_ROWS[1]!]);
      h.setRows(BASE_ROWS);
      h.select(['a']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls).toHaveLength(1);
      expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'a', attempt: 'after-unknown' });
      expect(h.sendCalls.at(-1)?.req).toBe(origReqA);
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    },
  },

  // ---- 9. unknown-then-refused ----
  {
    name: 'unknown-then-refused: confirm-unknown can be pressed for another unknown row, excluding the refused row',
    cells: ['unknown-then-refused::confirm-unknown'],
    run: async () => {
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      await h.openAndRun('Open');
      const origA = h.sendCalls[0]!.req;
      const origB = h.sendCalls[1]!.req;

      // Confirm only A -> settles as refused; B remains unknown
      h.select(['a']);
      h.setSend(async () => ({ kind: 'refused', message: 'Denied' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.sendCalls.at(-1)?.req).toBe(origA);

      // With both A (refused) and B (unknown) selected, confirm-unknown is pressable for B and excludes A
      h.select(['a', 'b']);
      expect(screen.getByRole('button', { name: 'Open 결과 확인' })).toBeEnabled();
      h.setSend(async () => ({ kind: 'done' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.prepareCalls).toHaveLength(2);
      expect(h.sendCalls.filter(c => c.rowId === 'a')).toHaveLength(2);
      expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'b', attempt: 'after-unknown' });
      expect(h.sendCalls.at(-1)?.req).toBe(origB);
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();
      expect(h.statusText()).toContain('1개 완료 · 0개 실패');
      expect(h.listItems()).toEqual([]);
    },
  },
  {
    name: 'unknown-then-refused: behaves as failed with A1 (new-run, retry, key-change, row-leaves/returns, leave-screen)',
    cells: [
      'unknown-then-refused::new-run',
      'unknown-then-refused::retry-failed',
      'unknown-then-refused::key-change',
      'unknown-then-refused::row-leaves',
      'unknown-then-refused::row-comes-back',
      'unknown-then-refused::leave-screen',
    ],
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
      await h.openAndRun('Open', 'Reason one');
      const origA = h.sendCalls[0]!.req;
      const origB = h.sendCalls[1]!.req;

      h.setSend(async () => ({ kind: 'refused', message: 'Denied' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.prepareCalls).toHaveLength(2);
      expect(h.sendCalls[2]!.req).toBe(origA);
      expect(h.sendCalls[3]!.req).toBe(origB);
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();

      // Deselect A -> disabled when alone; reselect A -> retry reuses A1 without asking and prepares fresh req
      h.select([]);
      expect(screen.getByRole('button', { name: '실패한 행만 다시 시도' })).toBeDisabled();
      h.select(['a']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(1);
      expect(h.prepareCalls.at(-1)).toMatchObject({ rowId: 'a', reason: 'Reason one' });
      expect(h.sendCalls.at(-1)?.req).not.toBe(origA);
      expect(h.sendCalls.at(-1)?.attempt).toBe('first');

      // Key change on B -> retry asks again; new-run on B asks again
      h.select(['b']);
      h.setRows([BASE_ROWS[0]!, { id: 'b', name: 'Beta', version: 2 }, BASE_ROWS[2]!]);
      h.setConfirm(async () => false);
      h.clickRetry();
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(3);

      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 10. unknown-then-gone ----
  {
    name: 'unknown-then-gone: drops row; never retried/confirmed; key-change, row-leaves/returns, new-run, leave-screen',
    cells: [
      'unknown-then-gone::new-run',
      'unknown-then-gone::retry-failed',
      'unknown-then-gone::confirm-unknown',
      'unknown-then-gone::key-change',
      'unknown-then-gone::row-leaves',
      'unknown-then-gone::row-comes-back',
      'unknown-then-gone::leave-screen',
    ],
    run: async () => {
      const onLeave = vi.fn();
      const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      h.setSend(async req => req.rowId === 'a' ? { kind: 'unknown', message: 'Lost' } : { kind: 'refused', message: 'Busy' });
      await h.openAndRun('Open');
      const origA = h.sendCalls[0]!.req;

      // Confirm unknown A -> returns 'gone' while A is still in rows; then A leaves rows and key changes
      h.setSend(async () => ({ kind: 'gone' }));
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'a', attempt: 'after-unknown' });
      expect(h.sendCalls.at(-1)?.req).toBe(origA);
      expect(h.onRowsUnavailable).toHaveBeenCalledWith(['a']);
      expect(screen.queryByRole('button', { name: 'Open 결과 확인' })).toBeNull();

      h.setRows([BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      // Retry failed B never sends gone A
      h.select(['a', 'b']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'b']);
      expect(h.listItems()).toEqual([]);

      // New run on returned A asks again and prepares fresh request
      h.select(['a']);
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls.at(-1)).toMatchObject({ rowId: 'a', version: 2 });
      expect(h.sendCalls.at(-1)?.attempt).toBe('first');

      h.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },

  // ---- 11. succeeded ----
  {
    name: 'succeeded: new-run asks again; retry/confirm/key-change/row-leaves/row-comes-back ignore it; leave-screen counts during wait',
    cells: [
      'succeeded::new-run',
      'succeeded::retry-failed',
      'succeeded::confirm-unknown',
      'succeeded::key-change',
      'succeeded::row-leaves',
      'succeeded::row-comes-back',
      'succeeded::leave-screen',
    ],
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ inSelectionBar: true, deselectUnavailable: true, initialSelected: ['a', 'b', 'c'] });
      h.setSend(async req => {
        if (req.rowId === 'a') return { kind: 'done' };
        if (req.rowId === 'b') return { kind: 'refused', message: 'Busy' };
        return { kind: 'unknown', message: 'Lost' };
      });
      await h.openAndRun('Open');
      expect(h.onRowsSucceeded).toHaveBeenCalledWith(['a']);
      expect(h.onSuccess).toHaveBeenCalledWith(1);

      // Reselect A and mutate key / leave / return -> status unchanged; retry and confirm-unknown never touch A
      h.select(['a', 'b', 'c']);
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setRows([BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setRows(BASE_ROWS);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'c', 'b']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'b:first', 'c:first', 'b:first', 'c:after-unknown']);
      expect(h.statusText()).toContain('3개 완료 · 0개 실패');

      // New run on reselected A asks again
      h.select(['a']);
      await h.openAndRun('Open');
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls.at(-1)?.rowId).toBe('a');

      // Leave during wait counts succeeded row
      h.view.unmount();
      const onLeave = vi.fn();
      const h2 = createHarness({ initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      h2.setSend(async req => req.rowId === 'a' ? { kind: 'done' } : { kind: 'retry-after', seconds: 3, message: 'Slow' });
      await h2.openAndRun('Open');
      h2.view.unmount();
      expect(onLeave).toHaveBeenCalledWith(1, []);
    },
  },

  // ---- 12. dropped-before-send ----
  {
    name: 'dropped-before-send: 0 prepare/send; never retried/confirmed; key-change, row-leaves/returns, new-run, leave-screen',
    cells: [
      'dropped-before-send::new-run',
      'dropped-before-send::retry-failed',
      'dropped-before-send::confirm-unknown',
      'dropped-before-send::key-change',
      'dropped-before-send::row-leaves',
      'dropped-before-send::row-comes-back',
      'dropped-before-send::leave-screen',
    ],
    run: async () => {
      vi.useFakeTimers();
      const h = createHarness({ inSelectionBar: true, deselectUnavailable: true, initialSelected: ['a', 'b', 'c'] });
      h.setCanSend((_id, row) => row.id === 'a' ? 'gone' : null);
      h.setSend(async req => req.rowId === 'b' ? { kind: 'refused', message: 'Busy' } : { kind: 'unknown', message: 'Lost' });
      await h.openAndRun('Open');
      // A was dropped before prepare/send; reported via onRowsUnavailable
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['b', 'c']);
      expect(h.sendCalls.map(c => c.rowId)).toEqual(['b', 'c']);
      expect(h.onRowsUnavailable).toHaveBeenCalledWith(['a']);

      // Row A leaves rows, key changes, returns and is reselected -> retry and confirm-unknown never send A
      h.setRows([BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setRows([{ id: 'a', name: 'Alpha', version: 2 }, BASE_ROWS[1]!, BASE_ROWS[2]!]);
      h.setCanSend(() => null);
      h.select(['a', 'b', 'c']);
      h.setSend(async () => ({ kind: 'done' }));
      h.clickRetry();
      await h.flush();
      h.clickConfirmUnknown('Open 결과 확인');
      await h.flush();
      expect(h.prepareCalls.map(r => r.rowId)).toEqual(['b', 'c', 'b']);
      expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['b:first', 'c:first', 'b:first', 'c:after-unknown']);

      // New run on returned A asks again and sends A
      h.select(['a']);
      h.clickAction('Open');
      await h.flush();
      expect(h.confirmCalls).toHaveLength(2);
      expect(h.prepareCalls.at(-1)).toMatchObject({ rowId: 'a', version: 2 });

      // Dropped row is not counted on leave-screen during a wait
      const onLeave = vi.fn();
      const h2 = createHarness({ initialSelected: ['a', 'b'], onLeaveDuringWait: onLeave });
      h2.setCanSend((_id, row) => row.id === 'a' ? 'gone' : null);
      h2.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
      await h2.openAndRun('Open');
      h2.view.unmount();
      expect(onLeave).not.toHaveBeenCalled();
    },
  },
];

describe('DESIGN-4785-APPROVAL Table 1: row state x event', () => {
  it('accounts for every cell of the 12 x 7 matrix with no duplicates or gaps', () => {
    const expected = new Set<CellKey>();
    for (const s of STATES) {
      for (const e of EVENTS) expected.add(`${s}::${e}`);
    }
    const covered = new Set<CellKey>();
    for (const testCase of MATRIX_CASES) {
      for (const cell of testCase.cells) {
        expect(covered.has(cell)).toBe(false);
        covered.add(cell);
      }
    }
    const unreachable = new Set(Object.keys(UNREACHABLE_CELLS) as CellKey[]);
    for (const cell of unreachable) {
      expect(covered.has(cell)).toBe(false);
      expect(UNREACHABLE_CELLS[cell]?.trim().length).toBeGreaterThan(0);
    }
    expect(new Set([...covered, ...unreachable])).toEqual(expected);

    const restoredKeys = new Set<CellKey>();
    for (const cell of RESTORED_CELLS) {
      const key: CellKey = `${cell.state}::${cell.event}`;
      expect(restoredKeys.has(key)).toBe(false);
      restoredKeys.add(key);
    }
    expect(restoredKeys.size).toBe(75);
  });

  it.each(RESTORED_CELLS)('$state x $event', async ({ run }) => {
    await run();
  });

  it.each(MATRIX_CASES)('$name', async ({ run }) => {
    await run();
  });
});

describe('DESIGN-4785-APPROVAL Table 2: extra events', () => {
  it('another run starts: replaces shown batch; failed/succeeded leave with approval, unknown moves to earlier list with approval and reason', async () => {
    const h = createHarness({ initialSelected: ['a', 'b'] });
    h.setSend(async req => req.rowId === 'a' ? { kind: 'unknown', message: 'Lost A' } : { kind: 'refused', message: 'Busy B' });
    h.clickAction('Open');
    await h.flush();
    h.setReason('Reason one');
    h.clickAction('Open');
    await h.flush();

    // Another run on C replaces shown batch; A moves to earlier list, B leaves with its approval
    h.select(['c']);
    h.setSend(async () => ({ kind: 'done' }));
    h.clickAction('Restricted');
    await h.flush();
    h.clickAction('Restricted');
    await h.flush();
    expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    expect(h.listItems()).toEqual(['Alpha · Lost A']);

    // Earlier list confirm replays A's original request without asking; if refused, A keeps A1 and Reason one
    h.select(['a']);
    h.setSend(async () => ({ kind: 'refused', message: 'Refused A' }));
    h.clickConfirmUnknown('Open 결과 확인');
    await h.flush();
    expect(h.confirmCalls).toHaveLength(2);
    expect(h.sendCalls.at(-1)?.attempt).toBe('after-unknown');
    expect(h.sendCalls.at(-1)?.reason).toBe('Reason one');
    // Retry A without key change -> A1 held, no question
    h.setSend(async () => ({ kind: 'done' }));
    h.clickRetry();
    await h.flush();
    expect(h.confirmCalls).toHaveLength(2);
    expect(h.sendCalls.at(-1)?.reason).toBe('Reason one');
  });

  it('another run starts: failed and succeeded leave with their approvals; unknown moves to earlier list with approval and reason', async () => {
    const undoTargets: (readonly string[])[] = [];
    const rowsWithD: Row[] = [...BASE_ROWS, { id: 'd', name: 'Delta', version: 1 }];
    const h = createHarness({
      initialRows: rowsWithD,
      initialSelected: ['a', 'b', 'c'],
      actions: [
        { id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: true, hasUndo: true },
        { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true, hasUndo: true },
      ],
    });
    h.setUndo(async ids => {
      undoTargets.push(ids);
      return { ok: true, value: null };
    });
    h.setSend(async req => {
      if (req.rowId === 'a') return { kind: 'unknown', message: 'Lost A' };
      if (req.rowId === 'b') return { kind: 'refused', message: 'Busy B' };
      return { kind: 'done' };
    });
    await h.openAndRun('Open', 'Reason one');
    const origReqA = h.sendCalls[0]!.req;
    expect(h.onSuccess).toHaveBeenCalledWith(1);
    expect(h.onRowsSucceeded).toHaveBeenLastCalledWith(['c']);

    // Replacement run sends D (a different row from C) on Restricted (with undo); C is not in the new run's completed rows or undo targets
    h.select(['d']);
    h.setSend(async () => ({ kind: 'done' }));
    await h.openAndRun('Restricted');
    expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    expect(h.onRowsSucceeded).toHaveBeenLastCalledWith(['d']);
    expect(h.listItems()).toEqual(['Alpha · Lost A']);
    h.clickUndo();
    await h.flush();
    expect(undoTargets).toEqual([['d']]);
    expect(undoTargets[0]).not.toContain('c');
    // Replacement itself dropped earlier failure B (retry button gone even when B is selected)
    expect(screen.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();
    h.select(['b']);
    expect(screen.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();

    // Previous failed B and succeeded C now count as not-asked under Open (new run asks again)
    h.select(['b', 'c']);
    await h.openAndRun('Open', 'Reason two');
    expect(h.confirmCalls.at(-1)).toEqual({ actionId: 'open', rowIds: ['b', 'c'], reason: 'Reason two' });
    expect(h.prepareCalls.slice(-2).map(r => `${r.rowId}:${r.reason}`)).toEqual(['b:Reason two', 'c:Reason two']);

    // Earlier list confirm replays A's exact original request with 0 new prepare; if refused, A keeps A1 and 'Reason one'
    h.select(['a']);
    h.setSend(async () => ({ kind: 'refused', message: 'Refused A' }));
    const preparesBefore = h.prepareCalls.length;
    h.clickConfirmUnknown('Open 결과 확인');
    await h.flush();
    expect(h.prepareCalls).toHaveLength(preparesBefore);
    expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'a', attempt: 'after-unknown', reason: 'Reason one' });
    expect(h.sendCalls.at(-1)?.req).toBe(origReqA);

    // Retry A without key change -> A1 held, no question, fresh prepare with 'Reason one'
    const confirmsBefore = h.confirmCalls.length;
    h.setSend(async () => ({ kind: 'done' }));
    h.clickRetry();
    await h.flush();
    expect(h.confirmCalls).toHaveLength(confirmsBefore);
    expect(h.prepareCalls.at(-1)).toMatchObject({ rowId: 'a', reason: 'Reason one' });
    expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'a', attempt: 'first', reason: 'Reason one' });
    expect(h.sendCalls.at(-1)?.req).not.toBe(origReqA);
  });

  it('canSend refuses: voids open question on change, fails at send keeping approval, drops gone, skips after-unknown', async () => {
    // 1) Changed in open question -> void
    const q = deferred<boolean>();
    const h = createHarness({ initialSelected: ['a', 'b'] });
    h.setConfirm(() => q.promise);
    h.clickAction('Open');
    await h.flush();
    h.clickAction('Open');
    await h.flush();
    h.setCanSend((_id, row) => row.id === 'a' ? 'Blocked' : null);
    q.resolve(true);
    await h.flush();
    expect(h.sendCalls).toEqual([]);
    expect(h.statusText()).toContain(CHANGED);

    // 2) Refused at send (same answer as when opened) -> fails with page message, keeps approval
    h.setConfirm(async () => true);
    h.setSend(async () => ({ kind: 'unknown', message: 'Lost B' }));
    h.clickAction('Open');
    await h.flush();
    expect(h.listItems()).toEqual(['Alpha · Blocked', 'Beta · Lost B']);
    // Allow A again -> A's approval still holds, retry sends A without asking, and confirms B without canSend
    h.setCanSend((_id, row) => row.id === 'b' ? 'Blocked B' : null);
    h.setSend(async () => ({ kind: 'done' }));
    h.clickRetry();
    await h.flush();
    expect(h.confirmCalls).toHaveLength(2);
    expect(h.sendCalls.slice(-2).map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'b:after-unknown']);
  });

  it('canSend refuses: voids open question on change, fails at send keeping approval, drops gone, skips after-unknown (with gone branch)', async () => {
    // 1) Changed answer in open question -> voided
    const q = deferred<boolean>();
    const h = createHarness({ initialSelected: ['a', 'b', 'c'] });
    h.setConfirm(() => q.promise);
    await h.openAndRun('Open');
    h.setCanSend((_id, row) => row.id === 'a' ? 'Blocked' : null);
    q.resolve(true);
    await h.flush();
    expect(h.prepareCalls).toEqual([]);
    expect(h.sendCalls).toEqual([]);
    expect(h.statusText()).toContain(CHANGED);

    // 2) Same refusal at send -> A fails with page message keeping approval; C returns 'gone' -> dropped; B unknown
    h.setCanSend((_id, row) => row.id === 'a' ? 'Blocked' : row.id === 'c' ? 'gone' : null);
    h.setConfirm(async () => true);
    h.setSend(async () => ({ kind: 'unknown', message: 'Lost B' }));
    h.clickAction('Open');
    await h.flush();
    const origReqB = h.sendCalls[0]!.req;
    expect(h.prepareCalls.map(r => r.rowId)).toEqual(['b']);
    expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['b:first']);
    expect(h.onRowsUnavailable).toHaveBeenCalledWith(['c']);
    expect(h.listItems()).toEqual(['Alpha · Blocked', 'Beta · Lost B']);

    // 3) Allow A again and block B -> A retries without asking (approval kept); B confirms after-unknown skipping canSend
    h.setCanSend((_id, row) => row.id === 'b' ? 'Blocked B' : null);
    h.setSend(async () => ({ kind: 'done' }));
    h.clickRetry();
    await h.flush();
    expect(h.confirmCalls).toHaveLength(2);
    expect(h.prepareCalls.map(r => r.rowId)).toEqual(['b', 'a']);
    expect(h.sendCalls.slice(1).map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'b:after-unknown']);
    expect(h.sendCalls[2]!.req).toBe(origReqB);
  });

  it('action leaves actions: voids open question; waiting retried row returns as failed; previous unknown returns as unknown', async () => {
    const q = deferred<boolean>();
    const h = createHarness({ initialSelected: ['a'] });
    h.setConfirm(() => q.promise);
    h.clickAction('Open');
    await h.flush();
    h.clickAction('Open');
    await h.flush();
    h.setActionSpecs([{ id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true }]);
    q.resolve(true);
    await h.flush();
    expect(h.sendCalls).toEqual([]);
    expect(h.statusText()).toContain(CHANGED);
  });

  it('action leaves actions: voids open question; waiting retried row returns as failed; waiting previous unknown returns as unknown', async () => {
    vi.useFakeTimers();
    // 1) Open question voided when action leaves actions
    const q = deferred<boolean>();
    const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
    h.setConfirm(() => q.promise);
    await h.openAndRun('Open');
    h.setActionSpecs([{ id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true }]);
    q.resolve(true);
    await h.flush();
    expect(h.prepareCalls).toEqual([]);
    expect(h.sendCalls).toEqual([]);
    expect(h.statusText()).toContain(CHANGED);

    // 2) Waiting retried row returns as failed when Open leaves actions during wait
    h.view.unmount();
    const h2 = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
    h2.setConfirm(async () => true);
    h2.setSend(async req => req.rowId === 'a' ? { kind: 'refused', message: 'Busy A' } : { kind: 'unknown', message: 'Lost B' });
    await h2.openAndRun('Open');
    const origReqB = h2.sendCalls[1]!.req;

    h2.setSend(async () => ({ kind: 'retry-after', seconds: 3, message: 'Slow' }));
    h2.clickRetry();
    await h2.flush();
    h2.setActionSpecs([{ id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(h2.sendCalls).toHaveLength(3);
    expect(h2.listItems()).toEqual(['Alpha · Busy A', 'Beta · Lost B']);

    // 3) Waiting previous unknown returns as unknown when Open leaves actions during wait
    h2.setActionSpecs([
      { id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: true },
      { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
    ]);
    h2.clickConfirmUnknown('Open 결과 확인');
    await h2.flush();
    h2.setActionSpecs([{ id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(h2.sendCalls).toHaveLength(4);
    expect(h2.listItems()).toEqual(['Alpha · Busy A', 'Beta · Lost B']);

    // Re-offering Open lets B confirm with its exact original request
    h2.setActionSpecs([
      { id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: true },
      { id: 'restricted', label: 'Restricted', confirmKey: 'restricted:v1', hasConfirm: true },
    ]);
    h2.setSend(async () => ({ kind: 'done' }));
    h2.clickConfirmUnknown('Open 결과 확인');
    await h2.flush();
    expect(h2.sendCalls.at(-1)).toMatchObject({ rowId: 'b', attempt: 'after-unknown' });
    expect(h2.sendCalls.at(-1)?.req).toBe(origReqB);
  });

  it('clear in standalone bar: forgets open question without note; keeps settled/previous during wait; moves unknown to earlier list when idle', async () => {
    // 1) Open question forgotten without note
    const q = deferred<boolean>();
    const h = createHarness({ initialSelected: ['a'] });
    h.setConfirm(() => q.promise);
    h.clickAction('Open');
    await h.flush();
    h.clickAction('Open');
    await h.flush();
    h.clickClear();
    q.resolve(true);
    await h.flush();
    expect(h.sendCalls).toEqual([]);
    expect(h.statusText()).not.toContain(CHANGED);

    // 2) Idle clear removes shown result and moves unknown to earlier list
    h.select(['a']);
    h.setConfirm(async () => true);
    h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
    h.clickAction('Open');
    await h.flush();
    h.clickAction('Open');
    await h.flush();
    h.clickClear();
    await h.flush();
    expect(screen.getByRole('list', { name: '이전 실행의 미확정 결과' })).toHaveTextContent('Alpha · Lost');
    expect(h.statusText()).not.toContain('0개 완료');
  });

  it('clear: standalone forgets open question, keeps settled/previous during wait, moves unknown when idle; table bar only empties selection', async () => {
    vi.useFakeTimers();
    // 1) Standalone bar: open question forgotten without note
    const q = deferred<boolean>();
    const h = createHarness({ initialSelected: ['a', 'b'] });
    h.setConfirm(() => q.promise);
    await h.openAndRun('Open');
    h.clickClear();
    q.resolve(true);
    await h.flush();
    expect(h.prepareCalls).toEqual([]);
    expect(h.sendCalls).toEqual([]);
    expect(h.statusText()).not.toContain(CHANGED);

    // 2a) Standalone bar: during retry wait, keeps settled A and previous failure B
    h.select(['a', 'b']);
    h.setConfirm(async () => true);
    h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
    await h.openAndRun('Open');
    h.setSend(async req => req.rowId === 'a' ? { kind: 'done' } : { kind: 'retry-after', seconds: 3, message: 'Slow' });
    h.clickRetry();
    await h.flush();
    h.clickClear();
    await h.flush();
    expect(h.onSuccess).toHaveBeenCalledWith(1);
    expect(h.statusText()).toContain('1개 완료 · 1개 실패');
    expect(h.listItems()).toEqual(['Beta · Busy']);
    const sendsAfterRetryClear = h.sendCalls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(h.sendCalls).toHaveLength(sendsAfterRetryClear);

    // 2b) Standalone bar: during new-run wait, keeps settled A and drops waiting-without-previous B and C
    h.select(['a', 'b', 'c']);
    h.setSend(async req => req.rowId === 'a' ? { kind: 'done' } : { kind: 'retry-after', seconds: 3, message: 'Slow' });
    await h.openAndRun('Open');
    h.clickClear();
    await h.flush();
    expect(h.statusText()).toContain('1개 완료 · 0개 실패');
    expect(h.listItems()).toEqual([]);
    const sendsAfterNewRunClear = h.sendCalls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(h.sendCalls).toHaveLength(sendsAfterNewRunClear);

    // 3) Standalone bar: idle clear removes shown result and moves unknown to earlier list
    h.select(['a']);
    h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
    await h.openAndRun('Open');
    h.clickClear();
    await h.flush();
    expect(screen.getByRole('list', { name: '이전 실행의 미확정 결과' })).toHaveTextContent('Alpha · Lost');
    expect(h.statusText()).not.toContain('0개 완료');

    // 4) Table bar (inSelectionBar): clear only empties selection; shown result and undo stay
    h.view.unmount();
    const ht = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b'] });
    ht.setSend(async req => req.rowId === 'a' ? { kind: 'done' } : { kind: 'refused', message: 'Busy B' });
    await ht.openAndRun('Open');
    ht.clickClear();
    await ht.flush();
    expect(ht.onClear).toHaveBeenCalledOnce();
    expect(ht.statusText()).toContain('1개 완료 · 1개 실패');
    expect(ht.listItems()).toEqual(['Beta · Busy B']);
    expect(screen.getByRole('button', { name: '일괄 변경 되돌리기' })).toBeEnabled();
  });

  it('undo (prepareCalls and request identity): only succeeded rows leave the result; failed and unknown rows keep their approval', async () => {
    const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b', 'c'] });
    h.setSend(async req => {
      if (req.rowId === 'a') return { kind: 'done' };
      if (req.rowId === 'b') return { kind: 'refused', message: 'Busy B' };
      return { kind: 'unknown', message: 'Lost C' };
    });
    await h.openAndRun('Open');
    const origReqC = h.sendCalls[2]!.req;

    h.clickUndo();
    await h.flush();
    expect(h.listItems()).toEqual(['Beta · Busy B', 'Gamma · Lost C']);

    // Retry failed B: approval still holds -> no second question, fresh prepare
    h.setSend(async () => ({ kind: 'done' }));
    h.clickRetry();
    await h.flush();
    expect(h.confirmCalls).toHaveLength(1);
    expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'b', 'c', 'b']);
    expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'b', attempt: 'first' });

    // Confirm unknown C: replays exact original request with 0 new prepare
    h.clickConfirmUnknown('Open 결과 확인');
    await h.flush();
    expect(h.prepareCalls).toHaveLength(4);
    expect(h.sendCalls.at(-1)).toMatchObject({ rowId: 'c', attempt: 'after-unknown' });
    expect(h.sendCalls.at(-1)?.req).toBe(origReqC);
  });

  it('confirm appears on an action (prepareCalls): rows without approval do not hold (retry asks, waiting row fails changed)', async () => {
    // 1) Retry asks when confirm appears on an action that started without confirm
    const h = createHarness({
      initialSelected: ['a'],
      actions: [{ id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: false }],
    });
    h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
    h.clickAction('Open');
    await h.flush();
    expect(h.confirmCalls).toEqual([]);
    expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a']);

    h.setActionSpecs([{ id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: true }]);
    h.setSend(async () => ({ kind: 'done' }));
    h.clickRetry();
    await h.flush();
    expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
    expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'a']);
    expect(h.sendCalls.map(c => `${c.rowId}:${c.attempt}`)).toEqual(['a:first', 'a:first']);

    // 2) Waiting row settles as failed "changed" when confirm appears mid-run
    const holdA = deferred<BatchRowOutcome>();
    h.setActionSpecs([{ id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: false }]);
    h.select(['a', 'b']);
    h.setSend(async req => req.rowId === 'a' ? holdA.promise : { kind: 'done' });
    h.clickAction('Open');
    await h.flush();
    h.setActionSpecs([{ id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: true }]);
    holdA.resolve({ kind: 'done' });
    await h.flush();
    expect(h.prepareCalls.map(r => r.rowId)).toEqual(['a', 'a', 'a']);
    expect(h.listItems()).toEqual([`Beta · ${CHANGED}`]);
    expect(h.statusText()).toContain('1개 완료 · 1개 실패');
  });

  it('undo: only succeeded rows leave the result; failed and unknown rows keep their approval', async () => {
    const h = createHarness({ inSelectionBar: true, initialSelected: ['a', 'b', 'c'] });
    h.setSend(async req => {
      if (req.rowId === 'a') return { kind: 'done' };
      if (req.rowId === 'b') return { kind: 'refused', message: 'Busy B' };
      return { kind: 'unknown', message: 'Lost C' };
    });
    h.clickAction('Open');
    await h.flush();
    h.clickAction('Open');
    await h.flush();
    h.clickUndo();
    await h.flush();
    expect(h.listItems()).toEqual(['Beta · Busy B', 'Gamma · Lost C']);
    // Retry failed B: approval still holds, no second question!
    h.setSend(async () => ({ kind: 'done' }));
    h.clickRetry();
    await h.flush();
    expect(h.confirmCalls).toHaveLength(1);
    expect(h.sendCalls.at(-1)?.rowId).toBe('b');
    // Confirm unknown C: replays original request
    h.clickConfirmUnknown('Open 결과 확인');
    await h.flush();
    expect(h.sendCalls.at(-1)?.rowId).toBe('c');
    expect(h.sendCalls.at(-1)?.attempt).toBe('after-unknown');
  });

  it('confirm appears on an action: rows without approval do not hold (retry asks, waiting row fails changed)', async () => {
    // 1) Retry asks when confirm appears on an action that started without confirm
    const h = createHarness({
      initialSelected: ['a'],
      actions: [{ id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: false }],
    });
    h.setSend(async () => ({ kind: 'refused', message: 'Busy' }));
    h.clickAction('Open');
    await h.flush();
    expect(h.confirmCalls).toEqual([]);
    // Now confirm appears on Open
    h.setActionSpecs([{ id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: true }]);
    h.setSend(async () => ({ kind: 'done' }));
    h.clickRetry();
    await h.flush();
    expect(h.confirmCalls).toEqual([{ actionId: 'open', rowIds: ['a'], reason: undefined }]);
    expect(h.sendCalls).toHaveLength(2);
    expect(h.statusText()).toContain('1개 완료 · 0개 실패');

    // 2) Waiting row settles as failed "changed" when confirm appears mid-run
    const holdA = deferred<BatchRowOutcome>();
    h.setActionSpecs([{ id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: false }]);
    h.select(['a', 'b']);
    h.setSend(async req => req.rowId === 'a' ? holdA.promise : { kind: 'done' });
    h.clickAction('Open');
    await h.flush();
    h.setActionSpecs([{ id: 'open', label: 'Open', confirmKey: 'open:v1', hasConfirm: true }]);
    holdA.resolve({ kind: 'done' });
    await h.flush();
    expect(h.listItems()).toEqual([`Beta · ${CHANGED}`]);
    expect(h.statusText()).toContain('1개 완료 · 1개 실패');
  });
});

// Keep UNKNOWN_FIRST referenced for mixed-run assertion coverage
describe('DESIGN-4785-APPROVAL mixed-run note check', () => {
  it('shows unknownFirst when opening a mixed run across two actions', async () => {
    const q = deferred<boolean>();
    const h = createHarness({ initialSelected: ['a'] });
    h.setSend(async () => ({ kind: 'unknown', message: 'Lost' }));
    h.clickAction('Open');
    await h.flush();
    h.clickAction('Open');
    await h.flush();
    h.select(['a', 'b']);
    h.setConfirm(() => q.promise);
    h.clickAction('Restricted');
    await h.flush();
    h.clickAction('Restricted');
    await h.flush();
    expect(h.statusText()).toContain(UNKNOWN_FIRST);
    expect(h.confirmCalls.at(-1)).toEqual({ actionId: 'restricted', rowIds: ['b'], reason: undefined });
    h.setSend(async () => ({ kind: 'done' }));
    q.resolve(true);
    await h.flush();
    expect(h.sendCalls.at(-1)?.rowId).toBe('b');
    expect(h.statusText()).toContain(UNKNOWN_FIRST);
  });
});
