import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Result } from '@ap/contracts';
import { useMessages } from '@ap/kernel';
import { Button, FieldLabel, FormField, Input, useFormSurface } from '@ap/ui';
import { X } from 'lucide-react';
import { ACTION_OUTCOME_MESSAGES } from '../action-outcome/messages';
import type { StatusChangeTarget } from '../status-change/StatusChangeControl';
import { useSelectionActionsSlot } from './selectionBar';
import {
  hasRetryableRows, planRun, rememberConfirmations, settledAttempts, waitingRows,
  type AttemptRecords, type ConfirmationLedger, type RunMode,
} from './batchAttempts';
import { approvalHolds, readActionApproval, readRowApproval, runBatch, type ActionApproval, type Approval } from './batchRun';

const messages = {
  selected: { ko: '{count}개 선택', en: '{count} selected' },
  reason: { ko: '사유', en: 'Reason' },
  required: { ko: '필수', en: 'Required' },
  requiredReasonPlaceholder: { ko: '사유 (필수)', en: 'Reason *' },
  reasonRequired: { ko: '사유를 입력해 주세요.', en: 'Enter a reason.' },
  running: { ko: '처리 중', en: 'Working' },
  resume: { ko: '{seconds}초 뒤 이어서 처리합니다', en: 'Resuming in {seconds} seconds' },
  resumeShort: { ko: '{seconds}초 뒤 재개', en: 'In {seconds}s' },
  remaining: { ko: '남은 행 {count}개', en: 'Rows remaining: {count}' },
  remainingShort: { ko: '{count}개 남음', en: '{count} left' },
  waiting: { ko: '대기 중', en: 'Waiting' },
  results: { ko: '{succeeded}개 완료 · {failed}개 실패', en: '{succeeded} succeeded · {failed} failed' },
  resultsWithUnknown: { ko: '{succeeded}개 완료 · {failed}개 실패 · {unknown}개 미확정', en: '{succeeded} succeeded · {failed} failed · {unknown} unconfirmed' },
  retry: { ko: '실패한 행만 다시 시도', en: 'Retry failed rows' },
  unknownResults: { ko: '미확정 결과', en: 'Unconfirmed results' },
  earlierUnknown: { ko: '이전 실행의 미확정 결과', en: 'Earlier unconfirmed results' },
  confirmAgain: { ko: '{action} 결과 확인', en: 'Confirm {action} results' },
  clear: { ko: '선택 해제', en: 'Clear selection' },
  unexpected: { ko: '처리 결과를 확인하지 못했습니다.', en: 'Could not confirm the result.' },
  changedWhileAsking: { ko: '확인하는 동안 선택이나 권한이 바뀌어 보내지 않았습니다. 다시 확인해 주세요.', en: 'The selection or permission changed while you were confirming, so nothing was sent. Confirm again.' },
  unknownFirst: { ko: '앞서 보낸 결과를 아직 확인하지 못한 행은 보내지 않았습니다. 먼저 결과를 확인해 주세요.', en: 'Rows whose earlier result is still unconfirmed were not sent. Confirm those results first.' },
  nothingSentUnknownFirst: { ko: '이번에는 보낸 행이 없습니다. 앞서 보낸 결과를 먼저 확인해 주세요.', en: 'Nothing was sent this time. Confirm the earlier result first.' },
  succeededRows: { ko: '완료: {names}', en: 'Succeeded: {names}' },
  resultDetails: { ko: '결과 상세', en: 'Result details' },
  undo: { ko: '일괄 변경 되돌리기', en: 'Undo bulk change' },
  undone: { ko: '{count}개를 되돌렸습니다.', en: 'Undid {count}.' },
};

export type BatchRowOutcome =
  | { kind: 'done' }
  | { kind: 'refused'; message: string }
  | { kind: 'gone' }
  | { kind: 'unknown'; message: string }
  | { kind: 'retry-after'; seconds: number; message: string };

export type BatchSendAttempt =
  /** First send of the prepared request. */
  | 'first'
  /** Resend after all earlier sends of this request were unapplied. */
  | 'after-unapplied'
  /** Confirm an earlier unknown result by replaying with the same key. */
  | 'after-unknown';

/** Without the optional fields, `ok: true` restored every id and `ok: false` none. */
export type BatchUndoResult = Result<unknown> & {
  /** The rows this call restored. They leave the result; with `ok: false` the others keep the button. */
  undoneIds?: readonly string[];
  /** Shown beside the outcome, e.g. the rows left alone because someone changed them since. */
  note?: string;
};

export type BatchAction<Row, Request> = {
  id: string;
  label: string | ((count: number) => string);
  tone?: 'danger';
  reason: StatusChangeTarget['reason'];
  reasonMaxLength?: number;
  /** Before each send except an unknown-result confirmation, return a refusal message, 'gone', or null to proceed. */
  canSend(row: Row): null | string | 'gone';
  /** Capture the approved reason, request identity and permission boundary once per attempt. */
  prepare(row: Row, reason: string | undefined): Request;
  /**
   * Check the prepared request's permission boundary before sending. A resend reuses the prepared request.
   * `retry-after` means this send was not applied.
   * Cancellation or deselection may discard an unapplied request and let a later run prepare anew.
   * Keep an unknown request until confirmed. A run's result counts only the rows that run planned.
   */
  send(request: Request, ctx: { signal: AbortSignal; attempt: BatchSendAttempt }): Promise<BatchRowOutcome>;
  /**
   * Optional key for the action's own write meaning. Read once when `confirm` opens and stored on each approved row;
   * compared before each new send, unapplied resend (`after-unapplied`) and failed-row retry. A throwing getter is unreadable and never matches.
   */
  confirmKey?: string;
  /**
   * Optional key for a row's write inputs. Read once when `confirm` opens and stored on each approved row;
   * compared before each new send, unapplied resend (`after-unapplied`) and failed-row retry. A throwing call is unreadable and never matches.
   */
  rowConfirmKey?(row: Row): string;
  /**
   * Ask before a new run, e.g. with a page-owned dialog. Nothing is prepared, sent or locked before approval; `false`, `[]`,
   * or a rejection returns focus to the action's button. Rows with an unconfirmed result under any offered action are left out
   * before `confirm` opens; if no listed row remains, `confirm` is not called and the bar tells the user to confirm earlier results first.
   * Only rows handed to `confirm` can be approved: returning `true` approves all of them and returning a list of row IDs approves
   * only those rows. Each approved row keeps its own approval (`confirmKey` and `reason` rule read once per question,
   * `rowConfirmKey` once per listed row at opening), and the approved run sends the exact reason shown to `confirm`.
   * If the selection, the action, its `reason` rule, a `canSend` answer, `confirmKey` or `rowConfirmKey` changed meanwhile
   * (or a key throws), nothing is sent and the bar says so.
   * An explicit retry of failed rows reuses each row's approval when it still holds, and opens `confirm` again for the failed rows
   * sharing the first mismatched row's reason otherwise.
   */
  confirm?(rows: readonly Row[], reason: string | undefined): Promise<boolean | readonly string[]>;
  /**
   * Offer «일괄 변경 되돌리기» next to the result, for the rows the shown result counts as succeeded, until the next run or clear. `ok: false` is a
   * refusal, so the change stays; `unavailable` or a rejection leaves it open. Both keep the button, so repeating the call must be safe.
   */
  undo?(succeededIds: readonly string[]): Promise<BatchUndoResult>;
};

export type BatchActionBarProps<Row, Request> = {
  rows: readonly Row[];
  /** Use the explicit IDs from the table's selection, resolved against rows. */
  selectedIds: readonly string[];
  getRowId(row: Row): string;
  getRowLabel(row: Row): string;
  actions: readonly BatchAction<Row, Request>[];
  /** Subtract the reported IDs from the current selection as each row succeeds. */
  onRowsSucceeded(ids: readonly string[]): void;
  /** Remove selected IDs found missing before a write could have been applied. */
  onRowsUnavailable?(ids: readonly string[]): void;
  /** Lock the consumer's selection synchronously while the signal is present. */
  onRunChange?(signal: AbortSignal | null): void;
  /** One notification per run with at least one new success. */
  onSuccess?(count: number): void;
  /** Report settled outcomes when an unmount interrupts a wait. */
  onLeaveDuringWait?: LeaveNotice;
  /** Outside `PlatformDataTable.rowSelection`, pass unconfirmed rows as the 3rd `onLeaveDuringWait` argument instead of merging them into `failures`. Default `false`. */
  separateUnknownOnLeave?: boolean;
  /**
   * Which address moves drop this bar and its kept reason draft, so the host asks first.
   * Defaults to `'path'` (leaving the screen asks; same-path filters/searches do not).
   */
  leaves?: 'path' | 'address' | { pageKeys: readonly string[] };
  onClear?(): void;
  /** Places compact selection controls in a caller-owned toolbar. Results stay where the bar is mounted. */
  renderToolbar?(controls: ReactNode): ReactNode;
};

type LeaveRow = { rowId: string; label: string; reason: string };
type LeaveNotice = (
  succeeded: number,
  failures: readonly { label: string; reason: string }[],
  unknowns?: readonly { label: string; reason: string }[],
) => void;
type Batch<Request> = { actionId: string; records: AttemptRecords<Request> };
type RunPhase<Request> =
  | { kind: 'idle' | 'running'; batch?: Batch<Request> }
  | { kind: 'waiting'; seconds: number; batch: Batch<Request> };
type ActiveRun<Request> = {
  controller: AbortController;
  unlock(): void;
  onLeaveDuringWait: LeaveNotice | undefined;
  separateUnknown: boolean;
  succeededBefore: number;
  wait?: Batch<Request>;
};

function summarize<Request>(records: AttemptRecords<Request>) {
  let succeeded = 0;
  const failures: LeaveRow[] = [];
  const unknowns: LeaveRow[] = [];
  const combined: LeaveRow[] = [];
  for (const attempt of settledAttempts(records)) {
    if (attempt.state === 'settled-ok') succeeded++;
    if (attempt.state === 'settled-failed') {
      const row = { rowId: attempt.rowId, label: attempt.label, reason: attempt.message };
      failures.push(row);
      combined.push(row);
    }
    if (attempt.state === 'sent-unknown') {
      const row = { rowId: attempt.rowId, label: attempt.label, reason: attempt.message };
      unknowns.push(row);
      combined.push(row);
    }
  }
  return { succeeded, failures, unknowns, combined };
}

/** What each selected row would answer if the action ran now; equal answers mean the selection's `canSend` state still holds. */
function sendAnswers<Row, Request>(action: BatchAction<Row, Request>, selection: ReadonlyMap<string, unknown>, byId: ReadonlyMap<string, Row>) {
  return new Map([...selection.keys()].map(id => {
    const row = byId.get(id);
    if (row === undefined) return [id, 'gone' as const] as const;
    // A throwing check is reported per row by the run itself.
    let answer: null | string | 'gone' | undefined;
    try { answer = action.canSend(row); } catch { answer = undefined; }
    return [id, answer] as const;
  }));
}

function isUnknownUnderOfferedActions<Request>(
  rowId: string,
  actions: readonly { id: string }[],
  confirmations: ConfirmationLedger<Request>,
): boolean {
  return actions.some(item => confirmations.get(item.id)?.has(rowId) === true);
}

export function BatchActionBar<Row, Request>({
  rows, selectedIds, getRowId, getRowLabel, actions, onRowsSucceeded, onRowsUnavailable, onRunChange, onSuccess, onLeaveDuringWait, separateUnknownOnLeave = false, leaves = 'path', onClear, renderToolbar,
}: BatchActionBarProps<Row, Request>) {
  const t = useMessages(messages);
  const common = useMessages(ACTION_OUTCOME_MESSAGES);
  // The table's own bar draws the frame, the count and «선택 해제». This bar draws the result there and puts its actions into the row with the count.
  const actionsSlot = useSelectionActionsSlot();
  const inSelectionBar = actionsSlot !== undefined && !renderToolbar;
  const managesFocus = Boolean(renderToolbar) || inSelectionBar || actions.some(item => item.confirm || item.undo);
  const reasonId = useId();
  const countId = useId();
  const reasonInput = useRef<HTMLInputElement>(null);
  const focusOnReveal = useRef(false);
  const runFocusOrigin = useRef<Element | null>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const confirmUnknownRef = useRef<HTMLButtonElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const focusAfterUndo = useRef(false);
  const actionButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const activeRun = useRef<ActiveRun<Request> | null>(null);
  /** The open question or running undo. No run starts beside it, and an answer that comes back to another token is ignored. */
  const held = useRef<object | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirmations, setConfirmations] = useState<ConfirmationLedger<Request>>(() => new Map());
  const [draft, setDraft] = useState<{ actionId: string; reason: string; showReasonError?: boolean } | null>(null);
  const [phase, setPhase] = useState<RunPhase<Request>>({ kind: 'idle' });
  const pending = phase.kind !== 'idle';
  if (!pending && selectedIds.length === 0 && draft !== null && !draft.reason.trim()) setDraft(null);
  const action = actions.length === 1 ? actions[0] : actions.find(item => item.id === draft?.actionId);
  const reason = draft?.actionId === action?.id ? draft?.reason ?? '' : '';
  const hasTypedReason = Boolean(
    draft && draft.reason.trim().length > 0 && actions.some(item => item.id === draft.actionId && item.reason !== 'forbidden'),
  );
  const surface = useFormSurface({
    values: { draft },
    dirty: !pending && hasTypedReason,
    active: !pending && hasTypedReason,
    modal: true,
    leaves,
    onSubmit: () => {},
    onRouteDiscard: () => setDraft(null),
  });
  const reasonError = action?.reason === 'required' && draft?.actionId === action.id && draft.showReasonError && !reason.trim();
  const byId = new Map(rows.map(row => [getRowId(row), row]));
  const selection = new Map(selectedIds.map(id => {
    const row = byId.get(id);
    return [id, row === undefined ? undefined : getRowLabel(row)] as const;
  }));
  const retryAction = actions.find(item => item.id === phase.batch?.actionId);
  const current = { byId, selection, actions, confirmations, draft, execute };
  const latest = useRef(current);
  useLayoutEffect(() => { latest.current = current; });
  useLayoutEffect(() => () => { held.current = null; }, []);
  useLayoutEffect(() => {
    if (pending || !onRowsUnavailable) return;
    const missing = selectedIds.filter(id => !byId.has(id) &&
      !actions.some(target => confirmations.get(target.id)?.has(id)));
    if (missing.length > 0) onRowsUnavailable(missing);
  });
  useLayoutEffect(() => () => {
    const active = activeRun.current;
    if (!active) return;
    active.controller.abort();
    activeRun.current = null;
    active.unlock();
    if (!active.wait || !active.onLeaveDuringWait) return;
    const { succeeded, failures, unknowns, combined } = summarize(active.wait.records);
    if (active.separateUnknown) {
      if (succeeded > 0 || failures.length > 0 || unknowns.length > 0) active.onLeaveDuringWait(succeeded, failures, unknowns);
    } else if (succeeded > 0 || combined.length > 0) {
      active.onLeaveDuringWait(succeeded, combined);
    }
  }, []);
  useLayoutEffect(() => {
    if (reasonError || focusOnReveal.current) reasonInput.current?.focus();
    focusOnReveal.current = false;
  }, [reasonError, action?.id]);
  useLayoutEffect(() => {
    const origin = runFocusOrigin.current;
    const summary = summaryRef.current;
    if (!origin || !summary) return;
    if (!pending) runFocusOrigin.current = null;
    const progress = progressRef.current;
    const { activeElement, body } = summary.ownerDocument;
    if (activeElement !== origin && activeElement !== progress && activeElement !== summary && activeElement !== body) return;
    const next = [retryRef.current, confirmUnknownRef.current, undoRef.current].find(button => button && !button.disabled);
    if (!pending && next) next.focus();
    else (progress ?? summary).focus();
  }, [phase, selectedIds.length, pending]);
  useLayoutEffect(() => {
    if (undoing || !focusAfterUndo.current) return;
    focusAfterUndo.current = false;
    const summary = summaryRef.current;
    const active = summary?.ownerDocument.activeElement;
    // Focus the user moved elsewhere meanwhile stays there.
    if (active === summary?.ownerDocument.body || active === undoRef.current) (undoRef.current ?? summary)?.focus();
  }, [undoing]);

  function readReasonRule(target: BatchAction<Row, Request>): BatchAction<Row, Request>['reason'] | undefined {
    try { return target.reason; } catch { return undefined; }
  }

  function requireReason(target: BatchAction<Row, Request>) {
    const current = target.id === action?.id;
    // Text already typed for this action stays; pressing the action sends it.
    if (current && (reasonError || reason.trim())) reasonInput.current?.focus();
    else setDraft({ actionId: target.id, reason: current ? reason : '', showReasonError: true });
  }

  function press(target: BatchAction<Row, Request>) {
    const current = target.id === action?.id;
    const reasonRule = readReasonRule(target);
    if (reasonRule === 'required' && (!current || !reason.trim())) {
      requireReason(target);
      return;
    }
    if (reasonRule === 'optional' && !current) {
      // The newly mounted field takes over from the standalone action buttons.
      focusOnReveal.current = reasonInput.current === null;
      setDraft({ actionId: target.id, reason: '' });
    } else if (target.confirm) void ask(target, reason, reasonRule);
    else if (reasonRule !== undefined) void execute(target, 'new', reason);
  }

  function sharedReasonOf(reasonRule: BatchAction<Row, Request>['reason'] | undefined, enteredReason: string | undefined) {
    return reasonRule === 'forbidden' || reasonRule === undefined ? undefined : enteredReason?.trim() || undefined;
  }

  async function askApproval(
    target: BatchAction<Row, Request>,
    actionApproval: ActionApproval | null,
    askedSelection: ReadonlyMap<string, string | undefined>,
    liveSelectionFor: (live: typeof current) => ReadonlyMap<string, string | undefined>,
    confirmReason: string | undefined,
    initialNote: string | null,
    focusOnRefusal: () => HTMLButtonElement | null | undefined,
    onApproved: (
      live: typeof current,
      liveTarget: BatchAction<Row, Request>,
      approvals: ReadonlyMap<string, Approval>,
    ) => void,
  ) {
    if (activeRun.current || held.current || selection.size === 0) return;
    const question = {};
    held.current = question;
    setNote(initialNote);
    const asked = sendAnswers(target, askedSelection, byId);
    const askedRows: Row[] = [];
    const askedApprovals = new Map<string, Approval | null>();
    for (const id of askedSelection.keys()) {
      const row = byId.get(id);
      if (row !== undefined) {
        askedRows.push(row);
        askedApprovals.set(id, readRowApproval(actionApproval, target, row));
      }
    }
    let answer: boolean | readonly string[] = false;
    try {
      answer = (await target.confirm?.(askedRows, confirmReason)) ?? false;
    } catch {
      // A dialog that failed or was torn down did not say yes.
    }
    if (held.current !== question) return;
    held.current = null;
    const returnedIds = Array.isArray(answer) ? answer : null;
    const approved = answer === true || (returnedIds !== null && returnedIds.length > 0);
    if (approved) {
      const live = latest.current;
      const liveTarget = live.actions.find(item => item.id === target.id);
      const answers = liveTarget && sendAnswers(liveTarget, liveSelectionFor(live), live.byId);
      const sameRows = liveTarget !== undefined && answers !== undefined && answers.size === asked.size
        && [...asked].every(([id, prevAnswer]) => {
          if (!answers.has(id) || answers.get(id) !== prevAnswer) return false;
          if (!askedApprovals.has(id)) return true;
          const approval = askedApprovals.get(id);
          const liveRow = live.byId.get(id);
          return approval !== null && approval !== undefined && liveRow !== undefined && approvalHolds(approval, liveTarget, liveRow);
        });
      const validSubset = returnedIds === null || returnedIds.every(id => askedApprovals.has(id));
      if (sameRows && validSubset) {
        const chosen = returnedIds ?? [...askedApprovals.keys()];
        const approvals = new Map<string, Approval>();
        for (const id of chosen) {
          const approval = askedApprovals.get(id);
          if (approval) approvals.set(id, approval);
        }
        onApproved(live, liveTarget, approvals);
        return;
      }
      setNote(t('changedWhileAsking'));
    }
    const button = focusOnRefusal();
    if (button && !button.disabled) button.focus();
    else summaryRef.current?.focus();
  }

  function ask(target: BatchAction<Row, Request>, enteredReason: string, reasonRule: BatchAction<Row, Request>['reason'] | undefined) {
    if (activeRun.current || held.current || selection.size === 0) return;
    const filtered = new Map([...selection].filter(([id]) => !isUnknownUnderOfferedActions(id, actions, confirmations)));
    const leftOut = filtered.size < selection.size;
    const hasListedRow = [...filtered.keys()].some(id => byId.has(id));
    if (!hasListedRow) {
      if (leftOut) setNote(t('nothingSentUnknownFirst'));
      return;
    }
    const actionApproval = reasonRule === undefined ? null : readActionApproval(target, reasonRule);
    const confirmReason = sharedReasonOf(actionApproval?.reasonRule ?? reasonRule, enteredReason);
    return askApproval(
      target,
      actionApproval,
      filtered,
      live => new Map([...live.selection].filter(([id]) => !isUnknownUnderOfferedActions(id, live.actions, live.confirmations))),
      confirmReason,
      leftOut ? t('unknownFirst') : null,
      () => actionButtonRefs.current.get(target.id),
      (live, liveTarget, approvals) => {
        void live.execute(liveTarget, 'new', confirmReason, undefined, approvals);
      },
    );
  }

  function retryFailed(target: BatchAction<Row, Request>, mode: RunMode, batch: Batch<Request>) {
    if (activeRun.current || held.current || selection.size === 0) return;
    if (!target.confirm) {
      void execute(target, mode, undefined, batch.records);
      return;
    }
    const allFailed = settledAttempts(batch.records).filter(attempt =>
      attempt.state === 'settled-failed' && selection.has(attempt.rowId) && byId.has(attempt.rowId));
    const retriedFailed = allFailed.filter(attempt => !isUnknownUnderOfferedActions(attempt.rowId, actions, confirmations));
    const leftOut = retriedFailed.length < allFailed.length;
    if (retriedFailed.length === 0) {
      if (mode === 'retry' && hasRetryableRows(batch.records, selection, 'unknown')) {
        void execute(target, mode, undefined, batch.records, new Map());
        return;
      }
      if (leftOut) setNote(t('nothingSentUnknownFirst'));
      return;
    }
    const firstInvalid = retriedFailed.find(attempt => {
      const row = byId.get(attempt.rowId);
      return row !== undefined && !approvalHolds(attempt.approval, target, row);
    });
    if (!firstInvalid) {
      const heldApprovals = new Map<string, Approval>();
      for (const attempt of retriedFailed) {
        if (attempt.approval) heldApprovals.set(attempt.rowId, attempt.approval);
      }
      void execute(target, mode, undefined, batch.records, heldApprovals);
      return;
    }
    const askReason = firstInvalid.reason;
    const reasonRule = readReasonRule(target);
    if (reasonRule === 'required' && !askReason?.trim()) {
      requireReason(target);
      return;
    }
    const askedFailed = retriedFailed.filter(attempt => attempt.reason === askReason);
    const askedSelection = new Map(askedFailed.map(attempt => [attempt.rowId, selection.get(attempt.rowId)] as const));
    const actionApproval = reasonRule === undefined ? null : readActionApproval(target, reasonRule);
    return askApproval(
      target,
      actionApproval,
      askedSelection,
      live => new Map([...askedSelection.keys()]
        .filter(id => live.selection.has(id) && !isUnknownUnderOfferedActions(id, live.actions, live.confirmations))
        .map(id => [id, live.selection.get(id)] as const)),
      askReason,
      leftOut ? t('unknownFirst') : null,
      () => retryRef.current,
      (live, liveTarget, approvals) => {
        void live.execute(liveTarget, mode, undefined, batch.records, approvals);
      },
    );
  }

  async function undoSucceeded() {
    const batch = phase.batch;
    if (!retryAction?.undo || !batch || succeededRows.length === 0 || activeRun.current || held.current) return;
    const token = {};
    held.current = token;
    setNote(null);
    setUndoing(true);
    let result: BatchUndoResult;
    try {
      result = await retryAction.undo(succeededRows.map(row => row.rowId));
    } catch {
      result = { ok: false, reason: 'unavailable' };
    }
    if (held.current !== token) return;
    held.current = null;
    focusAfterUndo.current = true;
    setUndoing(false);
    const undone = new Set(result.undoneIds ?? (result.ok ? succeededRows.map(row => row.rowId) : []));
    if (result.ok || undone.size > 0) {
      // The undone rows leave the result, so a later retry cannot offer them for undo again.
      const remaining = new Map([...batch.records].filter(([id, attempt]) => attempt.state !== 'settled-ok' || !result.ok && !undone.has(id)));
      const left = summarize(remaining);
      setPhase({ kind: 'idle', batch: left.failures.length > 0 || left.unknowns.length > 0 || left.succeeded > 0 ? { ...batch, records: remaining } : undefined });
    }
    setNote([
      undone.size > 0 || result.ok && !result.note ? t('undone', { count: undone.size }) : null,
      result.ok ? null : result.reason === 'unavailable' ? common('actionOutcomeUndoUnknown')
        : common('actionOutcomeUndoFailed', { message: result.detail ?? common('actionOutcomeUndoRefused') }),
      result.note,
    ].filter(Boolean).join(' '));
  }

  async function execute(
    target: BatchAction<Row, Request>,
    mode: RunMode,
    enteredReason?: string,
    retryRecords?: AttemptRecords<Request>,
    approvals?: ReadonlyMap<string, Approval>,
  ) {
    if (activeRun.current || held.current || selection.size === 0) return;
    const sharedReason = approvals !== undefined ? enteredReason : sharedReasonOf(target.reason, enteredReason);
    if (approvals === undefined && mode === 'new' && target.reason === 'required' && !sharedReason) return;
    const prior = retryRecords ?? confirmations.get(target.id) ?? new Map();
    const planned = planRun(selection, prior, sharedReason, mode, approvals);
    if (planned.size === 0) return;
    const plannedWaitingIds = new Set<string>();
    for (const [id, attempt] of planned) {
      if (attempt.state === 'waiting') plannedWaitingIds.add(id);
    }
    const skippedUnknown = approvals !== undefined && (mode === 'new'
      ? [...selection.keys()].some(id => isUnknownUnderOfferedActions(id, actions, confirmations))
      : settledAttempts(prior).some(attempt =>
        attempt.state === 'settled-failed' && selection.has(attempt.rowId) && byId.has(attempt.rowId)
        && isUnknownUnderOfferedActions(attempt.rowId, actions, confirmations)));
    setNote(skippedUnknown ? t('unknownFirst') : null);
    const controller = new AbortController();
    const unlock = () => onRunChange?.(null);
    const succeededBefore = mode === 'new' ? 0 : summarize(prior).succeeded;
    const run: ActiveRun<Request> = { controller, unlock, onLeaveDuringWait, separateUnknown: inSelectionBar || separateUnknownOnLeave, succeededBefore };
    if (managesFocus) runFocusOrigin.current = summaryRef.current?.ownerDocument.activeElement ?? null;
    activeRun.current = run;
    onRunChange?.(controller.signal);
    setPhase({ kind: 'running' });
    const records = await runBatch({
      actionId: target.id, records: planned, signal: controller.signal, getLive: () => latest.current,
      onRowsSucceeded, unexpected: t('unexpected'), changed: t('changedWhileAsking'),
      onWait: (seconds, records) => {
        const batch = { actionId: target.id, records: new Map(records) };
        run.wait = batch;
        setPhase({ kind: 'waiting', seconds, batch });
      },
      onResume: () => {
        setPhase({ kind: 'running', batch: run.wait });
        delete run.wait;
      },
    });
    if (!records || controller.signal.aborted) return;
    setConfirmations(ledger => rememberConfirmations(ledger, target.id, records));
    activeRun.current = null;
    unlock();
    setPhase({ kind: 'idle', batch: { actionId: target.id, records } });
    const unavailable = Array.from(records.values())
      .filter(attempt => attempt.state === 'dropped-before-send')
      .map(attempt => attempt.rowId);
    if (unavailable.length > 0) onRowsUnavailable?.(unavailable);
    const completed = summarize(records);
    const newlySucceeded = completed.succeeded - succeededBefore;
    if (newlySucceeded > 0) onSuccess?.(newlySucceeded);
    if (completed.failures.length === 0 && completed.unknowns.length === 0) {
      const succeededReasonsThisRun = new Set<string | undefined>();
      for (const id of plannedWaitingIds) {
        const attempt = records.get(id);
        if (attempt?.state === 'settled-ok') succeededReasonsThisRun.add(attempt.reason);
      }
      const liveDraft = latest.current.draft;
      if (liveDraft !== null && liveDraft.actionId === target.id) {
        const liveReason = liveDraft.reason.trim() || undefined;
        const clearEmptyOnNew = mode === 'new' && liveReason === undefined;
        const clearSentReason = liveReason !== undefined && succeededReasonsThisRun.has(liveReason);
        if (clearEmptyOnNew || clearSentReason) {
          surface.markSaved();
          setDraft(null);
        }
      }
    }
  }

  function clear() {
    const active = activeRun.current;
    const wait = active?.wait;
    if ((active && !wait) || undoing) return;
    held.current = null;
    setNote(null);
    runFocusOrigin.current = null;
    active?.controller.abort();
    activeRun.current = null;
    active?.unlock();
    setDraft(null);
    let batch: Batch<Request> | undefined;
    if (active && wait) {
      setConfirmations(ledger => rememberConfirmations(ledger, wait.actionId, wait.records));
      const { succeeded, failures, unknowns } = summarize(wait.records);
      const newlySucceeded = succeeded - active.succeededBefore;
      if (newlySucceeded > 0) onSuccess?.(newlySucceeded);
      if (succeeded > 0 || failures.length > 0 || unknowns.length > 0) {
        const settled = settledAttempts(wait.records);
        batch = { actionId: wait.actionId, records: new Map(settled.map(attempt => [attempt.rowId, attempt])) };
      }
    }
    setPhase({ kind: 'idle', batch });
    onClear?.();
  }

  const hasSelection = selection.size > 0;
  const displayedSelectionCount = [...selection.values()].filter(label => label !== undefined).length;
  const waiting = phase.kind === 'waiting' && retryAction ? waitingRows(phase.batch.records, selection) : [];
  const results = phase.batch && summarize(phase.batch.records);
  const report = results && (phase.kind === 'idle' || results.succeeded > 0 || results.failures.length > 0 || results.unknowns.length > 0) ? results : null;
  const succeededRows = phase.kind === 'idle' && phase.batch && retryAction?.undo
    ? settledAttempts(phase.batch.records).filter(attempt => attempt.state === 'settled-ok') : [];
  const earlierConfirmations = pending ? [] : actions.flatMap(target => {
    const retained = confirmations.get(target.id);
    if (!retained) return [];
    const earlier = new Map(retained);
    if (phase.batch?.actionId === target.id) {
      for (const id of phase.batch.records.keys()) earlier.delete(id);
    }
    if (earlier.size === 0) return [];
    const selectedCount = [...earlier.keys()].filter(id => selection.has(id)).length;
    return [{ target, records: earlier, selectedCount }];
  });
  const actionButtons = <div className={renderToolbar ? 'flex shrink-0 items-center gap-2 @max-xl/batch:gap-1' : 'flex flex-wrap items-center gap-2'}>
    {actions.map(target => {
      const label = typeof target.label === 'function' ? target.label(displayedSelectionCount) : target.label;
      return <Button key={target.id} type="button" size="toolbar" variant={target.tone === 'danger' ? 'destructive' : 'secondary'}
        ref={node => {
          if (!node) return;
          actionButtonRefs.current.set(target.id, node);
          return () => { actionButtonRefs.current.delete(target.id); };
        }}
        disabled={pending || undoing || displayedSelectionCount === 0} onClick={() => press(target)}
        className={renderToolbar ? '@max-xl/batch:max-w-36 @max-xl/batch:whitespace-normal' : undefined}>
        {renderToolbar ? <span className="@max-xl/batch:leading-none">{label}</span> : label}
      </Button>;
    })}
    {onClear && !inSelectionBar && <Button type="button" variant="ghost" size="toolbar" disabled={phase.kind === 'running' || undoing}
      onClick={() => { if (!pending && hasTypedReason) surface.requestExit(clear); else clear(); }}
      className={renderToolbar ? '@max-xl/batch:w-8' : undefined}
      aria-label={renderToolbar ? t('clear') : undefined} title={renderToolbar ? t('clear') : undefined}>
      {renderToolbar ? <>
        <span className="@max-xl/batch:hidden">{t('clear')}</span>
        <X aria-hidden className="hidden size-4 shrink-0 @max-xl/batch:inline-block" />
      </> : t('clear')}
    </Button>}
  </div>;
  const reasonErrorId = `${reasonId}-error`;
  const reasonProps = {
    ref: reasonInput,
    inputSize: 'toolbar' as const,
    maxLength: action?.reasonMaxLength,
    value: reason,
    'aria-invalid': reasonError || undefined,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      if (!action) return;
      const value = event.target.value;
      const empty = !value.trim();
      setDraft({ actionId: action.id, reason: renderToolbar && empty ? '' : value, showReasonError: Boolean(reasonError && empty) });
    },
  };
  const progress = <>
    {phase.kind === 'running' && t('running')}
    {phase.kind === 'waiting' && <>
      <span className="block">{t('resume', { seconds: phase.seconds })}</span>
      <span className="block">{t('remaining', { count: waiting.length })}</span>
    </>}
  </>;
  const inToolbar = Boolean(renderToolbar && hasSelection);
  const resultListProps = renderToolbar ? { tabIndex: 0 } : {};
  const resultScrollClass = renderToolbar ? ' max-h-24 overflow-y-auto wrap-anywhere' : '';
  const hasResults = report || earlierConfirmations.length > 0 || note !== null || undoing;
  const showPanel = renderToolbar ? hasResults || pending && !inToolbar || waiting.length > 0 : hasResults || hasSelection;
  const frameClass = showPanel ? 'space-y-2 border border-border-subtle bg-surface-card p-3' : undefined;
  const controls = hasSelection && !renderToolbar && <div className="flex flex-wrap items-start gap-2" aria-busy={pending}>
    {!inSelectionBar && <span className="flex h-8 items-center text-sm font-medium tabular">{t('selected', { count: displayedSelectionCount })}</span>}
    <div className="flex min-w-0 flex-col gap-1.5">
      {action && action.reason !== 'forbidden' ? <FormField id={reasonId} label={t('reason')} required={action.reason === 'required'} requiredMark="text" requiredText={t('required')}
        action={actionButtons} {...(reasonError ? { describedBy: reasonErrorId } : {})}>
        {control => <Input {...control} {...reasonProps} disabled={pending} />}
      </FormField> : actionButtons}
      <p id={reasonErrorId} aria-live="polite" className={reasonError ? 'text-xs text-text-danger-label break-keep' : 'sr-only'}>
        {reasonError && t('reasonRequired')}
      </p>
    </div>
  </div>;
  const summary = <p ref={managesFocus ? summaryRef : undefined} tabIndex={managesFocus ? -1 : undefined}
    role="status" aria-live="polite" className={pending && !inToolbar || report || note !== null || undoing ? 'text-sm' : 'sr-only'}>
    {!inToolbar && progress}
    {report && <span className="block">{inSelectionBar && report.unknowns.length > 0
      ? t('resultsWithUnknown', { succeeded: report.succeeded, failed: report.failures.length, unknown: report.unknowns.length })
      : t('results', { succeeded: report.succeeded, failed: inSelectionBar ? report.failures.length : report.failures.length + report.unknowns.length })}</span>}
    {undoing && <span className="block">{t('running')}</span>}
    {note !== null && <span className="block">{note}</span>}
  </p>;
  const undoButton = succeededRows.length > 0 && <Button ref={undoRef} type="button" variant="secondary" size="toolbar" disabled={undoing} onClick={() => void undoSucceeded()}>{t('undo')}</Button>;
  const succeededNames = succeededRows.length > 0 && report && (report.failures.length > 0 || report.unknowns.length > 0) &&
    <p {...resultListProps} className={`text-sm text-text-secondary${resultScrollClass}`}>{t('succeededRows', { names: succeededRows.map(row => row.label).join(', ') })}</p>;
  const waitingList = phase.kind === 'waiting' && <ul {...resultListProps} className={`space-y-1 text-sm text-text-secondary${resultScrollClass}`}>
    {waiting.map(row => <li key={row.rowId}>{row.label} · {t('waiting')}</li>)}
  </ul>;
  const failures = report
    ? (inSelectionBar
      ? (report.failures.length > 0 ? report.failures : null)
      : (report.combined.length > 0 ? report.combined : null))
    : null;
  const unknowns = inSelectionBar && report && report.unknowns.length > 0 ? report.unknowns : null;
  const failureList = failures && <ul {...resultListProps} className={`space-y-1 text-sm text-accent-danger${resultScrollClass}`}>
    {failures.map(failure => <li key={failure.rowId}><strong>{failure.label}</strong> · {failure.reason}</li>)}
  </ul>;
  const unknownList = unknowns && <ul {...resultListProps} aria-label={t('unknownResults')} className={`space-y-1 text-sm text-text-secondary${resultScrollClass}`}>
    {unknowns.map(unknown => <li key={unknown.rowId}><strong>{unknown.label}</strong> · {unknown.reason}</li>)}
  </ul>;
  const retryScope = inSelectionBar ? 'failed' : 'all';
  const retryMode: RunMode = inSelectionBar ? 'retry-failed' : 'retry';
  const retryButton = failures && <Button ref={managesFocus ? retryRef : undefined} type="button" variant="secondary" size="toolbar"
    disabled={pending || undoing || !retryAction || !phase.batch || !hasRetryableRows(phase.batch.records, selection, retryScope)}
    onClick={() => {
      if (retryAction && phase.batch) void retryFailed(retryAction, retryMode, phase.batch);
    }}>{t('retry')}</Button>;
  const confirmUnknownButton = unknowns && retryAction && <Button ref={confirmUnknownRef} type="button" variant="secondary" size="toolbar"
    disabled={pending || undoing || !phase.batch || !hasRetryableRows(phase.batch.records, selection, 'unknown')}
    onClick={() => {
      void execute(retryAction, 'confirm-unknown', undefined, phase.batch?.records);
    }}>
    {t('confirmAgain', { action: typeof retryAction.label === 'function' ? retryAction.label(unknowns.length) : retryAction.label })}
  </Button>;
  const earlierList = earlierConfirmations.map(({ target, records, selectedCount }) => <div key={target.id} className="space-y-1">
    <p className="text-sm text-text-secondary">{t('earlierUnknown')}</p>
    <ul {...resultListProps} aria-label={t('earlierUnknown')} className={`space-y-1 text-sm text-text-secondary${resultScrollClass}`}>
      {Array.from(records.values(), attempt =>
        <li key={attempt.rowId}><strong>{attempt.label}</strong> · {attempt.message}</li>)}
    </ul>
    <Button type="button" variant="secondary" size="toolbar" disabled={selectedCount === 0 || undoing}
      onClick={() => void execute(target, 'retry', undefined, records)}>
      {t('confirmAgain', { action: typeof target.label === 'function' ? target.label(selectedCount || records.size) : target.label })}
    </Button>
  </div>);
  if (inSelectionBar) {
    const hasDetails = Boolean(succeededNames || waitingList || failureList || unknownList) || earlierConfirmations.length > 0;
    return <div className="flex min-h-0 flex-col gap-2" data-batch-bar-empty={hasResults || pending ? undefined : ''}>
      {actionsSlot && createPortal(controls, actionsSlot)}
      {summary}
      {hasDetails && <div role="group" aria-label={t('resultDetails')} tabIndex={0} className="min-h-0 space-y-1 overflow-y-auto wrap-anywhere">
        {succeededNames}
        {waitingList}
        {failureList}
        {unknownList}
        {earlierList}
      </div>}
      {(retryButton || confirmUnknownButton || undoButton) && <div className="flex shrink-0 flex-wrap items-center gap-2">
        {retryButton}
        {confirmUnknownButton}
        {undoButton}
      </div>}
      {surface.confirmation}
    </div>;
  }
  return <div className={frameClass}>
    {inToolbar && renderToolbar?.(
      <div className="@container/batch w-full min-w-0">
        <div role="group" aria-labelledby={countId} className="flex min-w-0 items-center gap-2 @max-xl/batch:gap-1">
          <span id={countId} className="shrink-0 text-sm font-medium tabular @max-xl/batch:sr-only">{t('selected', { count: displayedSelectionCount })}</span>
          {pending ?
            <div key="progress" ref={progressRef} tabIndex={-1} role="status" className="min-w-0 text-xs leading-tight @max-xl/batch:flex-1">
              {phase.kind === 'waiting' ? <>
                <div className="@max-xl/batch:sr-only">{progress}</div>
                <div aria-hidden="true" className="hidden @max-xl/batch:block">
                  <span className="block">{t('resumeShort', { seconds: phase.seconds })}</span>
                  <span className="block">{t('remainingShort', { count: waiting.length })}</span>
                </div>
              </> : progress}
            </div>
            : action && action.reason !== 'forbidden' && (
              <div className="flex min-w-16 items-center gap-2 @max-xl/batch:flex-1">
                <FieldLabel htmlFor={reasonId} className="shrink-0 @max-xl/batch:sr-only">
                  <span>{t('reason')}</span>
                  {action.reason === 'required' && <span aria-hidden="true" className="ml-1 text-xs font-normal text-text-secondary @max-xl/batch:hidden">{t('required')}</span>}
                </FieldLabel>
                <div className="w-44 min-w-16 @max-xl/batch:w-full">
                  <Input {...reasonProps} id={reasonId}
                    placeholder={t(action.reason === 'required' ? 'requiredReasonPlaceholder' : 'reason')}
                    compactPlaceholder
                    aria-required={action.reason === 'required' || undefined}
                    aria-describedby={reasonError ? reasonErrorId : undefined} />
                </div>
              </div>
            )}
          {actionButtons}
          {!pending && action && action.reason !== 'forbidden' && (
            <p id={reasonErrorId} aria-live="polite" className="min-w-0 flex-1 truncate text-xs leading-none text-text-danger-label @max-3xl/batch:sr-only">
              {reasonError && t('reasonRequired')}
            </p>
          )}
        </div>
      </div>,
    )}
    {controls}
    {summary}
    {undoButton}
    {succeededNames}
    {waitingList}
    {failureList}
    {retryButton}
    {earlierList}
    {surface.confirmation}
  </div>;
}
