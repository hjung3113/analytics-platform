// #3431, #4174: every log-lifecycle write transaction ends with one authority judgment. Worker writes run through `workerWrite`
// (token judged as the last statement); menu actions are judged by the dispatcher after the idempotency record (`authorizeAtCommit ?? authorize`),
// and actions whose post-write judgment differs from `authorize` (target visibility or distinct refusal) declare `authorizeAtCommit`.
// These tests pin the wrapper, the distinct-hook list, and that no worker service opens its own transaction around the wrapper.
import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { HttpError } from '../../../lib/errors.js';
import { logDatasetsContribution } from '../../log-datasets/index.js';
import { investigationContribution } from '../../log-explorer/index.js';
import type { MenuActionDeclaration } from '../../menu-dispatch/types.js';
import { logLifecycleContribution } from '../index.js';
import { AttemptNotSucceededError } from '../opinion-service.js';
import { LeaseLostError } from '../queue-service.js';
import { createWorkerWrite, untouched } from '../worker-token.js';

const caller = { workspaceId: 'w', actorId: 'a', tokenId: 't' };

function harness(active: boolean) {
  const events: string[] = [];
  let rolledBack = false;
  const tx = { marker: 'tx' };
  const db = {
    transaction: async (fn: (handle: typeof tx) => Promise<unknown>) => {
      try {
        return await fn(tx);
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  };
  const tokenIsActive = vi.fn(async (tokenId: string, handle: unknown) => {
    events.push(`token:${tokenId}:${handle === tx ? 'tx' : 'other'}`);
    return active;
  });
  const workerWrite = createWorkerWrite({ db: db as never, tokenIsActive });
  return { workerWrite, events, tokenIsActive, rolledBack: () => rolledBack };
}

describe('workerWrite (#3431)', () => {
  it('judges the token on the transaction after the work, as its last statement', async () => {
    const h = harness(true);
    const out = await h.workerWrite(caller, async () => {
      h.events.push('work');
      return 7;
    });
    expect(out).toBe(7);
    expect(h.events).toEqual(['work', 'token:t:tx']);
  });

  it('an inactive token after the work answers 401 auth.token_invalid and rolls the work back', async () => {
    const h = harness(false);
    await expect(h.workerWrite(caller, async () => 'written')).rejects.toMatchObject({ code: 'auth.token_invalid' });
    expect(h.rolledBack()).toBe(true);
  });

  it.each([
    ['HttpError', () => new HttpError('not_found.record', 'gone')],
    ['LeaseLostError', () => new LeaseLostError()],
    ['AttemptNotSucceededError', () => new AttemptNotSucceededError()],
  ])('a domain refusal (%s) is answered 401 when the token is no longer active', async (_name, refusal) => {
    const h = harness(false);
    await expect(h.workerWrite(caller, async () => { throw refusal(); })).rejects.toMatchObject({ code: 'auth.token_invalid' });
  });

  it('a domain refusal with an active token is rethrown as it was', async () => {
    const h = harness(true);
    const refusal = new LeaseLostError();
    await expect(h.workerWrite(caller, async () => { throw refusal; })).rejects.toBe(refusal);
  });

  // Review round 2 (F11): no worker write maps a database error to a refusal. Should one do so without a savepoint, the
  // refusal is never answered unjudged: the failed judgment fails the call closed, and nothing is written.
  it('a domain refusal whose judgment cannot run (aborted transaction) is not answered with the refusal', async () => {
    const h = harness(false);
    const abortedTx = Object.assign(new Error('current transaction is aborted'), { code: '25P02' });
    h.tokenIsActive.mockRejectedValueOnce(abortedTx);
    const refusal = new HttpError('conflict.stale_write', 'duplicate');
    await expect(h.workerWrite(caller, async () => { throw refusal; })).rejects.toBe(abortedTx);
    expect(h.rolledBack()).toBe(true);
  });

  it('any other error is rethrown untouched, without a token lookup (the transaction may be aborted)', async () => {
    const h = harness(false);
    const broken = new Error('deadlock detected');
    await expect(h.workerWrite(caller, async () => { throw broken; })).rejects.toBe(broken);
    expect(h.tokenIsActive).not.toHaveBeenCalled();
  });

  it('untouched(value) skips the judgment: a poll that wrote nothing and waited on nothing', async () => {
    const h = harness(false);
    expect(await h.workerWrite(caller, async () => untouched(null))).toBeNull();
    expect(h.tokenIsActive).not.toHaveBeenCalled();
  });
});

describe('only actions whose post-write judgment differs from authorize declare authorizeAtCommit (#3431, #4174)', () => {
  // Contribution factories only build declarations; none touches its deps until a request runs.
  const stubDeps = { db: {}, checkService: {} } as never;
  const actionsOf = (contribution: { actions?: readonly MenuActionDeclaration[] }) => contribution.actions ?? [];
  const allActions = [
    ...actionsOf(logLifecycleContribution(stubDeps)),
    ...actionsOf(logDatasetsContribution(stubDeps)),
    ...actionsOf(investigationContribution({ db: {}, checkService: {}, handoff: {} } as never)),
  ];
  const expectedHooked = [
    'logExplorer.evidenceHandoff',
    'logLifecycle.itemDecide',
    'logLifecycle.roundDiscussionComment',
    'logLifecycle.roundResultSend',
    'logLifecycle.validationIssueAttachFiles',
    'logLifecycle.validationIssueChangeState',
    'logLifecycle.validationIssueComment',
    'logLifecycle.validationIssueCorrect',
    'logLifecycle.validationIssueDeleteFile',
    'logLifecycle.validationIssueLinkEvidence',
    'logLifecycle.validationIssueLinkOccurrence',
    'logLifecycle.validationIssueRegister',
    'logLifecycle.vfFollowupCancel',
    'logLifecycle.vfFollowupCreate',
    'logLifecycle.vfItemCreateIssue',
    'logLifecycle.vfItemLinkIssue',
  ];

  it('pins the exact set of distinct pre-commit hooks', () => {
    const actualHooked = allActions
      .filter((a) => typeof a.authorizeAtCommit === 'function')
      .map((a) => a.spec.id)
      .sort();
    expect(actualHooked).toEqual(expectedHooked);
  });
});

describe('worker services open no transaction of their own (#3431)', () => {
  const services = ['queue-service.ts', 'opinion-service.ts', 'diagnostic-service.ts', 'vf-followup-worker-service.ts', 'vf-review-snapshot-service.ts'];

  it.each(services)('%s writes only through workerWrite', (file) => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    expect(source).not.toMatch(/\.db\.transaction\(/);
    expect(source).toMatch(/workerWrite\(/);
  });
});

it.each([
  ['roundLogFileDelete', ['roundLogFiles', 'projectEvents', 'roundLogEntryPreview', 'roundWorkspace']],
  ['roundOpen', ['roundWorkspace']],
  ['projectMaterialAttach', ['projectMaterials', 'roundWorkspace']],
  ['projectMaterialDelete', ['projectMaterials', 'roundWorkspace']],
  ['requestCreate', ['requests']],
  ['itemDecide', ['vfReviewItems']],
  ['gateDecide', ['roundWorkspace']],
] as const)('declares every affected read for logLifecycle.%s', (action, endpoints) => {
  const { actions } = logLifecycleContribution({ db: {}, checkService: {} } as never);
  const declaration = actions?.find(({ spec }) => spec.id === `logLifecycle.${action}`);
  expect(declaration?.spec.invalidates).toEqual(expect.arrayContaining(endpoints.map(endpoint => `logLifecycle.${endpoint}`)));
});

it('declares roundWorkspace invalidation for logLifecycle.projectSetStage', () => {
  const { actions } = logLifecycleContribution({ db: {}, checkService: {} } as never);
  const declaration = actions?.find(({ spec }) => spec.id === 'logLifecycle.projectSetStage');
  expect(declaration?.spec.invalidates).toContain('logLifecycle.roundWorkspace');
});
