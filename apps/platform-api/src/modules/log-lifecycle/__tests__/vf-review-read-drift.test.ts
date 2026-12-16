import { expect, expectTypeOf, it } from 'vitest';

import type { VfDecision, VfDetail, VfFollowup, VfReview, VfRow } from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
import { hasTypedHandler, type WireDrift } from '../../menu-dispatch/types.js';
import type { LogLifecycleContributionDeps } from '../deps.js';
import { type buildLogLifecycleContribution, logLifecycleContribution } from '../index.js';

type Declaration = ReturnType<typeof buildLogLifecycleContribution>['endpoints'][number];
type Registered = Extract<Declaration, { spec: { id: 'logLifecycle.vfReviewItems' } }>;
type Reply = Awaited<ReturnType<Registered['handle']>>;
type Success = Extract<Reply, { outcome: 'ok' }>['data'];
// The menu-query response serializes database timestamps with Date.toJSON().
type JsonDates<T> = T extends Date ? string : T extends object ? { [K in keyof T]: JsonDates<T[K]> } : T;
type Review = JsonDates<NonNullable<Success>>;
type WithSnapshot = Exclude<Review, { verdictRevision: null }>;
type WithoutSnapshot = Extract<Review, { verdictRevision: null }>;
type Row = WithSnapshot['rows'][number];
type Detail = NonNullable<WithSnapshot['selected']>;
type Followup = WithSnapshot['followups']['history'][number];

type Decision = VfDecision & Required<Pick<VfDecision, 'classification'>>;
type ReviewRow = Omit<VfRow, 'currentDecision' | 'previousDecision'> & {
  currentDecision: Decision | null;
  previousDecision: Decision | null;
};
type ReviewDetail = ReviewRow & Omit<VfDetail, keyof VfRow> &
  Required<Pick<VfDetail, 'holdReasonCode' | 'candidateReasonCode' | 'stableKey' | 'logRefs' | 'recommendation'>> & {
    contentRef: NonNullable<VfDetail['contentRef']>;
    membersRef: NonNullable<VfDetail['membersRef']>;
    decisions: (Decision & { reason: string })[];
  };
type MenuApply = VfReview['apply'];
type Apply = Omit<MenuApply, 'included'> & {
  included: (Omit<MenuApply['included'][number], 'decision'> & { decision: Decision | null })[];
};
type SnapshotReview = Omit<VfReview, 'verdictRevision' | 'decisionSetDigest' | 'rows' | 'selected' | 'apply'> & {
  verdictRevision: string;
  decisionSetDigest: string;
  rows: ReviewRow[];
  selected: ReviewDetail | null;
  apply: Apply;
};

it('registers the typed logLifecycle.vfReviewItems handler', () => {
  const { endpoints } = logLifecycleContribution({} as LogLifecycleContributionDeps);
  const registered = endpoints?.filter(endpoint => endpoint.spec.id === 'logLifecycle.vfReviewItems');
  expect(registered?.map(hasTypedHandler)).toEqual([true]);
});

it('produces the screen DTOs from the registered VF review handler', () => {
  expectTypeOf<Review>().not.toBeNever();
  expectTypeOf<Success>().not.toBeAny();
  expectTypeOf<Review>().toExtend<VfReview>();
  expectTypeOf<Row>().not.toBeNever();
  expectTypeOf<Row>().toExtend<VfRow>();
  expectTypeOf<Detail>().not.toBeNever();
  expectTypeOf<Detail>().toExtend<VfDetail>();
  expectTypeOf<Followup>().not.toBeNever();
  expectTypeOf<Followup>().toExtend<VfFollowup>();
  expectTypeOf<'missing'>().toExtend<Row['reviewState']>();
  expectTypeOf<'reason_reentry_required'>().toExtend<Followup['state']>();
});

it('preserves the absent target, snapshot, detail, follow-up and cursor arms', () => {
  expectTypeOf<Extract<Reply, { outcome: 'ok'; data: null }>['data']>().toEqualTypeOf<null>();
  expectTypeOf<WithoutSnapshot['verdictRevision']>().toEqualTypeOf<null>();
  expectTypeOf<WithoutSnapshot['selected']>().toEqualTypeOf<null>();
  expectTypeOf<WithoutSnapshot['nextCursor']>().toEqualTypeOf<null>();
  expectTypeOf<WithoutSnapshot['followups']['open']>().toEqualTypeOf<null>();
  expectTypeOf<WithoutSnapshot['followups']['lastSuccessfulApply']>().toEqualTypeOf<null>();
  expectTypeOf<null>().toExtend<WithSnapshot['selected']>();
  expectTypeOf<null>().toExtend<WithSnapshot['nextCursor']>();
  expectTypeOf<null>().toExtend<WithSnapshot['followups']['open']>();
  expectTypeOf<null>().toExtend<WithSnapshot['followups']['lastSuccessfulApply']>();
  expectTypeOf<null>().toExtend<Row['currentDecision']>();
  expectTypeOf<null>().toExtend<Row['previousDecision']>();
});

it('checks the snapshot branch against the menu facade down to nested wire members', () => {
  expectTypeOf<WireDrift<SnapshotReview, WithSnapshot>>().toBeNever();
  expectTypeOf<WireDrift<WithSnapshot, SnapshotReview>>().toBeNever();
});

it('keeps the visible no-snapshot branch empty and separate from a missing target', () => {
  type EmptyReview = Omit<VfReview, 'verdictRevision' | 'decisionSetDigest' | 'rows' | 'selected' | 'nextCursor' | 'followups' | 'apply'> & {
    verdictRevision: null;
    decisionSetDigest: null;
    rows: never[];
    selected: null;
    nextCursor: null;
    followups: { open: null; lastSuccessfulApply: null; history: never[]; hasMoreHistory: boolean; updateNeeded: boolean };
    apply: { included: never[]; excluded: never[]; missingCount: number };
  };
  expectTypeOf<WithoutSnapshot>().toEqualTypeOf<{ [K in keyof EmptyReview]: EmptyReview[K] }>();
});

it('checks nullable follow-up fields and the serialized decision and follow-up timestamps', () => {
  type RawFollowup = Exclude<NonNullable<Success>, { verdictRevision: null }>['followups']['history'][number];
  expectTypeOf<RawFollowup['createdAt']>().toEqualTypeOf<Date>();
  expectTypeOf<RawFollowup['cancelledAt']>().toEqualTypeOf<Date | null>();
  expectTypeOf<Followup['createdAt']>().toEqualTypeOf<VfFollowup['createdAt']>();
  expectTypeOf<Followup['cancelledAt']>().toEqualTypeOf<VfFollowup['cancelledAt']>();
  expectTypeOf<Followup['frozenDecisions']>().toEqualTypeOf<VfFollowup['frozenDecisions']>();
  expectTypeOf<NonNullable<Row['currentDecision']>['recordedAt']>().toEqualTypeOf<VfDecision['recordedAt']>();
});

it('retains the exact parameter and cursor error replies', () => {
  type Failure =
    | { readonly outcome: 'error'; readonly data: null; readonly message: 'invalid VF review params' }
    | { readonly outcome: 'error'; readonly data: null; readonly message: 'cursor_invalid' };
  expectTypeOf<Exclude<Reply, { outcome: 'ok' }>>().toEqualTypeOf<Failure>();
});
