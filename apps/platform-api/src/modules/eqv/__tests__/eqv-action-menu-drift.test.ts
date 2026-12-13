import type { AnyActionSpec } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';

import * as studio from '../../../../../../menus/tools/topview-studio/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import type { ClosedWire } from '../../menu-dispatch/types.js';
import { eqvContribution } from '../index.js';
import { layoutFixture } from './fixture.js';

const registry = createMenuDispatchRegistry([
  eqvContribution({
    db: {} as never,
    checkService: {} as never,
    knowledgeLookup: { getModel: async () => null, getVendor: async () => null },
    uploads: { readUnlinkedUpload: async () => null },
  }),
]);

type Action = ReturnType<typeof eqvContribution>['actions'][number];
type ActionById<Id extends Action['spec']['id']> = Extract<Action, { spec: { id: Id } }>;
type MenuTypes<Spec extends AnyActionSpec> = NonNullable<Spec['_types']>;
type RequiredKeys<Input> = {
  [Key in keyof Input]-?: Record<never, never> extends Pick<Input, Key> ? never : Key;
}[keyof Input];

const LAYOUT_ID = 'my-layout';
const SHA256 = `sha256:${'a'.repeat(64)}`;
const EQUIPMENT_ID = 'EQ01';
const HUB_ID = '00000000-0000-4000-8000-000000000001';
const WINDOW_INPUT = { equipmentId: EQUIPMENT_ID, windowHash: 'b'.repeat(64) };
const GLOBAL_SCOPE = { level: 'global' } as const;

const actions = {
  'eqv.saveDraft': [studio.saveDraft, { layoutId: LAYOUT_ID, document: { ...layoutFixture(LAYOUT_ID), kind: 'equipment-layout' } }],
  'eqv.publishRevision': [studio.publishRevision, { layoutId: LAYOUT_ID }],
  'eqv.promoteTemplate': [studio.promoteTemplate, { layoutId: LAYOUT_ID, revision: SHA256, templateId: 'custom-template', name: 'Custom' }],
  'eqv.saveAliasRules': [studio.saveAliasRules, { ...GLOBAL_SCOPE, document: { schemaVersion: '0.4', scope: GLOBAL_SCOPE, rules: [] } }],
  'eqv.saveTypeDictionary': [studio.saveTypeDictionary, { ...GLOBAL_SCOPE, document: { schemaVersion: '0.4', scope: GLOBAL_SCOPE, entries: [] } }],
  'eqv.publishMapping': [studio.publishMapping, {
    ...WINDOW_INPUT, layoutId: LAYOUT_ID, layoutRevision: SHA256, effectiveFrom: '2026-01-01T00:00:00.000', expectedMappingHash: SHA256,
  }],
  'eqv.replaceSampleWindow': [studio.replaceSampleWindow, WINDOW_INPUT],
  'eqv.retireSampleWindow': [studio.retireSampleWindow, WINDOW_INPUT],
  'eqv.importSampleWindow': [studio.importSampleWindow, { equipmentId: EQUIPMENT_ID, uploadId: HUB_ID }],
  'eqv.registerEquipment': [studio.registerEquipment, { equipmentId: EQUIPMENT_ID, label: 'Etcher', vendorId: HUB_ID, modelId: HUB_ID }],
} satisfies Record<Action['spec']['id'], readonly [AnyActionSpec, Record<string, unknown>]>;

type Inventory = typeof actions;
type ActionId = keyof Inventory;
type MenuInput<Id extends ActionId> = MenuTypes<Inventory[Id][0]>['input'];
type MenuData<Id extends ActionId> = MenuTypes<Inventory[Id][0]>['data'];
type Wire<Id extends ActionId> = NonNullable<ActionById<Id>['spec']['_wireInput']>;
type Receipt<Id extends ActionId> = Awaited<ReturnType<ActionById<Id>['handle']>>['data'];

it('the menu can consume the inferred closed receipt for every eqv action', () => {
  type Checks = { [Id in ActionId]: Receipt<Id> extends ClosedWire<MenuData<Id>, Receipt<Id>> ? true : Id };
  expectTypeOf<Checks>().toExtend<Record<ActionId, true>>();
});

it('every eqv action accepts the menu input types and has the same required and allowed keys', () => {
  type InputChecks = { [Id in ActionId]: MenuInput<Id> extends Wire<Id> ? true : Id };
  type RequiredKeyChecks = { [Id in ActionId]: [
    Exclude<RequiredKeys<MenuInput<Id>>, RequiredKeys<Wire<Id>>>,
    Exclude<RequiredKeys<Wire<Id>>, RequiredKeys<MenuInput<Id>>>,
    Exclude<RequiredKeys<Wire<Id>>, keyof Inventory[Id][1]>,
    Exclude<keyof Inventory[Id][1], RequiredKeys<Wire<Id>>>,
  ][number] extends never ? true : Id };
  type AllowedKeyChecks = { [Id in ActionId]: [
    Exclude<keyof Inventory[Id][0]['inputKeys'], ActionById<Id>['spec']['inputKeys'][number]>,
    Exclude<ActionById<Id>['spec']['inputKeys'][number], keyof Inventory[Id][0]['inputKeys']>,
  ][number] extends never ? true : Id };
  expectTypeOf<InputChecks>().toExtend<Record<ActionId, true>>();
  expectTypeOf<RequiredKeyChecks>().toExtend<Record<ActionId, true>>();
  expectTypeOf<AllowedKeyChecks>().toExtend<Record<ActionId, true>>();
});

it('the eqv registry and both Studio action lists are covered by the drift inventory', () => {
  expectTypeOf<Action['spec']['id']>().toEqualTypeOf<ActionId>();
  const ids = Object.keys(actions).sort();
  expect([...registry.actionIds].sort()).toEqual(ids);
  expect([...studio.studioActionSpecs, ...studio.onboardingActionSpecs].map(spec => spec.id).sort()).toEqual(ids);
});

it.each(Object.entries(actions))('the registered action %s uses its menu keys and requires its input fields', (id, [spec, input]) => {
  const declaration = defined(registry.action(id), id);
  expect(spec.id).toBe(id);
  expect([...declaration.spec.inputKeys].sort()).toEqual(Object.keys(spec.inputKeys).sort());
  expect(declaration.validate(input)).toEqual([]);
  for (const key of Object.keys(input)) {
    const omitted = Object.fromEntries(Object.entries(input).filter(([field]) => field !== key));
    expect(declaration.validate(omitted).map(error => error.path)).toContainEqual([key]);
  }
});
