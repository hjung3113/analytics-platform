import { expect, expectTypeOf, it } from 'vitest';

import * as topview from '../../../../../../menus/tools/topview/src/endpoints.js';
import * as studio from '../../../../../../menus/tools/topview-studio/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import type { ClosedWire } from '../../menu-dispatch/types.js';
import { eqvContribution } from '../index.js';

type Data<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type Params<Spec extends { readonly _types?: { params: unknown } }> = NonNullable<Spec['_types']>['params'];
type Wire<D extends { spec: { readonly _wireInput?: unknown } }> = NonNullable<D['spec']['_wireInput']>;
type Read<D extends { handle: (...args: never[]) => Promise<{ data: unknown }> }> =
  Extract<Awaited<ReturnType<D['handle']>>, { outcome: 'ok' }>['data'];

type Contribution = ReturnType<typeof eqvContribution>;
type ReadById<Id extends Contribution['endpoints'][number]['spec']['id']> =
  Extract<Contribution['endpoints'][number], { spec: { id: Id } }>;

type TypedReadId = Contribution['endpoints'][number]['spec']['id'];

const SHA256 = `sha256:${'a'.repeat(64)}`;
const HEX64 = 'b'.repeat(64);
const EQ_ID = 'EQ01';
const HUB_ID = '00000000-0000-4000-8000-000000000001';
const LAYOUT_ID = 'my-layout';

const requiredEmptyInput = {};
const requiredLayoutInput = { layoutId: LAYOUT_ID };
const requiredRevisionInput = { layoutId: LAYOUT_ID, revision: SHA256 };
const requiredTemplateInput = { templateId: 'my-template' };
const requiredScopeInput = { level: 'global' as const };
const requiredEquipmentInput = { equipmentId: EQ_ID };
const requiredMappingVersionInput = { equipmentId: EQ_ID, hash: SHA256 };
const requiredBaselineInput = { equipmentId: EQ_ID, mappingHash: SHA256 };
const requiredObservedInput = { equipmentId: EQ_ID, windowHash: HEX64 };

// Exhaustive per-ID table: every registered read must appear here so its response, input and keys are checked.
const typedReads = {
  'eqv.layouts': { spec: studio.layoutsEndpoint, input: requiredEmptyInput },
  'eqv.layoutDraft': { spec: studio.layoutDraftEndpoint, input: requiredLayoutInput },
  'eqv.layoutRevisions': { spec: studio.layoutRevisionsEndpoint, input: requiredLayoutInput },
  'eqv.layoutRevision': { spec: studio.layoutRevisionEndpoint, input: requiredRevisionInput },
  'eqv.templates': { spec: studio.templatesEndpoint, input: requiredEmptyInput },
  'eqv.template': { spec: studio.templateEndpoint, input: requiredTemplateInput },
  'eqv.equipment-options': { spec: topview.equipmentOptions, input: requiredEmptyInput },
  'eqv.aliasRules': { spec: studio.aliasRulesEndpoint, input: requiredScopeInput },
  'eqv.typeDictionary': { spec: studio.typeDictionaryEndpoint, input: requiredScopeInput },
  'eqv.equipmentScopes': { spec: studio.equipmentScopesEndpoint, input: requiredEquipmentInput },
  'eqv.mappingVersions': { spec: studio.mappingVersionsEndpoint, input: requiredEquipmentInput },
  'eqv.mappingVersion': { spec: studio.mappingVersionEndpoint, input: requiredMappingVersionInput },
  'eqv.bindings': { spec: studio.bindingsEndpoint, input: requiredEquipmentInput },
  'eqv.baselineInventory': { spec: studio.baselineInventoryEndpoint, input: requiredBaselineInput },
  'eqv.fleet': { spec: studio.fleetEndpoint, input: requiredEmptyInput },
  'eqv.sampleWindows': { spec: studio.sampleWindowsEndpoint, input: requiredEquipmentInput },
  'eqv.observedInventory': { spec: studio.observedInventoryEndpoint, input: requiredObservedInput },
  'eqv.bundledTemplates': { spec: studio.bundledTemplatesEndpoint, input: requiredEmptyInput },
} as const satisfies Record<TypedReadId, {
  readonly spec: { readonly id: string; readonly paramKeys: Record<string, true>; readonly _types?: { params: unknown; data: unknown } };
  readonly input: Record<string, unknown>;
}>;

type SpecById<Id extends TypedReadId> = (typeof typedReads)[Id]['spec'];
type InputById<Id extends TypedReadId> = (typeof typedReads)[Id]['input'];
type MenuParamKey<Spec extends { readonly paramKeys: Record<string, true> }> =
  string extends keyof Spec['paramKeys'] ? never : keyof Spec['paramKeys'];
type EmptyParamId = { [Id in TypedReadId]: string extends keyof SpecById<Id>['paramKeys'] ? Id : never }[TypedReadId];

it('the menu can consume the closed response shapes for every typed eqv read', () => {
  type ActualResponses = { [Id in TypedReadId]: Read<ReadById<Id>> };
  type ReadsWithoutOkData = {
    [Id in TypedReadId]: [ActualResponses[Id]] extends [never] ? Id : never;
  }[TypedReadId];
  expectTypeOf<ReadsWithoutOkData>().toBeNever();

  type ClosedResponses = { [Id in TypedReadId]: ClosedWire<Data<SpecById<Id>>, Read<ReadById<Id>>> };
  expectTypeOf<ActualResponses>().toExtend<ClosedResponses>();
});

it('every typed eqv read sends no data with an empty or error outcome', () => {
  type TypedRead = ReadById<TypedReadId>;
  type NotOk = Exclude<Awaited<ReturnType<TypedRead['handle']>>, { outcome: 'ok' }>;
  expectTypeOf<NotOk['data']>().toEqualTypeOf<null>();
});

it('the registered input contracts admit the menu wire value types', () => {
  type MenuInputs = { [Id in TypedReadId]: Params<SpecById<Id>> };
  type ServerInputs = { [Id in TypedReadId]: Wire<ReadById<Id>> };
  expectTypeOf<MenuInputs>().toExtend<ServerInputs>();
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
  eqvContribution({
    db: {} as never,
    checkService: {} as never,
    knowledgeLookup: { getModel: async () => null, getVendor: async () => null },
    uploads: { readUnlinkedUpload: async () => null },
  }),
]);

const eqvReads = Object.values(typedReads).map(({ spec, input }) => [spec, input] as const);

it('the registry has every eqv read represented in the menu drift check', () => {
  for (const [id, { spec }] of Object.entries(typedReads)) {
    expect(spec.id).toBe(id);
  }
  expect([...registry.endpointIds].sort()).toEqual(Object.keys(typedReads).sort());
  expect([...registry.endpointIds].sort()).toEqual(eqvReads.map(([spec]) => spec.id).sort());
});

it.each(eqvReads.map(([spec, input]) => ({ id: spec.id, spec, input })))(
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

it.each([
  { id: studio.layoutDraftEndpoint.id, input: {}, message: 'layoutId must be a layout id' },
  { id: studio.layoutRevisionsEndpoint.id, input: {}, message: 'layoutId must be a layout id' },
  { id: studio.layoutRevisionEndpoint.id, input: { layoutId: LAYOUT_ID }, message: 'revision must be sha256:<64 hex>' },
  { id: studio.templateEndpoint.id, input: {}, message: 'templateId must be a template id' },
  { id: studio.aliasRulesEndpoint.id, input: {}, message: 'level is not a valid scope field' },
  { id: studio.typeDictionaryEndpoint.id, input: { level: 'equipment', equipmentId: EQ_ID }, message: 'level is not a valid scope field' },
  { id: studio.equipmentScopesEndpoint.id, input: {}, message: 'equipmentId must be an equipment id' },
  { id: studio.mappingVersionsEndpoint.id, input: {}, message: 'equipmentId must be an equipment id' },
  { id: studio.mappingVersionEndpoint.id, input: { equipmentId: EQ_ID }, message: 'hash must be sha256:<64 hex>' },
  { id: studio.bindingsEndpoint.id, input: {}, message: 'equipmentId must be an equipment id' },
  { id: studio.baselineInventoryEndpoint.id, input: { equipmentId: EQ_ID }, message: 'mappingHash must be sha256:<64 hex>' },
  { id: studio.sampleWindowsEndpoint.id, input: {}, message: 'equipmentId must be an equipment id' },
  { id: studio.observedInventoryEndpoint.id, input: { equipmentId: EQ_ID }, message: 'windowHash must be 64 hex digits' },
  // Parsers with several fields: the other key omitted, and which message wins when both are missing.
  { id: studio.layoutRevisionEndpoint.id, input: { revision: SHA256 }, message: 'layoutId must be a layout id' },
  { id: studio.layoutRevisionEndpoint.id, input: {}, message: 'layoutId must be a layout id' },
  { id: studio.aliasRulesEndpoint.id, input: { level: 'maker' }, message: 'vendorId is not a valid scope field' },
  { id: studio.aliasRulesEndpoint.id, input: { level: 'model' }, message: 'vendorId is not a valid scope field' },
  { id: studio.aliasRulesEndpoint.id, input: { level: 'equipment' }, message: 'equipmentId is not a valid scope field' },
  { id: studio.aliasRulesEndpoint.id, input: { level: 'model', vendorId: HUB_ID }, message: 'modelId is not a valid scope field' },
  { id: studio.typeDictionaryEndpoint.id, input: { level: 'model', vendorId: HUB_ID }, message: 'modelId is not a valid scope field' },
  { id: studio.typeDictionaryEndpoint.id, input: {}, message: 'level is not a valid scope field' },
  { id: studio.typeDictionaryEndpoint.id, input: { level: 'model' }, message: 'vendorId is not a valid scope field' },
  { id: studio.mappingVersionEndpoint.id, input: { hash: SHA256 }, message: 'equipmentId must be an equipment id' },
  { id: studio.mappingVersionEndpoint.id, input: {}, message: 'equipmentId must be an equipment id' },
  { id: studio.baselineInventoryEndpoint.id, input: { mappingHash: SHA256 }, message: 'equipmentId must be an equipment id' },
  { id: studio.baselineInventoryEndpoint.id, input: {}, message: 'equipmentId must be an equipment id' },
  { id: studio.observedInventoryEndpoint.id, input: { windowHash: HEX64 }, message: 'equipmentId must be an equipment id' },
  { id: studio.observedInventoryEndpoint.id, input: {}, message: 'equipmentId must be an equipment id' },
])('the registered read $id refuses missing or invalid required params', ({ id, input, message }) => {
  expect(defined(registry.endpoint(id), id).validate(input)).toEqual({ ok: false, message });
});
