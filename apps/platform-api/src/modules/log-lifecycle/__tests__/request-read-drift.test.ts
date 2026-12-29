import type { DiagnosticItem, DiagnosticList, EvidenceStateRow, OpinionScale } from '@ap/feature-shared';
import type { ATTEMPT_OUTCOMES, REQUEST_STATES, RULE_RESULTS, VERDICTS } from '@ap/feature-shared/enums';
import { expect, expectTypeOf, it } from 'vitest';

// The menu re-exports these DTOs from @ap/feature-screens/operator-screens/log-lifecycle.
import type { Opinion, OpinionListRow, QueueStatus, RequestDetail, RequestRow, RuleResult } from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
import { hasTypedHandler, type WireDrift } from '../../menu-dispatch/types.js';
import { requestEndpoints } from '../request-endpoints.js';

type Declaration = ReturnType<typeof requestEndpoints>[number];
type Reply<Name extends string> =
  Awaited<ReturnType<Extract<Declaration, { spec: { id: `logLifecycle.${Name}` } }>['handle']>>;
type Success<Name extends string> = Extract<Reply<Name>, { outcome: 'ok' }>['data'];
type RequestReadName<Id> = Id extends `logLifecycle.${infer Name}` ? Name : never;
type ReadName = RequestReadName<Declaration['spec']['id']>;
type RequestWireRow = Omit<Required<RequestRow>, 'state' | 'latestVerdict'> & {
  state: (typeof REQUEST_STATES)[number];
  latestVerdict: (typeof VERDICTS)[number] | null;
};

it.each([
  'logLifecycle.queueStatus',
  'logLifecycle.requests',
  'logLifecycle.requestDetail',
  'logLifecycle.ruleResults',
  'logLifecycle.opinionScale',
  'logLifecycle.opinions',
  'logLifecycle.diagnostics',
  'logLifecycle.diagnosticItem',
  'logLifecycle.evidenceStates',
  'logLifecycle.excerpt',
] as const)('marks the registered %s handler with its inferred reply', id => {
  // Building declarations does not call their dependencies.
  const endpoints = requestEndpoints({} as Parameters<typeof requestEndpoints>[0]);
  expect(endpoints.filter(endpoint => endpoint.spec.id === id).map(hasTypedHandler)).toEqual([true]);
});

it('keeps validation errors and protected read refusals distinct from successful null data', () => {
  type ValidationError = { outcome: 'error'; data: null; message: string };
  type Forbidden = { outcome: 'forbidden'; data: null; message: string };
  type Protected = 'diagnostics' | 'diagnosticItem' | 'evidenceStates' | 'excerpt';
  type Actual = { [Name in ReadName]: Exclude<Reply<Name>, { outcome: 'ok' }> };
  type Expected = { [Name in ReadName]: ValidationError | (Name extends Protected ? Forbidden : never) };
  expectTypeOf<Actual>().toEqualTypeOf<Expected>();
});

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

it('queue status produces the screen fields including the required profile settings', () => {
  expectTypeOf<WireDrift<Required<QueueStatus>, Success<'queueStatus'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'queueStatus'>, Required<QueueStatus>>>().toBeNever();
});

it('request list produces the complete page and the immediate count', () => {
  type Page = { rows: RequestWireRow[]; total: number; immediateTotal: number };
  expectTypeOf<WireDrift<Page, Success<'requests'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'requests'>, Page>>().toBeNever();
});

it('request detail produces the stored request fields, enriched attempts or a hidden request', () => {
  // The detail also serializes the Round summary and digests which the screen DTO does not use.
  type Attempt = Omit<Required<RequestDetail['attempts'][number]>, 'outcome' | 'verdict'> & {
    outcome: (typeof ATTEMPT_OUTCOMES)[number];
    verdict: RequestWireRow['latestVerdict'];
    executorVersion: string | null;
    executorDigest: string | null;
    resultDigest: string | null;
  };
  type Detail = RequestWireRow & Pick<RequestDetail, 'cancelReason'> & {
    requestDigest: string;
    round: { id: string; seq: number; status: string; sampleManifestDigest: string; sourceOwner: string };
    attempts: Attempt[];
  };
  expectTypeOf<WireDrift<Detail | null, Success<'requestDetail'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'requestDetail'>, Detail | null>>().toBeNever();
});

it('rule results produce the complete page with body-free evidence and a nullable opinion', () => {
  type Row = Omit<Required<RuleResult>, 'result'> & { result: (typeof RULE_RESULTS)[number] };
  type Page = { rows: Row[]; total: number };
  expectTypeOf<WireDrift<Page, Success<'ruleResults'>>>().toBeNever();
  expectTypeOf<WireDrift<Success<'ruleResults'>, Page>>().toBeNever();
});
