import { expectTypeOf, it } from 'vitest';

// The menu re-exports these DTOs from @ap/feature-screens/operator-screens/log-lifecycle.
import type { QueueStatus, RequestDetail, RequestRow, RuleResult } from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
import type { requestEndpoints } from '../request-endpoints.js';

type Declaration = ReturnType<typeof requestEndpoints>[number];
type Reply<Name extends string> =
  Awaited<ReturnType<Extract<Declaration, { spec: { id: `logLifecycle.${Name}` } }>['handle']>>;
type Success<Name extends string> = Extract<Reply<Name>, { outcome: 'ok' }>['data'];

it('queue status and request list produce the screen fields', () => {
  expectTypeOf<Success<'queueStatus'>>().not.toBeNever();
  expectTypeOf<Success<'queueStatus'>>().not.toBeAny();
  expectTypeOf<Success<'queueStatus'>>().toExtend<QueueStatus>();
  expectTypeOf<Success<'requests'>>().not.toBeNever();
  expectTypeOf<Success<'requests'>>().not.toBeAny();
  expectTypeOf<Success<'requests'>>().toExtend<{ rows: RequestRow[]; total: number; immediateTotal: number }>();
});

it('request detail produces visible attempts and permits hidden requests', () => {
  expectTypeOf<NonNullable<Success<'requestDetail'>>>().not.toBeNever();
  expectTypeOf<Success<'requestDetail'>>().not.toBeAny();
  expectTypeOf<Success<'requestDetail'>>().toExtend<RequestDetail | null>();
  expectTypeOf<null>().toExtend<Success<'requestDetail'>>();
  expectTypeOf<NonNullable<Success<'requestDetail'>>['attempts'][number]['attemptNo']>().toEqualTypeOf<number>();
});

it('rule results produce a page of the screen rows', () => {
  expectTypeOf<Success<'ruleResults'>>().not.toBeNever();
  expectTypeOf<Success<'ruleResults'>>().not.toBeAny();
  expectTypeOf<Success<'ruleResults'>>().toExtend<{ rows: RuleResult[]; total: number }>();
  expectTypeOf<Success<'ruleResults'>['total']>().toEqualTypeOf<number>();
});
