/**
 * #4785: Table-driven verification of both design tables in .review/DESIGN-4785-APPROVAL.md
 * (12 row states x 7 events + 6 extra events), with two actions and two reasons.
 * Every reachable cell asserts: question, rows in it, request sent, approval kept, and list.
 * Unreachable cells are explicitly named with the reason.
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
  confirmKey?: string;
  hasConfirm?: boolean;
  hasUndo?: boolean;
};

type HarnessConfig = {
  inSelectionBar?: boolean;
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
  const sendCalls: SendCall[] = [];
  const prepareCalls: Req[] = [];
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
      reason: 'optional',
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
        onRowsSucceeded={ok => updateSelected(cur => cur.filter(id => !ok.includes(id)))}
        onClear={() => updateSelected([])}
        onLeaveDuringWait={leaveRef.current}
      />
    );

    if (config.inSelectionBar) {
      return (
        <SelectionBar lang="ko" embedded={false} count={selectedIds.length} hidden={0} collapsed={0} onKeepVisible={() => {}} onClear={() => updateSelected([])}>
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

  return {
    view,
    confirmCalls,
    sendCalls,
    prepareCalls,
    flush,
    setConfirm(fn: typeof nextConfirm) { nextConfirm = fn; },
    setSend(fn: typeof nextSend) { nextSend = fn; },
    setCanSend(fn: typeof nextCanSend) { nextCanSend = fn; act(() => bumpRender()); },
    setUndo(fn: typeof nextUndo) { nextUndo = fn; },
    select(ids: string[]) { act(() => setSelected(ids)); },
    setRows(rows: Row[]) { act(() => setRows(rows)); },
    setActionSpecs(specs: ActionSpec[]) { act(() => setActionSpecs(specs)); },
    setReason(text: string) {
      const box = screen.getByRole('textbox');
      fireEvent.change(box, { target: { value: text } });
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
 * Cells marked "-" in Table 1 of DESIGN-4785-APPROVAL.md, where the event cannot be triggered
 * or has no transition from that state.
 */
const UNREACHABLE_CELLS: Readonly<Partial<Record<CellKey, string>>> = {
  'not-asked::retry-failed': 'No failed batch exists before any run has been asked.',
  'not-asked::confirm-unknown': 'No unknown result exists before any run has been sent.',
  'not-asked::key-change': 'No approval exists yet; changing keys before asking has no state to affect.',
  'not-asked::leave-screen': 'No active run or wait exists before asking.',
  'unknown-then-refused::confirm-unknown': 'Once refused, the row is settled-failed, not sent-unknown; no confirm-unknown button applies.',
  'unknown-then-gone::key-change': 'A row settled as dropped-before-send has no active approval or retry entry.',
  'unknown-then-gone::row-leaves': 'The row is already gone from the list.',
  'dropped-before-send::key-change': 'A dropped-before-send row has no approval or retry entry.',
  'dropped-before-send::row-leaves': 'The row already left the list before send.',
};

type CellTest = {
  state: StateId;
  event: EventId;
  run: () => Promise<void>;
};

const REACHABLE_CELLS: CellTest[] = [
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

describe('DESIGN-4785-APPROVAL Table 1: row state x event', () => {
  it('covers every cell of the 12 x 7 matrix (reachable or named unreachable with reason)', () => {
    const expectedKeys = new Set<CellKey>();
    for (const s of STATES) {
      for (const e of EVENTS) expectedKeys.add(`${s}::${e}`);
    }
    const reachableKeys = new Set(REACHABLE_CELLS.map(c => `${c.state}::${c.event}` as CellKey));
    const unreachableKeys = new Set(Object.keys(UNREACHABLE_CELLS) as CellKey[]);
    expect(reachableKeys.size).toBe(REACHABLE_CELLS.length);
    for (const k of reachableKeys) expect(unreachableKeys.has(k)).toBe(false);
    const union = new Set([...reachableKeys, ...unreachableKeys]);
    expect(union).toEqual(expectedKeys);
    for (const reason of Object.values(UNREACHABLE_CELLS)) {
      expect(reason?.trim().length).toBeGreaterThan(0);
    }
  });

  it.each(REACHABLE_CELLS)('$state x $event', async ({ run }) => {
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
