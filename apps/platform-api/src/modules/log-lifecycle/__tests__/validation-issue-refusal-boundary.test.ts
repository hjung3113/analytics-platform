// #4201 rows 3 & 5 (DB-free): proves declaration-boundary translation from `HttpError('not_found.record')` to
// `MenuActionNotFoundError` for later reads inside `handle` stabilized by locks in real Postgres, preserves other
// `HttpError` codes (`validation.failed` -> `MenuActionInvalidError`, others rethrown), and verifies D1 / hook preservation.
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import { idempotencyKeys } from '../../../db/schema/core.js';
import { createMenuActionEngine } from '../../menu-dispatch/action.js';
import { registryOf, testEndpoint } from '../../menu-dispatch/__tests__/test-declarations.js';
import { HttpError } from '../../../lib/errors.js';
import { runWithAuthStore } from '../../../lib/auth-context.js';
import { MenuActionInvalidError, MenuActionNotFoundError } from '../../menu-dispatch/types.js';
import type { LogLifecycleDeps } from '../deps.js';
import { validationIssueActions } from '../validation-issue-actions.js';

const ACTOR_ID = '00000000-0000-4000-8000-000000000001';
const WORKSPACE_ID = '00000000-0000-4000-8000-000000000002';
const PROJECT_ID = '00000000-0000-4000-8000-000000000010';
const ROUND_ID = '00000000-0000-4000-8000-000000000011';
const ISSUE_ID = '00000000-0000-4000-8000-000000000012';
const OCCURRENCE_ID = '00000000-0000-4000-8000-000000000013';
const ATTACHMENT_ID = '00000000-0000-4000-8000-000000000014';
const MODEL_ID = '00000000-0000-4000-8000-000000000015';

const actor = { actor_id: ACTOR_ID, workspace_id: WORKSPACE_ID, role_level: 'admin' as const };
const runAsSession = <T>(fn: () => Promise<T>) => runWithAuthStore({ ctx: { kind: 'session' } }, fn);
const dialect = new PgDialect();
const ctx = { correlationId: 'corr-1', idempotencyKey: '00000000-0000-4000-8000-000000000099', scopeId: null, scopes: [] };

type ActionName =
  | 'validationIssueRegister'
  | 'validationIssueComment'
  | 'validationIssueCorrect'
  | 'validationIssueLinkOccurrence'
  | 'validationIssueLinkEvidence'
  | 'roundDiscussionComment'
  | 'validationIssueAttachFiles'
  | 'validationIssueDeleteFile'
  | 'validationIssueChangeState';

interface BoundaryCase {
  action: ActionName;
  input: Record<string, unknown>;
  /** SQL substring identifying the target read inside `handle` that should miss after `authorize` succeeds. */
  missAt: string;
  /** Number of matching queries to let succeed before missing (1 = `lockValidationIssueTarget` in `handle`, 2+ = inner `service.handle` read). */
  succeedBeforeMiss: number;
}

const VALID_INPUTS: Record<ActionName, Record<string, unknown>> = {
  validationIssueRegister: { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: 'Synthetic title', body: 'Synthetic body' },
  validationIssueComment: { issueId: ISSUE_ID, body: 'Synthetic comment' },
  validationIssueCorrect: { issueId: ISSUE_ID, field: 'title', body: 'Synthetic correction' },
  validationIssueLinkOccurrence: { issueId: ISSUE_ID, roundId: ROUND_ID },
  validationIssueLinkEvidence: { occurrenceId: OCCURRENCE_ID, refs: [{ fileRef: 'synthetic.log', line: 1, fileSha256: 'a'.repeat(64) }] },
  roundDiscussionComment: { roundId: ROUND_ID, body: 'Synthetic discussion' },
  validationIssueAttachFiles: { issueId: ISSUE_ID, attachmentIds: [ATTACHMENT_ID] },
  validationIssueDeleteFile: { issueId: ISSUE_ID, attachmentId: ATTACHMENT_ID, reason: 'Synthetic delete reason' },
  validationIssueChangeState: { issueId: ISSUE_ID, toState: 'investigating', assigneeActorId: ACTOR_ID },
};

/** Typed case table covering every operation's S5 (`lockValidationIssueTarget`) and S6 (inner `service.handle`) misses. */
const BOUNDARY_MISS_CASES: readonly BoundaryCase[] = [
  // S5 (`lockValidationIssueTarget` inside `handle` after `authorize` passed)
  { action: 'validationIssueRegister', input: VALID_INPUTS.validationIssueRegister, missAt: 'from log_lifecycle.development_project p', succeedBeforeMiss: 0 },
  { action: 'validationIssueComment', input: VALID_INPUTS.validationIssueComment, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 1 },
  { action: 'validationIssueCorrect', input: VALID_INPUTS.validationIssueCorrect, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 1 },
  { action: 'validationIssueLinkOccurrence', input: VALID_INPUTS.validationIssueLinkOccurrence, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 1 },
  { action: 'validationIssueLinkEvidence', input: VALID_INPUTS.validationIssueLinkEvidence, missAt: 'from log_lifecycle.validation_issue_occurrence o', succeedBeforeMiss: 1 },
  { action: 'roundDiscussionComment', input: VALID_INPUTS.roundDiscussionComment, missAt: 'from log_lifecycle.validation_round r where', succeedBeforeMiss: 1 },
  { action: 'validationIssueAttachFiles', input: VALID_INPUTS.validationIssueAttachFiles, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 1 },
  { action: 'validationIssueDeleteFile', input: VALID_INPUTS.validationIssueDeleteFile, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 1 },
  { action: 'validationIssueChangeState', input: VALID_INPUTS.validationIssueChangeState, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 1 },
  // S6 (inner `service.handle` re-reads stabilized in real Postgres by the project lock)
  { action: 'validationIssueRegister', input: VALID_INPUTS.validationIssueRegister, missAt: 'from log_lifecycle.validation_round r', succeedBeforeMiss: 1 },
  { action: 'validationIssueComment', input: VALID_INPUTS.validationIssueComment, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 2 },
  { action: 'validationIssueCorrect', input: VALID_INPUTS.validationIssueCorrect, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 2 },
  { action: 'validationIssueLinkOccurrence', input: VALID_INPUTS.validationIssueLinkOccurrence, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 3 },
  { action: 'validationIssueLinkEvidence', input: VALID_INPUTS.validationIssueLinkEvidence, missAt: 'from log_lifecycle.validation_issue_occurrence o', succeedBeforeMiss: 3 },
  { action: 'roundDiscussionComment', input: VALID_INPUTS.roundDiscussionComment, missAt: 'from log_lifecycle.validation_round r where', succeedBeforeMiss: 2 },
  { action: 'validationIssueAttachFiles', input: VALID_INPUTS.validationIssueAttachFiles, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 2 },
  { action: 'validationIssueDeleteFile', input: VALID_INPUTS.validationIssueDeleteFile, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 3 },
  { action: 'validationIssueChangeState', input: VALID_INPUTS.validationIssueChangeState, missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 3 },
  // Lock wait inside `lockRoundOwner` (round owner ACL lost/missing at S5/S6)
  { action: 'validationIssueComment', input: VALID_INPUTS.validationIssueComment, missAt: 'select r.owner_model_id', succeedBeforeMiss: 0 },
];

function createScriptedTx(options: {
  missAt?: string;
  succeedBeforeMiss?: number;
  insertOccurrenceEmpty?: boolean;
  onExecute?: (sqlText: string) => void;
}) {
  const counts = new Map<string, number>();
  let inserts = 0;

  const execute = vi.fn(async (statement: Parameters<PgDialect['sqlToQuery']>[0]) => {
    const sqlText = typeof statement === 'string' ? statement : dialect.sqlToQuery(statement).sql;
    options.onExecute?.(sqlText);
    if (options.missAt && sqlText.includes(options.missAt)) {
      const seen = counts.get(options.missAt) ?? 0;
      counts.set(options.missAt, seen + 1);
      if (seen >= (options.succeedBeforeMiss ?? 0)) {
        return { rows: [] };
      }
    }
    if (sqlText.includes('from log_lifecycle.validation_issue i')) {
      return { rows: [{ id: ISSUE_ID, project_id: PROJECT_ID, first_round_id: ROUND_ID }] };
    }
    if (sqlText.includes('from log_lifecycle.validation_issue_occurrence o')) {
      return { rows: [{ id: OCCURRENCE_ID, issue_id: ISSUE_ID, project_id: PROJECT_ID, round_id: ROUND_ID }] };
    }
    if (sqlText.includes('select r.project_id from log_lifecycle.validation_round r')) {
      return { rows: [{ project_id: PROJECT_ID }] };
    }
    if (sqlText.includes('from log_lifecycle.development_project p')) {
      return { rows: [{ id: PROJECT_ID }] };
    }
    if (sqlText.includes('select r.sample_set from log_lifecycle.validation_round r')) {
      return { rows: [{ sample_set: { sourceOwner: 'synthetic', files: [{ fileRef: 'synthetic.log', order: 1, sha256: 'a'.repeat(64) }] } }] };
    }
    if (sqlText.includes('select r.owner_model_id')) {
      return { rows: [{ owner_model_id: MODEL_ID, owner_software_id: null, legacy_model_id: MODEL_ID }] };
    }
    if (sqlText.includes('select reporter_actor_id as owner')) {
      return { rows: [{ owner: ACTOR_ID }] };
    }
    if (sqlText.includes('as visible')) {
      return { rows: [{ visible: true }] };
    }
    if (sqlText.includes('from log_lifecycle.validation_issue_occurrence where workspace_id')) {
      return { rows: [] };
    }
    return { rows: [] };
  });

  const rows = [{ ok: true, id: MODEL_ID, modelId: MODEL_ID, type: 'internal_member' }];
  const thenable = Object.assign(Promise.resolve(rows), {
    for: async () => rows,
    limit: async () => rows,
  });
  const selectChain = {
    from: (table: unknown) => Object.assign(Promise.resolve(rows), {
      where: () => table === idempotencyKeys ? { limit: async () => [] } : thenable,
      for: async () => rows,
      limit: async () => rows,
    }),
  };

  const insert = vi.fn(() => ({
    values: () => {
      if (options.insertOccurrenceEmpty) {
        return {
          onConflictDoNothing: () => ({
            returning: async () => [],
          }),
        };
      }
      inserts += 1;
      return {
        onConflictDoNothing: () => ({ returning: async () => [{ id: OCCURRENCE_ID }] }),
        returning: async () => [{ id: OCCURRENCE_ID }],
      };
    },
  }));

  const tx = { execute, select: () => selectChain, insert } as never;
  return { tx, execute, insertCount: () => inserts };
}

function buildActions(hasCapability = () => true) {
  const deps: LogLifecycleDeps = {
    db: {} as never,
    checkService: { checkCapability: async () => ({ allow: hasCapability(), via: 'direct_grant' }) } as never,
    knowledgeLookup: {} as never,
    entityLinks: {} as never,
    ruleCoverage: {} as never,
  };
  return new Map(validationIssueActions(deps).map(a => [a.spec.id, a]));
}

function getAction(actions: Map<string, ReturnType<ReturnType<typeof buildActions>['get']>>, id: string) {
  const decl = actions.get(id);
  if (!decl) throw new Error(`Missing action declaration: ${id}`);
  return decl;
}

describe('validation issue action refusal boundary (DB-free, #4201)', () => {
  it.each(BOUNDARY_MISS_CASES)(
    '$action translates miss at "$missAt" (#$succeedBeforeMiss) to MenuActionNotFoundError with zero inserts',
    async ({ action, input, missAt, succeedBeforeMiss }) => {
      const actions = buildActions();
      const decl = getAction(actions, `logLifecycle.${action}`);
      const scripted = createScriptedTx({ missAt, succeedBeforeMiss });
      await runAsSession(async () => {
        expect(await decl.authorize(actor, scripted.tx, input)).toBe(true);
        await expect(decl.handle(scripted.tx, actor, input, ctx)).rejects.toBeInstanceOf(MenuActionNotFoundError);
      });
      expect(scripted.insertCount()).toBe(0);
    },
  );

  it('defensive (unreachable under project lock): insertOccurrence miss after no-op insert translates to MenuActionNotFoundError', async () => {
    const actions = buildActions();
    const decl = getAction(actions, 'logLifecycle.validationIssueLinkOccurrence');
    const scripted = createScriptedTx({ insertOccurrenceEmpty: true });
    await runAsSession(async () => {
      expect(await decl.authorize(actor, scripted.tx, VALID_INPUTS.validationIssueLinkOccurrence)).toBe(true);
      await expect(decl.handle(scripted.tx, actor, VALID_INPUTS.validationIssueLinkOccurrence, ctx))
        .rejects.toBeInstanceOf(MenuActionNotFoundError);
    });
    expect(scripted.insertCount()).toBe(0);
  });

  it('row 5: passes non-not_found.record HttpError through untouched and maps validation.failed to MenuActionInvalidError', async () => {
    const actions = buildActions();
    const comment = getAction(actions, 'logLifecycle.validationIssueComment');
    const changeState = getAction(actions, 'logLifecycle.validationIssueChangeState');

    for (const decl of [comment, changeState]) {
      const otherHttp = new HttpError('conflict.stale_write', 'other error');
      const authFailTx = { execute: async () => { throw otherHttp; } } as never;
      await runAsSession(async () => {
        await expect(decl.authorize(actor, authFailTx, VALID_INPUTS[decl === comment ? 'validationIssueComment' : 'validationIssueChangeState']))
          .rejects.toBe(otherHttp);
        await expect(decl.handle(authFailTx, actor, VALID_INPUTS[decl === comment ? 'validationIssueComment' : 'validationIssueChangeState'], ctx))
          .rejects.toBe(otherHttp);
      });
    }

    const validationErr = new HttpError('validation.failed', 'bad', { fields: [{ path: ['reason'], code: 'required' }] });
    const handleValidationTx = createScriptedTx({});
    const originalExecute = handleValidationTx.execute;
    handleValidationTx.tx = {
      ...(handleValidationTx.tx as unknown as Record<string, unknown>),
      execute: async (stmt: Parameters<PgDialect['sqlToQuery']>[0]) => {
        const sqlText = dialect.sqlToQuery(stmt).sql;
        if (sqlText.includes('from log_lifecycle.validation_issue_transition')) throw validationErr;
        return originalExecute(stmt);
      },
    } as never;
    await runAsSession(async () => {
      await expect(changeState.handle(handleValidationTx.tx, actor, VALID_INPUTS.validationIssueChangeState, ctx))
        .rejects.toBeInstanceOf(MenuActionInvalidError);
    });
  });

  it('S6: the dispatcher rolls back the service miss before judging lost authority', async () => {
    let capability = true;
    const trace: string[] = [];
    let issueReads = 0;
    const scripted = createScriptedTx({
      missAt: 'from log_lifecycle.validation_issue i',
      succeedBeforeMiss: 2, // S2 and the declaration lock succeed; the service's inner lock misses.
      onExecute: statement => {
        if (statement.includes('from log_lifecycle.validation_issue i') && ++issueReads === 3) {
          trace.push('service miss');
          capability = false;
        } else if (statement.includes('SAVEPOINT')) {
          trace.push(statement);
        }
      },
    });
    const decl = getAction(buildActions(() => {
      trace.push(capability ? 'authority allowed' : 'authority denied');
      return capability;
    }), 'logLifecycle.validationIssueComment');
    const preLock = createScriptedTx({});
    const engine = createMenuActionEngine({
      db: {
        ...(preLock.tx as object),
        transaction: async (run: (tx: unknown) => Promise<unknown>) => {
          try {
            return await run(scripted.tx);
          } catch (error) {
            trace.push('transaction rollback');
            throw error;
          }
        },
      } as never,
      registry: registryOf(decl.spec.invalidates.map(id => testEndpoint({ id, menuId: decl.spec.menuId }).declaration), [decl], { 'lifecycle.issue': async () => 'visible' }),
      currentActor: async (_tx, current) => current,
      tokenIsActive: async () => true,
    });
    const result = await runAsSession(() => engine.run(actor, {
      action: decl.spec.id, context: {}, idempotencyKey: ctx.idempotencyKey, input: VALID_INPUTS.validationIssueComment,
    }, ctx.correlationId));
    expect(result).toEqual({ outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: ctx.correlationId, message: 'No permission lifecycle:issue-contribute' });
    expect(trace).toEqual([
      'authority allowed', 'authority allowed', expect.stringMatching(/^SAVEPOINT /), 'authority allowed',
      'service miss', expect.stringMatching(/^ROLLBACK TO SAVEPOINT /), 'authority denied', 'transaction rollback',
    ]);
    expect(scripted.insertCount()).toBe(0); // Includes domain, audit and receipt inserts.
    expect(scripted.execute.mock.calls.map(([statement]) => dialect.sqlToQuery(statement).sql))
      .not.toEqual(expect.arrayContaining([expect.stringMatching(/^\s*(insert|update|delete)\b/i)]));
  });

  it('preserves optional hooks: no authorizeKeyMismatch added, authorizeAtCommit unwrapped, currentVersion returns null on miss', async () => {
    const actions = buildActions();
    for (const decl of actions.values()) {
      expect(decl.authorizeKeyMismatch).toBeUndefined();
      expect(typeof decl.authorizeAtCommit).toBe('function');
    }
    const changeState = getAction(actions, 'logLifecycle.validationIssueChangeState');
    expect(typeof changeState.currentVersion).toBe('function');
    const missingTx = createScriptedTx({ missAt: 'from log_lifecycle.validation_issue i', succeedBeforeMiss: 0 });
    await expect(changeState.currentVersion?.(missingTx.tx, actor, VALID_INPUTS.validationIssueChangeState, ctx)).resolves.toBeNull();
  });

  it('D1: changeState authorize skips occurrenceOwner while linkEvidence authorize enforces it', async () => {
    const actions = buildActions();
    const executedSql: string[] = [];
    const scripted = createScriptedTx({
      missAt: 'from log_lifecycle.validation_issue_occurrence o',
      succeedBeforeMiss: 0,
      onExecute: sqlText => executedSql.push(sqlText),
    });

    await runAsSession(async () => {
      await expect(
        getAction(actions, 'logLifecycle.validationIssueChangeState').authorize(actor, scripted.tx, {
          ...VALID_INPUTS.validationIssueChangeState,
          toState: 'fix_verified',
          reason: 'verified',
          occurrenceId: OCCURRENCE_ID,
        }),
      ).resolves.toBe(true);
      expect(executedSql.some(s => s.includes('validation_issue_occurrence'))).toBe(false);

      await expect(
        getAction(actions, 'logLifecycle.validationIssueLinkEvidence').authorize(actor, scripted.tx, VALID_INPUTS.validationIssueLinkEvidence),
      ).rejects.toBeInstanceOf(MenuActionNotFoundError);
    });
  });
});
