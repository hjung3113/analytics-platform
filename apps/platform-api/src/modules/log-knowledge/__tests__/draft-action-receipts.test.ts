import { expect, expectTypeOf, it } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import { buildLogKnowledgeContribution } from '../catalog-endpoints.js';

const contribution = buildLogKnowledgeContribution({ db: {} as never, checkService: {} as never });
const registry = createMenuDispatchRegistry([contribution]);

type Action = typeof contribution.actions[number];
type Receipt<Id extends string> = Awaited<ReturnType<Extract<Action, { spec: { id: Id } }>['handle']>>;
type DraftStatus = 'draft' | 'submitted' | 'changes_requested' | 'approved' | 'rejected' | 'withdrawn';
type DraftReceipt = {
  data: { id: string; status: DraftStatus; latestDraftRev: number; payloadDigest: string };
  version: string;
};
type DecisionReceipt = {
  data: { draftId: string; reviewId: string; status: DraftStatus };
  version: string;
};
type ApprovalReceipt = {
  data: { draftId: string; reviewId: string; itemId: string; itemNo: number; revisionNo: number };
  version: string;
};

it('preserves the exact authored Draft receipt types', () => {
  expectTypeOf<Receipt<'logKnowledge.draftCreate'>>().toEqualTypeOf<DraftReceipt>();
  expectTypeOf<Receipt<'logKnowledge.draftUpdate'>>().toEqualTypeOf<DraftReceipt>();
  expectTypeOf<Receipt<'logKnowledge.draftSubmit'>>().toEqualTypeOf<DraftReceipt>();
  expectTypeOf<Receipt<'logKnowledge.draftWithdraw'>>().toEqualTypeOf<DraftReceipt>();
});

it('preserves the exact Review receipt types, including the published Item on approval', () => {
  expectTypeOf<Receipt<'logKnowledge.draftApprove'>>().toEqualTypeOf<ApprovalReceipt>();
  expectTypeOf<Receipt<'logKnowledge.draftReject'>>().toEqualTypeOf<DecisionReceipt>();
  expectTypeOf<Receipt<'logKnowledge.draftRequestChanges'>>().toEqualTypeOf<DecisionReceipt>();
});

it.each([
  'logKnowledge.draftCreate',
  'logKnowledge.draftUpdate',
  'logKnowledge.draftSubmit',
  'logKnowledge.draftWithdraw',
  'logKnowledge.draftApprove',
  'logKnowledge.draftReject',
  'logKnowledge.draftRequestChanges',
])('marks the registered %s handler', (id) => {
  expect(hasTypedHandler(defined(registry.action(id), id))).toBe(true);
});
