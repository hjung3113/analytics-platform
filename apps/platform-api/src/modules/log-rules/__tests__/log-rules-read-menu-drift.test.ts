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

it('the menu can consume the closed response shapes for every typed log-rules read', () => {
  type RuleSets = Read<ReadById<'logRules.ruleSets'>>;
  type Rules = Read<ReadById<'logRules.rules'>>;
  type RuleDetail = Read<ReadById<'logRules.ruleDetail'>>;
  type CatalogStatus = Read<ReadById<'logRules.catalogStatus'>>;
  type Coverage = Read<ReadById<'logRules.coverage'>>;
  type CoverageSummary = Read<ReadById<'logRules.coverageSummary'>>;
  type ModelOptions = Read<ReadById<'logRules.modelOptions'>>;
  type SoftwareOptions = Read<ReadById<'logRules.softwareOptions'>>;

  expectTypeOf<RuleSets>().toExtend<ClosedWire<Data<typeof menu.ruleSetsEndpoint>, RuleSets>>();
  expectTypeOf<Rules>().toExtend<ClosedWire<Data<typeof menu.rulesEndpoint>, Rules>>();
  expectTypeOf<RuleDetail>().toExtend<ClosedWire<Data<typeof menu.ruleDetailEndpoint>, RuleDetail>>();
  expectTypeOf<CatalogStatus>().toExtend<ClosedWire<Data<typeof menu.catalogStatusEndpoint>, CatalogStatus>>();
  expectTypeOf<Coverage>().toExtend<ClosedWire<Data<typeof menu.coverageEndpoint>, Coverage>>();
  expectTypeOf<CoverageSummary>().toExtend<ClosedWire<Data<typeof menu.coverageSummaryEndpoint>, CoverageSummary>>();
  expectTypeOf<ModelOptions>().toExtend<ClosedWire<Data<typeof menu.modelOptionsEndpoint>, ModelOptions>>();
  expectTypeOf<SoftwareOptions>().toExtend<ClosedWire<Data<typeof menu.softwareOptionsEndpoint>, SoftwareOptions>>();
});

it('every typed log-rules read sends no data with an empty or error outcome', () => {
  type TypedRead = ReadById<TypedReadId>;
  type NotOk = Exclude<Awaited<ReturnType<TypedRead['handle']>>, { outcome: 'ok' }>;
  expectTypeOf<NotOk['data']>().toEqualTypeOf<null>();
});

it('the registered input contracts admit the menu wire value types', () => {
  type RuleSetsParams = Params<typeof menu.ruleSetsEndpoint>;
  type RuleSetsWire = Wire<ReadById<'logRules.ruleSets'>>;
  type RuleSetsFilter = NonNullable<RuleSetsWire['filters']>[number];
  // The SDK table type also represents operators for column kinds this menu does not use.
  type MenuRuleSetsFilter = Extract<NonNullable<RuleSetsParams['filters']>[number], { op: EnumOp }>;
  expectTypeOf<MenuRuleSetsFilter>().toEqualTypeOf<RuleSetsFilter>();
  expectTypeOf<Exclude<RuleSetsParams['filters'], readonly unknown[]>>().toExtend<Exclude<RuleSetsWire['filters'], readonly unknown[]>>();
  expectTypeOf<Omit<RuleSetsParams, 'filters'>>().toExtend<Omit<RuleSetsWire, 'filters'>>();

  type RulesParams = Params<typeof menu.rulesEndpoint>;
  type RulesWire = Wire<ReadById<'logRules.rules'>>;
  type RulesFilter = NonNullable<RulesWire['filters']>[number];
  type MenuRulesFilter = Extract<NonNullable<RulesParams['filters']>[number], { op: EnumOp }>;
  expectTypeOf<MenuRulesFilter>().toEqualTypeOf<RulesFilter>();
  expectTypeOf<Exclude<RulesParams['filters'], readonly unknown[]>>().toExtend<Exclude<RulesWire['filters'], readonly unknown[]>>();
  expectTypeOf<Omit<RulesParams, 'filters'>>().toExtend<Omit<RulesWire, 'filters'>>();

  expectTypeOf<Params<typeof menu.ruleDetailEndpoint>>().toExtend<Wire<ReadById<'logRules.ruleDetail'>>>();
  expectTypeOf<Params<typeof menu.catalogStatusEndpoint>>().toExtend<Wire<ReadById<'logRules.catalogStatus'>>>();
  expectTypeOf<Params<typeof menu.coverageEndpoint>>().toExtend<Wire<ReadById<'logRules.coverage'>>>();
  expectTypeOf<Params<typeof menu.coverageSummaryEndpoint>>().toExtend<Wire<ReadById<'logRules.coverageSummary'>>>();
  expectTypeOf<Params<typeof menu.modelOptionsEndpoint>>().toExtend<Wire<ReadById<'logRules.modelOptions'>>>();
  expectTypeOf<Params<typeof menu.softwareOptionsEndpoint>>().toExtend<Wire<ReadById<'logRules.softwareOptions'>>>();
});

it('the registered allow-lists have exactly the declared menu keys', () => {
  type ParamsById<Id extends Contribution['endpoints'][number]['spec']['id']> = ReadById<Id>['spec']['paramKeys'][number];

  expectTypeOf<ParamsById<'logRules.ruleSets'>>().toEqualTypeOf<keyof typeof menu.ruleSetsEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'logRules.rules'>>().toEqualTypeOf<keyof typeof menu.rulesEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'logRules.ruleDetail'>>().toEqualTypeOf<keyof typeof menu.ruleDetailEndpoint.paramKeys>();
  // A `Record<string, never>` spec widens its `paramKeys` type, so the menu's empty list is compared at runtime below.
  expectTypeOf<ParamsById<'logRules.catalogStatus'>>().toEqualTypeOf<never>();
  expectTypeOf<{ other: string }>().not.toExtend<Params<typeof menu.catalogStatusEndpoint>>();
  expectTypeOf<ParamsById<'logRules.coverage'>>().toEqualTypeOf<keyof typeof menu.coverageEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'logRules.coverageSummary'>>().toEqualTypeOf<keyof typeof menu.coverageSummaryEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'logRules.modelOptions'>>().toEqualTypeOf<keyof typeof menu.modelOptionsEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'logRules.softwareOptions'>>().toEqualTypeOf<keyof typeof menu.softwareOptionsEndpoint.paramKeys>();
});

const registry = createMenuDispatchRegistry([
  logRulesContribution({
    db: {} as never,
    checkService: {} as never,
    knowledgeLookup: {} as never,
  }),
]);

const MODEL_ID = '00000000-0000-4000-8000-000000000001';
const SOFTWARE_ID = '00000000-0000-4000-8000-000000000002';

const requiredEmptyInput = {};
const requiredRuleSetDetailInput = { ruleSetKey: 'core' };
const requiredRuleDetailInput = { ruleSetKey: 'core', ruleKey: 'R-001' };
const requiredModelInput = { modelId: MODEL_ID };
const requiredCoverageSummaryInput = { modelIds: [MODEL_ID] };

const logRulesReads = [
  [menu.ruleSetsEndpoint, requiredEmptyInput],
  [menu.ruleSetDetailEndpoint, requiredRuleSetDetailInput],
  [menu.rulesEndpoint, requiredEmptyInput],
  [menu.ruleDetailEndpoint, requiredRuleDetailInput],
  [menu.catalogStatusEndpoint, requiredEmptyInput],
  [menu.coverageEndpoint, requiredModelInput],
  [menu.coverageSummaryEndpoint, requiredCoverageSummaryInput],
  [menu.modelOptionsEndpoint, requiredEmptyInput],
  [menu.softwareOptionsEndpoint, requiredModelInput],
] as const;

it('the registry has every log-rules read represented in the menu drift check', () => {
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

expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'logRules.ruleSets'>>>>();
expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'logRules.rules'>>>>();
expectTypeOf<keyof typeof requiredRuleDetailInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'logRules.ruleDetail'>>>>();
expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'logRules.catalogStatus'>>>>();
expectTypeOf<keyof typeof requiredModelInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'logRules.coverage'>>>>();
expectTypeOf<keyof typeof requiredCoverageSummaryInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'logRules.coverageSummary'>>>>();
expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'logRules.modelOptions'>>>>();
expectTypeOf<keyof typeof requiredModelInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'logRules.softwareOptions'>>>>();

it('accepts every menu sort id and declared wire filter operator on list reads', () => {
  const ruleSets = defined(registry.endpoint(menu.ruleSetsEndpoint.id), menu.ruleSetsEndpoint.id);
  for (const id of menu.RULE_SET_SORT_IDS) {
    expect(ruleSets.validate({ sorting: [{ id, desc: false }] }), id).toEqual({ ok: true });
  }
  for (const [id, spec] of Object.entries(menu.ruleSetFilterSpecs)) {
    const ops = spec.kind === 'enum' ? (spec.ops ?? []) : [];
    for (const op of ops) {
      const filter = op === 'isEmpty' || op === 'isNotEmpty' ? { id, op } : { id, op, value: ['core'] };
      expect(ruleSets.validate({ filters: [filter] }), `${id}:${op}`).toEqual({ ok: true });
    }
  }

  const rules = defined(registry.endpoint(menu.rulesEndpoint.id), menu.rulesEndpoint.id);
  for (const id of menu.RULE_SORT_IDS) {
    expect(rules.validate({ sorting: [{ id, desc: false }] }), id).toEqual({ ok: true });
  }
  for (const [id, spec] of Object.entries(menu.ruleWireFilterSpecs)) {
    const ops = spec.kind === 'enum' ? (spec.ops ?? []) : [];
    for (const op of ops) {
      const sample = id === 'support' ? menu.SUPPORTS[0] : 'core';
      const filter = op === 'isEmpty' || op === 'isNotEmpty' ? { id, op } : { id, op, value: [sample] };
      expect(rules.validate({ filters: [filter] }), `${id}:${op}`).toEqual({ ok: true });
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
