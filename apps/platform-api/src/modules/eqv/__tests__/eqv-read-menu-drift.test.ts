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

it('the menu can consume the closed response shapes for every typed eqv read', () => {
  type Layouts = Read<ReadById<'eqv.layouts'>>;
  type LayoutDraft = Read<ReadById<'eqv.layoutDraft'>>;
  type LayoutRevisions = Read<ReadById<'eqv.layoutRevisions'>>;
  type LayoutRevision = Read<ReadById<'eqv.layoutRevision'>>;
  type Templates = Read<ReadById<'eqv.templates'>>;
  type Template = Read<ReadById<'eqv.template'>>;
  type EquipmentOptions = Read<ReadById<'eqv.equipment-options'>>;
  type AliasRules = Read<ReadById<'eqv.aliasRules'>>;
  type TypeDictionary = Read<ReadById<'eqv.typeDictionary'>>;
  type EquipmentScopes = Read<ReadById<'eqv.equipmentScopes'>>;
  type MappingVersions = Read<ReadById<'eqv.mappingVersions'>>;
  type MappingVersion = Read<ReadById<'eqv.mappingVersion'>>;
  type Bindings = Read<ReadById<'eqv.bindings'>>;
  type BaselineInventory = Read<ReadById<'eqv.baselineInventory'>>;
  type Fleet = Read<ReadById<'eqv.fleet'>>;
  type SampleWindows = Read<ReadById<'eqv.sampleWindows'>>;
  type ObservedInventory = Read<ReadById<'eqv.observedInventory'>>;
  type BundledTemplates = Read<ReadById<'eqv.bundledTemplates'>>;

  expectTypeOf<Layouts>().toExtend<ClosedWire<Data<typeof studio.layoutsEndpoint>, Layouts>>();
  expectTypeOf<LayoutDraft>().toExtend<ClosedWire<Data<typeof studio.layoutDraftEndpoint>, LayoutDraft>>();
  expectTypeOf<LayoutRevisions>().toExtend<ClosedWire<Data<typeof studio.layoutRevisionsEndpoint>, LayoutRevisions>>();
  expectTypeOf<LayoutRevision>().toExtend<ClosedWire<Data<typeof studio.layoutRevisionEndpoint>, LayoutRevision>>();
  expectTypeOf<Templates>().toExtend<ClosedWire<Data<typeof studio.templatesEndpoint>, Templates>>();
  expectTypeOf<Template>().toExtend<ClosedWire<Data<typeof studio.templateEndpoint>, Template>>();
  expectTypeOf<EquipmentOptions>().toExtend<ClosedWire<Data<typeof topview.equipmentOptions>, EquipmentOptions>>();
  expectTypeOf<AliasRules>().toExtend<ClosedWire<Data<typeof studio.aliasRulesEndpoint>, AliasRules>>();
  expectTypeOf<TypeDictionary>().toExtend<ClosedWire<Data<typeof studio.typeDictionaryEndpoint>, TypeDictionary>>();
  expectTypeOf<EquipmentScopes>().toExtend<ClosedWire<Data<typeof studio.equipmentScopesEndpoint>, EquipmentScopes>>();
  expectTypeOf<MappingVersions>().toExtend<ClosedWire<Data<typeof studio.mappingVersionsEndpoint>, MappingVersions>>();
  expectTypeOf<MappingVersion>().toExtend<ClosedWire<Data<typeof studio.mappingVersionEndpoint>, MappingVersion>>();
  expectTypeOf<Bindings>().toExtend<ClosedWire<Data<typeof studio.bindingsEndpoint>, Bindings>>();
  expectTypeOf<BaselineInventory>().toExtend<ClosedWire<Data<typeof studio.baselineInventoryEndpoint>, BaselineInventory>>();
  expectTypeOf<Fleet>().toExtend<ClosedWire<Data<typeof studio.fleetEndpoint>, Fleet>>();
  expectTypeOf<SampleWindows>().toExtend<ClosedWire<Data<typeof studio.sampleWindowsEndpoint>, SampleWindows>>();
  expectTypeOf<ObservedInventory>().toExtend<ClosedWire<Data<typeof studio.observedInventoryEndpoint>, ObservedInventory>>();
  expectTypeOf<BundledTemplates>().toExtend<ClosedWire<Data<typeof studio.bundledTemplatesEndpoint>, BundledTemplates>>();
});

it('every typed eqv read sends no data with an empty or error outcome', () => {
  type TypedRead = ReadById<Contribution['endpoints'][number]['spec']['id']>;
  type NotOk = Exclude<Awaited<ReturnType<TypedRead['handle']>>, { outcome: 'ok' }>;
  expectTypeOf<NotOk['data']>().toEqualTypeOf<null>();
});

it('the registered input contracts admit the menu wire value types', () => {
  expectTypeOf<Params<typeof studio.layoutsEndpoint>>().toExtend<Wire<ReadById<'eqv.layouts'>>>();
  expectTypeOf<Params<typeof studio.layoutDraftEndpoint>>().toExtend<Wire<ReadById<'eqv.layoutDraft'>>>();
  expectTypeOf<Params<typeof studio.layoutRevisionsEndpoint>>().toExtend<Wire<ReadById<'eqv.layoutRevisions'>>>();
  expectTypeOf<Params<typeof studio.layoutRevisionEndpoint>>().toExtend<Wire<ReadById<'eqv.layoutRevision'>>>();
  expectTypeOf<Params<typeof studio.templatesEndpoint>>().toExtend<Wire<ReadById<'eqv.templates'>>>();
  expectTypeOf<Params<typeof studio.templateEndpoint>>().toExtend<Wire<ReadById<'eqv.template'>>>();
  expectTypeOf<Params<typeof topview.equipmentOptions>>().toExtend<Wire<ReadById<'eqv.equipment-options'>>>();
  expectTypeOf<Params<typeof studio.aliasRulesEndpoint>>().toExtend<Wire<ReadById<'eqv.aliasRules'>>>();
  expectTypeOf<Params<typeof studio.typeDictionaryEndpoint>>().toExtend<Wire<ReadById<'eqv.typeDictionary'>>>();
  expectTypeOf<Params<typeof studio.equipmentScopesEndpoint>>().toExtend<Wire<ReadById<'eqv.equipmentScopes'>>>();
  expectTypeOf<Params<typeof studio.mappingVersionsEndpoint>>().toExtend<Wire<ReadById<'eqv.mappingVersions'>>>();
  expectTypeOf<Params<typeof studio.mappingVersionEndpoint>>().toExtend<Wire<ReadById<'eqv.mappingVersion'>>>();
  expectTypeOf<Params<typeof studio.bindingsEndpoint>>().toExtend<Wire<ReadById<'eqv.bindings'>>>();
  expectTypeOf<Params<typeof studio.baselineInventoryEndpoint>>().toExtend<Wire<ReadById<'eqv.baselineInventory'>>>();
  expectTypeOf<Params<typeof studio.fleetEndpoint>>().toExtend<Wire<ReadById<'eqv.fleet'>>>();
  expectTypeOf<Params<typeof studio.sampleWindowsEndpoint>>().toExtend<Wire<ReadById<'eqv.sampleWindows'>>>();
  expectTypeOf<Params<typeof studio.observedInventoryEndpoint>>().toExtend<Wire<ReadById<'eqv.observedInventory'>>>();
  expectTypeOf<Params<typeof studio.bundledTemplatesEndpoint>>().toExtend<Wire<ReadById<'eqv.bundledTemplates'>>>();
});

it('the registered allow-lists have exactly the declared menu keys', () => {
  type ParamsById<Id extends Contribution['endpoints'][number]['spec']['id']> = ReadById<Id>['spec']['paramKeys'][number];

  expectTypeOf<ParamsById<'eqv.layouts'>>().toEqualTypeOf<keyof typeof studio.layoutsEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.layoutDraft'>>().toEqualTypeOf<keyof typeof studio.layoutDraftEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.layoutRevisions'>>().toEqualTypeOf<keyof typeof studio.layoutRevisionsEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.layoutRevision'>>().toEqualTypeOf<keyof typeof studio.layoutRevisionEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.templates'>>().toEqualTypeOf<keyof typeof studio.templatesEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.template'>>().toEqualTypeOf<keyof typeof studio.templateEndpoint.paramKeys>();
  // A `Record<string, never>` spec widens its `paramKeys` type, so the menu's empty list is compared at runtime below.
  expectTypeOf<ParamsById<'eqv.equipment-options'>>().toEqualTypeOf<never>();
  expectTypeOf<{ other: string }>().not.toExtend<Params<typeof topview.equipmentOptions>>();
  expectTypeOf<ParamsById<'eqv.aliasRules'>>().toEqualTypeOf<keyof typeof studio.aliasRulesEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.typeDictionary'>>().toEqualTypeOf<keyof typeof studio.typeDictionaryEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.equipmentScopes'>>().toEqualTypeOf<keyof typeof studio.equipmentScopesEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.mappingVersions'>>().toEqualTypeOf<keyof typeof studio.mappingVersionsEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.mappingVersion'>>().toEqualTypeOf<keyof typeof studio.mappingVersionEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.bindings'>>().toEqualTypeOf<keyof typeof studio.bindingsEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.baselineInventory'>>().toEqualTypeOf<keyof typeof studio.baselineInventoryEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.fleet'>>().toEqualTypeOf<keyof typeof studio.fleetEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.sampleWindows'>>().toEqualTypeOf<keyof typeof studio.sampleWindowsEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.observedInventory'>>().toEqualTypeOf<keyof typeof studio.observedInventoryEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'eqv.bundledTemplates'>>().toEqualTypeOf<keyof typeof studio.bundledTemplatesEndpoint.paramKeys>();
});

const registry = createMenuDispatchRegistry([
  eqvContribution({
    db: {} as never,
    checkService: {} as never,
    knowledgeLookup: { getModel: async () => null, getVendor: async () => null },
    uploads: { readUnlinkedUpload: async () => null },
  }),
]);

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

const eqvReads = [
  [studio.layoutsEndpoint, requiredEmptyInput],
  [studio.layoutDraftEndpoint, requiredLayoutInput],
  [studio.layoutRevisionsEndpoint, requiredLayoutInput],
  [studio.layoutRevisionEndpoint, requiredRevisionInput],
  [studio.templatesEndpoint, requiredEmptyInput],
  [studio.templateEndpoint, requiredTemplateInput],
  [topview.equipmentOptions, requiredEmptyInput],
  [studio.aliasRulesEndpoint, requiredScopeInput],
  [studio.typeDictionaryEndpoint, requiredScopeInput],
  [studio.equipmentScopesEndpoint, requiredEquipmentInput],
  [studio.mappingVersionsEndpoint, requiredEquipmentInput],
  [studio.mappingVersionEndpoint, requiredMappingVersionInput],
  [studio.bindingsEndpoint, requiredEquipmentInput],
  [studio.baselineInventoryEndpoint, requiredBaselineInput],
  [studio.fleetEndpoint, requiredEmptyInput],
  [studio.sampleWindowsEndpoint, requiredEquipmentInput],
  [studio.observedInventoryEndpoint, requiredObservedInput],
  [studio.bundledTemplatesEndpoint, requiredEmptyInput],
] as const;

it('the registry has every eqv read represented in the menu drift check', () => {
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

expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.layouts'>>>>();
expectTypeOf<keyof typeof requiredLayoutInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.layoutDraft'>>>>();
expectTypeOf<keyof typeof requiredLayoutInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.layoutRevisions'>>>>();
expectTypeOf<keyof typeof requiredRevisionInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.layoutRevision'>>>>();
expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.templates'>>>>();
expectTypeOf<keyof typeof requiredTemplateInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.template'>>>>();
expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.equipment-options'>>>>();
expectTypeOf<keyof typeof requiredScopeInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.aliasRules'>>>>();
expectTypeOf<keyof typeof requiredScopeInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.typeDictionary'>>>>();
expectTypeOf<keyof typeof requiredEquipmentInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.equipmentScopes'>>>>();
expectTypeOf<keyof typeof requiredEquipmentInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.mappingVersions'>>>>();
expectTypeOf<keyof typeof requiredMappingVersionInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.mappingVersion'>>>>();
expectTypeOf<keyof typeof requiredEquipmentInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.bindings'>>>>();
expectTypeOf<keyof typeof requiredBaselineInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.baselineInventory'>>>>();
expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.fleet'>>>>();
expectTypeOf<keyof typeof requiredEquipmentInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.sampleWindows'>>>>();
expectTypeOf<keyof typeof requiredObservedInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.observedInventory'>>>>();
expectTypeOf<keyof typeof requiredEmptyInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'eqv.bundledTemplates'>>>>();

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
