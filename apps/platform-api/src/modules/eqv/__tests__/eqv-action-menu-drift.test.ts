import type { AnyActionSpec } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';

import * as studio from '../../../../../../menus/tools/topview-studio/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { type ClosedWire, type MenuActionDeclaration, MenuActionInvalidError } from '../../menu-dispatch/types.js';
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
const MODEL_ID = '00000000-0000-4000-8000-000000000002';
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

const LOCK_REACHED = new Error('lock-reached');
type ActionHandleArgs = Parameters<MenuActionDeclaration['handle']>;
const LOCK_PROBE_TX = {
  execute: async () => {
    throw LOCK_REACHED;
  },
} as unknown as ActionHandleArgs[0];
const PROBE_ACTOR: ActionHandleArgs[1] = { actor_id: HUB_ID, workspace_id: HUB_ID, role_level: 'admin' };
const PROBE_CTX: ActionHandleArgs[3] = { correlationId: 'corr-1', idempotencyKey: HUB_ID, scopeId: null, scopes: [] };

type ScopedSaveId = 'eqv.saveAliasRules' | 'eqv.saveTypeDictionary';
type ScopedCase<Id extends ScopedSaveId = ScopedSaveId> = {
  id: Id;
  scope: string;
  input: MenuInput<Id>;
  scopeIdKeys: readonly (keyof MenuInput<Id> & string)[];
};

const aliasRulesDoc = (scope: Record<string, unknown>) => ({ schemaVersion: '0.4', scope, rules: [] });
const typeDictionaryDoc = (scope: Record<string, unknown>) => ({ schemaVersion: '0.4', scope, entries: [] });

const aliasRulesScopes: readonly ScopedCase<'eqv.saveAliasRules'>[] = [
  { id: 'eqv.saveAliasRules', scope: 'global', input: { level: 'global', document: aliasRulesDoc({ level: 'global' }) }, scopeIdKeys: [] },
  { id: 'eqv.saveAliasRules', scope: 'maker', input: { level: 'maker', vendorId: HUB_ID, document: aliasRulesDoc({ level: 'maker', maker: HUB_ID }) }, scopeIdKeys: ['vendorId'] },
  { id: 'eqv.saveAliasRules', scope: 'model', input: { level: 'model', vendorId: HUB_ID, modelId: MODEL_ID, document: aliasRulesDoc({ level: 'model', maker: HUB_ID, model: MODEL_ID }) }, scopeIdKeys: ['vendorId', 'modelId'] },
  { id: 'eqv.saveAliasRules', scope: 'equipment', input: { level: 'equipment', equipmentId: EQUIPMENT_ID, document: aliasRulesDoc({ level: 'equipment', equipmentId: EQUIPMENT_ID }) }, scopeIdKeys: ['equipmentId'] },
];

const typeDictionaryScopes: readonly ScopedCase<'eqv.saveTypeDictionary'>[] = [
  { id: 'eqv.saveTypeDictionary', scope: 'global', input: { level: 'global', document: typeDictionaryDoc({ level: 'global' }) }, scopeIdKeys: [] },
  { id: 'eqv.saveTypeDictionary', scope: 'maker', input: { level: 'maker', vendorId: HUB_ID, document: typeDictionaryDoc({ level: 'maker', maker: HUB_ID }) }, scopeIdKeys: ['vendorId'] },
  { id: 'eqv.saveTypeDictionary', scope: 'model', input: { level: 'model', vendorId: HUB_ID, modelId: MODEL_ID, document: typeDictionaryDoc({ level: 'model', maker: HUB_ID, model: MODEL_ID }) }, scopeIdKeys: ['vendorId', 'modelId'] },
];

const omitKey = (input: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(input).filter(([field]) => field !== key));

async function handleInvalidErrors(declaration: MenuActionDeclaration, input: Record<string, unknown>) {
  try {
    await declaration.handle(LOCK_PROBE_TX, PROBE_ACTOR, input, PROBE_CTX);
  } catch (error) {
    if (error instanceof MenuActionInvalidError) return error.fieldErrors;
    throw error;
  }
  throw new Error(`${declaration.spec.id} did not reject`);
}

it.each([...aliasRulesScopes, ...typeDictionaryScopes])(
  'registered $id accepts $scope scope and rejects each missing scope ID across validate, currentVersion, and handle',
  async ({ id, input, scopeIdKeys }) => {
    const declaration = defined(registry.action(id), id);
    const currentVersion = defined(declaration.currentVersion, `${id}.currentVersion`);
    expect(declaration.validate(input)).toEqual([]);
    await expect(currentVersion(LOCK_PROBE_TX, PROBE_ACTOR, input, PROBE_CTX)).rejects.toBe(LOCK_REACHED);
    await expect(declaration.handle(LOCK_PROBE_TX, PROBE_ACTOR, input, PROBE_CTX)).rejects.toBe(LOCK_REACHED);

    for (const key of scopeIdKeys) {
      const missing = omitKey(input, key);
      const expected = [{ path: [key], code: 'invalid' }];
      expect(declaration.validate(missing)).toEqual(expected);
      expect(await currentVersion(LOCK_PROBE_TX, PROBE_ACTOR, missing, PROBE_CTX)).toBeNull();
      expect(await handleInvalidErrors(declaration, missing)).toEqual(expected);
    }
  },
);

it.each([
  { label: 'without equipmentId', input: { level: 'equipment', document: typeDictionaryDoc({ level: 'equipment', equipmentId: EQUIPMENT_ID }) } },
  { label: 'with equipmentId', input: { level: 'equipment', equipmentId: EQUIPMENT_ID, document: typeDictionaryDoc({ level: 'equipment', equipmentId: EQUIPMENT_ID }) } },
])('registered eqv.saveTypeDictionary refuses equipment scope ($label) with level/invalid', async ({ input }) => {
  const declaration = defined(registry.action('eqv.saveTypeDictionary'), 'eqv.saveTypeDictionary');
  const currentVersion = defined(declaration.currentVersion, 'eqv.saveTypeDictionary.currentVersion');
  const expected = [{ path: ['level'], code: 'invalid' }];
  expect(declaration.validate(input)).toEqual(expected);
  expect(await currentVersion(LOCK_PROBE_TX, PROBE_ACTOR, input, PROBE_CTX)).toBeNull();
  expect(await handleInvalidErrors(declaration, input)).toEqual(expected);
});
