import type { DiagnosticItem, DiagnosticList, EvidenceStateRow, OpinionScale } from '@ap/feature-shared';
import { expectTypeOf, it } from 'vitest';

// The menu re-exports these DTOs from @ap/feature-screens/operator-screens/log-lifecycle.
import type { Opinion, OpinionListRow, QueueStatus, RequestDetail, RequestRow, RuleResult } from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
import type { WireDrift } from '../../menu-dispatch/types.js';
import type { requestEndpoints } from '../request-endpoints.js';

type Declaration = ReturnType<typeof requestEndpoints>[number];
type Reply<Name extends string> =
  Awaited<ReturnType<Extract<Declaration, { spec: { id: `logLifecycle.${Name}` } }>['handle']>>;
type Success<Name extends string> = Extract<Reply<Name>, { outcome: 'ok' }>['data'];

it('preserves the diagnostic document, list and item wire shapes', () => {
  expectTypeOf<WireDrift<DiagnosticList | null, Success<'diagnostics'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'diagnostics'>, DiagnosticList | null>>().toBeNever();
  expectTypeOf<WireDrift<{ item: DiagnosticItem } | null, Success<'diagnosticItem'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'diagnosticItem'>, { item: DiagnosticItem } | null>>().toBeNever();
  expectTypeOf<NonNullable<Success<'diagnostics'>>>().not.toBeNever();
  expectTypeOf<NonNullable<Success<'diagnosticItem'>>>().not.toBeNever();
  expectTypeOf<null>().toExtend<Success<'diagnostics'>>();
  expectTypeOf<null>().toExtend<Success<'diagnosticItem'>>();
  expectTypeOf<null>().toExtend<NonNullable<Success<'diagnostics'>>['rows'][number]['title']>();
});

it('preserves the separate opinion summary and item history pages and the declared scale', () => {
  type History = { rows: Opinion[]; total: number };
  type Summary = { rows: OpinionListRow[]; total: number };
  expectTypeOf<WireDrift<Summary | History, Success<'opinions'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'opinions'>, Summary | History>>().toBeNever();
  expectTypeOf<Extract<Success<'opinions'>, History>['rows'][number]>().not.toBeNever();
  expectTypeOf<Extract<Success<'opinions'>, Summary>['rows'][number]>().not.toBeNever();
  expectTypeOf<WireDrift<OpinionScale, Success<'opinionScale'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'opinionScale'>, OpinionScale>>().toBeNever();
});

it('preserves hidden evidence, missing excerpts and the nullable excerpt body', () => {
  type Excerpt = { ruleResultId: string; evidenceIndex: number; deleted: boolean; excerpt: string | null };
  expectTypeOf<WireDrift<{ rows: EvidenceStateRow[] } | null, Success<'evidenceStates'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'evidenceStates'>, { rows: EvidenceStateRow[] } | null>>().toBeNever();
  expectTypeOf<WireDrift<Excerpt | null, Success<'excerpt'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'excerpt'>, Excerpt | null>>().toBeNever();
  expectTypeOf<NonNullable<Success<'evidenceStates'>>>().not.toBeNever();
  expectTypeOf<NonNullable<Success<'excerpt'>>>().not.toBeNever();
  expectTypeOf<null>().toExtend<Success<'evidenceStates'>>();
  expectTypeOf<null>().toExtend<Success<'excerpt'>>();
  expectTypeOf<null>().toExtend<NonNullable<Success<'excerpt'>>['excerpt']>();
});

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
