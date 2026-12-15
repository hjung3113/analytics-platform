import { expectTypeOf, it } from 'vitest';

import type { VfDetail, VfFollowup, VfReview, VfRow } from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
import type { vfReviewEndpoint } from '../vf-review-endpoint.js';

type Reply = Awaited<ReturnType<ReturnType<typeof vfReviewEndpoint>['handle']>>;
type Success = Extract<Reply, { outcome: 'ok' }>['data'];
// The menu-query response serializes database timestamps with Date.toJSON().
type JsonDates<T> = T extends Date ? string : T extends object ? { [K in keyof T]: JsonDates<T[K]> } : T;
type Review = JsonDates<NonNullable<Success>>;
type WithSnapshot = Exclude<Review, { verdictRevision: null }>;
type WithoutSnapshot = Extract<Review, { verdictRevision: null }>;
type Row = WithSnapshot['rows'][number];
type Detail = NonNullable<WithSnapshot['selected']>;
type Followup = WithSnapshot['followups']['history'][number];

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
