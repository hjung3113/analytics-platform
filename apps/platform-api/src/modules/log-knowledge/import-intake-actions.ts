// The two menu actions the import wizard needs because a menu has no multipart upload and no raw POST (#1195 b3,
// plan decision 11): `logKnowledge.importPaste` stages pasted text (model sheets only) and `logKnowledge.importApply`
// runs the resumable apply. Both are judged with `knowledge.catalog.import`, before replay and again on the
// transaction (the action engine does both).
//
// How `runApply` runs inside a handler (the transaction question): the engine's transaction holds the idempotency
// record and the (actor, key) advisory xact lock, nothing of the job (`concurrency: 'none'`, no `currentVersion`).
// `runApply` runs on a separate small bounded runner pool (`createApplyRunnerPool`, sized to the two apply slots),
// never on the command pool the engine's transaction was taken from: command connections can all be held by this
// action and its same-key followers parked on the (actor, key) lock, and a runner waiting on that pool would then
// wait on connections only the lock holder frees (or, with a command pool of one, on its own). One pinned runner
// connection holds the session advisory lock (workspace + job) and runs the seal, every row transaction, failure
// recording, finish and the contention progress read, so a run needs exactly one connection of its own pool,
// acquired within a bounded time (a third of the apply budget); no connection in time answers `busy`. Every write
// and progress-read transaction of `runApply` ends with the shared pre-commit authority judgment on that same pinned connection:
// a refusal rolls back that transaction, stops the run without returning progress, and answers `forbidden` (or 401
// for an inactive token); rows committed earlier stay and a resumed call completes the rest. It never touches the
// idempotency table, so it cannot wait on the record. Admission is by in-process slot (two runs per process, shared
// with the apply route): no free slot answers `busy` at once and nothing waits while the outer transaction is open.
// Rows commit outside the action record; if the record never commits, the same key re-runs the apply, and the seal
// plus per-row idempotency (node b) create nothing twice.

import { createHash } from 'node:crypto';

import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import {
  type FieldError,
  type MenuActionDeclaration,
  markTypedHandler,
  MenuActionForbiddenError,
  MenuActionInvalidError,
} from '../menu-dispatch/types.js';
import { CATALOG_MENU_PERMISSION } from './catalog-actions.js';
import { LOG_KNOWLEDGE_MENU_ID } from './catalog-menu.js';
import { PASTE_MAX_BYTES, parsePastedText, pasteDelimiter, sanitizeImportFileName } from './domain/import-file.js';
import { modelHeaderFailure, recognizeModelHeaders } from './domain/import-headers.js';
import { applySlots, parseSlots } from './import-admission.js';
import { IMPORT_APPLY_BUDGET_MS, runApply } from './import-apply-service.js';
import { UUID_PATTERN, importAuthorizer } from './import-actions.js';
import type { LogKnowledgeDeps } from './deps.js';
import { insertJob, insertRows } from './repositories/import-repo.js';

const INVALIDATES = ['logKnowledge.importDetail'] as const;
export const PASTE_DEFAULT_NAMES = { tab: '붙여넣기.tsv', comma: '붙여넣기.csv' } as const;

const pasteShapeErrors = (input: Record<string, unknown>): FieldError[] => {
  const errors: FieldError[] = [];
  if (typeof input.text !== 'string') errors.push({ path: ['text'], code: 'required' });
  else if (Buffer.byteLength(input.text, 'utf8') > PASTE_MAX_BYTES) errors.push({ path: ['text'], code: 'file_too_large' });
  if (input.sourceName !== undefined && typeof input.sourceName !== 'string') errors.push({ path: ['sourceName'], code: 'invalid' });
  return errors;
};

const applyShapeErrors = (input: Record<string, unknown>): FieldError[] => {
  const errors: FieldError[] = [];
  if (typeof input.jobId !== 'string' || !UUID_PATTERN.test(input.jobId)) errors.push({ path: ['jobId'], code: 'required' });
  const v = input.expectedPlanVersion;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) errors.push({ path: ['expectedPlanVersion'], code: 'invalid' });
  return errors;
};

export function importIntakeActions(deps: LogKnowledgeDeps) {
  const authorize = importAuthorizer(deps.checkService);

  const importPaste = markTypedHandler({
    receiptPaths: { targets: ['jobId'], fixed: ['status'] },
    replayTargets: (_input, receipt) => replayTargetsOf(['knowledge.importJob', replayField(receipt, 'jobId')]),
    spec: {
      id: 'logKnowledge.importPaste' as const,
      menuId: LOG_KNOWLEDGE_MENU_ID,
      inputKeys: ['text', 'sourceName'],
      permission: CATALOG_MENU_PERMISSION,
      requiresScope: false,
      concurrency: 'none',
      invalidates: INVALIDATES,
    },
    authorize,
    validate: pasteShapeErrors,
    async handle(tx, actor, input) {
      const text = input.text as string;
      const release = parseSlots.tryTake();
      // Not recorded for replay (an `invalid` answer), so retrying with the same key works.
      if (!release) throw new MenuActionInvalidError([{ path: ['text'], code: 'busy' }]);
      let parsed: ReturnType<typeof parsePastedText>;
      try {
        parsed = parsePastedText(text, { recognizeHeaders: modelHeaderFailure });
      } finally {
        release();
      }
      if (!parsed.ok) {
        throw new MenuActionInvalidError([
          { path: ['text'], code: parsed.code },
          ...(parsed.detail ?? []).map((header) => ({ path: ['text', 'headers', header], code: parsed.code })),
        ]);
      }
      const recognized = recognizeModelHeaders(parsed.headers);
      const mapping = recognized.kind === 'mapped' ? recognized.mapping : undefined;
      const supplied = typeof input.sourceName === 'string' ? sanitizeImportFileName(input.sourceName) : '';
      const fileName = supplied !== '' ? supplied : pasteDelimiter(text) === '\t' ? PASTE_DEFAULT_NAMES.tab : PASTE_DEFAULT_NAMES.comma;
      const jobId = await insertJob(tx, {
        workspaceId: actor.workspace_id,
        actorId: actor.actor_id,
        entityType: 'model',
        fileName,
        fileSize: Buffer.byteLength(text, 'utf8'),
        fileType: 'csv',
        fileSha256: createHash('sha256').update(text, 'utf8').digest('hex'),
        headers: parsed.headers,
        ...(mapping ? { mapping } : {}),
      });
      await insertRows(
        tx,
        actor.workspace_id,
        jobId,
        parsed.rows.map((row, i) => ({ rowNo: i + 1, raw: row.cells, parseErrors: row.parseErrors })),
      );
      const status = mapping ? 'mapped' as const : 'uploaded' as const;
      return { data: { jobId, rowCount: parsed.rows.length, status }, version: null };
    },
  } satisfies MenuActionDeclaration);

  const importApply = markTypedHandler({
    receiptPaths: { targets: ['jobId'], fixed: ['outcome', 'reason', 'status'] },
    replayTargets: (input, receipt) => replayTargetsOf(
      ['knowledge.importJob', input.jobId],
      ['knowledge.importJob', replayField(receipt, 'jobId')],
    ),
    spec: {
      id: 'logKnowledge.importApply' as const,
      menuId: LOG_KNOWLEDGE_MENU_ID,
      inputKeys: ['jobId', 'expectedPlanVersion'],
      permission: CATALOG_MENU_PERMISSION,
      requiresScope: false,
      concurrency: 'none',
      invalidates: INVALIDATES,
    },
    authorize,
    validate: applyShapeErrors,
    async handle(_tx: Tx, actor, input) {
      if (!deps.runnerPool) throw new Error('action importApply: the log-knowledge deps carry no runner pool');
      if (!deps.tokenIsActive) throw new Error('action importApply: the log-knowledge deps carry no token active check');
      const release = applySlots.tryTake();
      if (!release) return { data: { outcome: 'busy' as const }, version: null };
      try {
        let result: Awaited<ReturnType<typeof runApply>>;
        try {
          result = await runApply(
            {
              db: deps.db,
              pool: deps.runnerPool,
              actor,
              authorize,
              tokenIsActive: deps.tokenIsActive,
              config: { budgetMs: deps.applyBudgetMs ?? IMPORT_APPLY_BUDGET_MS, busyOnNoConnection: true, ...(deps.applyHooks ? { hooks: deps.applyHooks } : {}) },
              ...(deps.log ? { log: deps.log } : {}),
            },
            (input.jobId as string).toLowerCase(),
            input.expectedPlanVersion as number,
          );
        } catch (error) {
          if (error instanceof HttpError && error.code === 'permission.denied') {
            throw new MenuActionForbiddenError();
          }
          throw error;
        }
        await deps.applyHooks?.afterApply?.();
        if (result.kind === 'not_found') return { data: { outcome: 'not_found' as const }, version: null };
        if (result.kind === 'busy') return { data: { outcome: 'busy' as const }, version: null };
        if (result.kind === 'conflict') return { data: { outcome: 'conflict' as const, reason: result.code }, version: null };
        return { data: { outcome: 'progress' as const, ...result.progress }, version: null };
      } finally {
        release();
      }
    },
  } satisfies MenuActionDeclaration);

  return [importPaste, importApply];
}
