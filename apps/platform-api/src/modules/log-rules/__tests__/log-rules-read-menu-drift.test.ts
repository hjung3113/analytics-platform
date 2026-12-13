import type { EnumOp } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';

import * as menu from '../../../../../../menus/log-dev/log-rules/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import type { ClosedWire } from '../../menu-dispatch/types.js';
import { logRulesContribution } from '../index.js';

type Data<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type Params<Spec extends { readonly _types?: { params: unknown } }> = NonNullable<Spec['_types']>['params'];
type Wire<D extends { spec: { readonly _wireInput?: unknown } }> = NonNullable<D['spec']['_wireInput']>;
type Read<D extends { handle: (...args: never[]) => Promise<{ data: unknown }> }> =
  Extract<Awaited<ReturnType<D['handle']>>, { outcome: 'ok' }>['data'];

type Contribution = ReturnType<typeof logRulesContribution>;
type ReadById<Id extends Contribution['endpoints'][number]['spec']['id']> =
  Extract<Contribution['endpoints'][number], { spec: { id: Id } }>;

// `logRules.ruleSetDetail` stays on the ratchet legacy list: server returns `currentRevision: string | null`
// (catalog-read.ts:294), while the read-only menu type declares `CurrentRevision | null` (endpoints.ts:48).
type TypedReadId = Exclude<Contribution['endpoints'][number]['spec']['id'], 'logRules.ruleSetDetail'>;
type MenuFilterReadId = 'logRules.ruleSets' | 'logRules.rules';
type DirectInputReadId = Exclude<TypedReadId, MenuFilterReadId>;

const MODEL_ID = '00000000-0000-4000-8000-000000000001';
const SOFTWARE_ID = '00000000-0000-4000-8000-000000000002';

const requiredEmptyInput = {};
const requiredRuleSetDetailInput = { ruleSetKey: 'core' };
const requiredRuleDetailInput = { ruleSetKey: 'core', ruleKey: 'R-001' };
const requiredModelInput = { modelId: MODEL_ID };
const requiredCoverageSummaryInput = { modelIds: [MODEL_ID] };

// Exhaustive per-ID table: every registered typed read must appear here so its response, input and keys are checked.
const typedReads = {
  'logRules.ruleSets': { spec: menu.ruleSetsEndpoint, input: requiredEmptyInput },
  'logRules.rules': { spec: menu.rulesEndpoint, input: requiredEmptyInput },
  'logRules.ruleDetail': { spec: menu.ruleDetailEndpoint, input: requiredRuleDetailInput },
  'logRules.catalogStatus': { spec: menu.catalogStatusEndpoint, input: requiredEmptyInput },
  'logRules.coverage': { spec: menu.coverageEndpoint, input: requiredModelInput },
  'logRules.coverageSummary': { spec: menu.coverageSummaryEndpoint, input: requiredCoverageSummaryInput },
  'logRules.modelOptions': { spec: menu.modelOptionsEndpoint, input: requiredEmptyInput },
  'logRules.softwareOptions': { spec: menu.softwareOptionsEndpoint, input: requiredModelInput },
} as const satisfies Record<TypedReadId, {
  readonly spec: { readonly id: string; readonly paramKeys: Record<string, true>; readonly _types?: { params: unknown; data: unknown } };
  readonly input: Record<string, unknown>;
}>;

type SpecById<Id extends TypedReadId> = (typeof typedReads)[Id]['spec'];
type InputById<Id extends TypedReadId> = (typeof typedReads)[Id]['input'];
type MenuParamKey<Spec extends { readonly paramKeys: Record<string, true> }> =
  string extends keyof Spec['paramKeys'] ? never : keyof Spec['paramKeys'];
type EmptyParamId = { [Id in TypedReadId]: string extends keyof SpecById<Id>['paramKeys'] ? Id : never }[TypedReadId];

it('the menu can consume the closed response shapes for every typed log-rules read', () => {
  type ActualResponses = { [Id in TypedReadId]: Read<ReadById<Id>> };
  type ReadsWithoutOkData = {
    [Id in TypedReadId]: [ActualResponses[Id]] extends [never] ? Id : never;
  }[TypedReadId];
  expectTypeOf<ReadsWithoutOkData>().toBeNever();

  type ClosedResponses = { [Id in TypedReadId]: ClosedWire<Data<SpecById<Id>>, Read<ReadById<Id>>> };
  expectTypeOf<ActualResponses>().toExtend<ClosedResponses>();
});

it('every typed log-rules read sends no data with an empty or error outcome', () => {
  type TypedRead = ReadById<TypedReadId>;
  type NotOk = Exclude<Awaited<ReturnType<TypedRead['handle']>>, { outcome: 'ok' }>;
  expectTypeOf<NotOk['data']>().toEqualTypeOf<null>();
});

it('the registered input contracts admit the menu wire value types', () => {
  // The SDK table type also represents operators for column kinds this menu does not use.
  type MenuFilterItems = { [Id in MenuFilterReadId]: Extract<NonNullable<Params<SpecById<Id>>['filters']>[number], { op: EnumOp }> };
  type ServerFilterItems = { [Id in MenuFilterReadId]: NonNullable<Wire<ReadById<Id>>['filters']>[number] };
  expectTypeOf<MenuFilterItems>().toEqualTypeOf<ServerFilterItems>();

  type MenuFilterNonArray = { [Id in MenuFilterReadId]: Exclude<Params<SpecById<Id>>['filters'], readonly unknown[]> };
  type ServerFilterNonArray = { [Id in MenuFilterReadId]: Exclude<Wire<ReadById<Id>>['filters'], readonly unknown[]> };
  expectTypeOf<MenuFilterNonArray>().toExtend<ServerFilterNonArray>();

  type MenuWithoutFilters = { [Id in MenuFilterReadId]: Omit<Params<SpecById<Id>>, 'filters'> };
  type ServerWithoutFilters = { [Id in MenuFilterReadId]: Omit<Wire<ReadById<Id>>, 'filters'> };
  expectTypeOf<MenuWithoutFilters>().toExtend<ServerWithoutFilters>();

  type DirectMenuInputs = { [Id in DirectInputReadId]: Params<SpecById<Id>> };
  type DirectServerInputs = { [Id in DirectInputReadId]: Wire<ReadById<Id>> };
  expectTypeOf<DirectMenuInputs>().toExtend<DirectServerInputs>();
});

it('the registered allow-lists have exactly the declared menu keys', () => {
  type ServerParamKeys = { [Id in TypedReadId]: ReadById<Id>['spec']['paramKeys'][number] };
  type MenuParamKeys = { [Id in TypedReadId]: MenuParamKey<SpecById<Id>> };
  expectTypeOf<ServerParamKeys>().toEqualTypeOf<MenuParamKeys>();

  // A `Record<string, never>` spec widens its `paramKeys` type, so confirm no extra keys are admitted and check its empty list at runtime below.
  type EmptyParamValues = { [Id in EmptyParamId]: Params<SpecById<Id>>[string] };
  expectTypeOf<EmptyParamValues>().toEqualTypeOf<{ [Id in EmptyParamId]: never }>();
});

const registry = createMenuDispatchRegistry([
  logRulesContribution({
    db: {} as never,
    checkService: {} as never,
    knowledgeLookup: {} as never,
  }),
]);

const heldReads = [
  [menu.ruleSetDetailEndpoint, requiredRuleSetDetailInput],
] as const;

const logRulesReads = [
  ...Object.values(typedReads).map(({ spec, input }) => [spec, input] as const),
  ...heldReads,
] as const;

it('the registry has every log-rules read represented in the menu drift check', () => {
  for (const [id, { spec }] of Object.entries(typedReads)) {
    expect(spec.id).toBe(id);
  }
  const typedRegisteredIds = [...registry.endpointIds].filter((id) => id !== menu.ruleSetDetailEndpoint.id);
  expect(typedRegisteredIds.sort()).toEqual(Object.keys(typedReads).sort());
  expect([...registry.endpointIds].sort()).toEqual(logRulesReads.map(([spec]) => spec.id).sort());
  expect([...registry.endpointIds].sort()).toEqual(menu.endpointSpecs.map(spec => spec.id).sort());
});

it.each(logRulesReads.map(([spec, input]) => ({ id: spec.id, spec, input })))(
  'the registered read $id uses the menu keys and accepts its input', ({ spec, input }) => {
    const declaration = defined(registry.endpoint(spec.id), spec.id);
    expect([...declaration.spec.paramKeys].sort()).toEqual(Object.keys(spec.paramKeys).sort());
    expect(declaration.validate(input)).toEqual({ ok: true });
  },
);

type RequiredKeys<Input> = {
  [Key in keyof Input]-?: Record<never, never> extends Pick<Input, Key> ? never : Key;
}[keyof Input];

type SampleRequiredKeys = { [Id in TypedReadId]: keyof InputById<Id> };
type WireRequiredKeys = { [Id in TypedReadId]: RequiredKeys<Wire<ReadById<Id>>> };
expectTypeOf<SampleRequiredKeys>().toEqualTypeOf<WireRequiredKeys>();

it('accepts every menu sort id and declared wire filter operator on list reads', () => {
  const ruleSets = defined(registry.endpoint(menu.ruleSetsEndpoint.id), menu.ruleSetsEndpoint.id);
  for (const id of menu.RULE_SET_SORT_IDS) {
    expect(ruleSets.validate({ sorting: [{ id, desc: false }] }), id).toEqual({ ok: true });
  }
  for (const [id, spec] of Object.entries(menu.ruleSetFilterSpecs)) {
    const ops = spec.kind === 'enum' ? (spec.ops ?? []) : [];
    const options = spec.kind === 'enum' ? (spec.options ?? []) : [];
    const values = options.length > 0 ? options.map((option) => option.value) : ['core'];
    for (const op of ops) {
      if (op === 'isEmpty' || op === 'isNotEmpty') {
        expect(ruleSets.validate({ filters: [{ id, op }] }), `${id}:${op}`).toEqual({ ok: true });
        continue;
      }
      for (const value of values) {
        expect(ruleSets.validate({ filters: [{ id, op, value: [value] }] }), `${id}:${op}:${value}`).toEqual({ ok: true });
      }
    }
  }

  const rules = defined(registry.endpoint(menu.rulesEndpoint.id), menu.rulesEndpoint.id);
  for (const id of menu.RULE_SORT_IDS) {
    expect(rules.validate({ sorting: [{ id, desc: false }] }), id).toEqual({ ok: true });
  }
  for (const [id, spec] of Object.entries(menu.ruleWireFilterSpecs)) {
    const ops = spec.kind === 'enum' ? (spec.ops ?? []) : [];
    const options = spec.kind === 'enum' ? (spec.options ?? []) : [];
    const values = options.length > 0 ? options.map((option) => option.value) : ['core'];
    for (const op of ops) {
      if (op === 'isEmpty' || op === 'isNotEmpty') {
        expect(rules.validate({ filters: [{ id, op }] }), `${id}:${op}`).toEqual({ ok: true });
        continue;
      }
      for (const value of values) {
        expect(rules.validate({ filters: [{ id, op, value: [value] }] }), `${id}:${op}:${value}`).toEqual({ ok: true });
      }
    }
  }

  const coverage = defined(registry.endpoint(menu.coverageEndpoint.id), menu.coverageEndpoint.id);
  expect(coverage.validate({ modelId: MODEL_ID, softwareId: SOFTWARE_ID, page: 0, pageSize: 20 })).toEqual({ ok: true });
});

it.each([
  { id: menu.ruleSetDetailEndpoint.id, input: {}, message: 'ruleSetKey must be an identifier string of 1 to 200 characters' },
  { id: menu.ruleDetailEndpoint.id, input: {}, message: 'ruleSetKey must be an identifier string of 1 to 200 characters' },
  { id: menu.ruleDetailEndpoint.id, input: { ruleKey: 'R-001' }, message: 'ruleSetKey must be an identifier string of 1 to 200 characters' },
  { id: menu.ruleDetailEndpoint.id, input: { ruleSetKey: 'core' }, message: 'ruleKey must be an identifier string of 1 to 200 characters' },
  { id: menu.coverageEndpoint.id, input: {}, message: 'modelId is required' },
  { id: menu.coverageEndpoint.id, input: { modelId: 'not-a-uuid' }, message: 'modelId must be a UUID' },
  { id: menu.coverageSummaryEndpoint.id, input: {}, message: 'modelIds must be a list of 1 to 50 model ids' },
  { id: menu.coverageSummaryEndpoint.id, input: { modelIds: [] }, message: 'modelIds must be a list of 1 to 50 model ids' },
  { id: menu.softwareOptionsEndpoint.id, input: {}, message: 'modelId is required' },
  { id: menu.softwareOptionsEndpoint.id, input: { modelId: 'not-a-uuid' }, message: 'modelId must be a UUID' },
])('the registered read $id refuses missing or invalid required params', ({ id, input, message }) => {
  expect(defined(registry.endpoint(id), id).validate(input)).toEqual({ ok: false, message });
});
