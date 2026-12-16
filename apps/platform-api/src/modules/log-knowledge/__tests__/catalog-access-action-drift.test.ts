import { expect, expectTypeOf, it } from 'vitest';

import type { CatalogSummary } from '../../../../../../menus/log-dev/log-knowledge/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler, type WireDrift } from '../../menu-dispatch/types.js';
import { buildLogKnowledgeContribution } from '../catalog-endpoints.js';

const catalogActions = [
  'vendorCreate', 'vendorUpdate', 'vendorSetActive',
  'processCreate', 'processUpdate', 'processSetActive',
  'modelCreate', 'modelUpdate', 'modelSetActive',
  'softwareCreate', 'softwareUpdate', 'softwareSetActive',
] as const;
const accessActions = ['accessModeSet', 'accessRuleAdd', 'accessRuleRevoke'] as const;
const contribution = buildLogKnowledgeContribution({ db: {} as never, checkService: {} as never });
const registry = createMenuDispatchRegistry([contribution]);

type Registered = typeof contribution.actions[number];
type Reply<Name extends string> = Awaited<ReturnType<
  Extract<Registered, { spec: { id: `logKnowledge.${Name}` } }>['handle']
>>;
type CatalogReplies = Record<typeof catalogActions[number], { data: CatalogSummary; version: string }>;
// Object access in docs/architecture/platform-api/api/log-knowledge.md defines the data fields.
type ModeReceipt = { targetKind: 'model' | 'software' | 'item'; targetId: string; mode: 'internal' | 'restricted' };
type AccessReplies = {
  accessModeSet: { data: ModeReceipt; version: string };
  accessRuleAdd: { data: { ruleId: string }; version: null };
  accessRuleRevoke: { data: { ruleId: string }; version: null };
};
type Drift<Expected> = {
  [Name in keyof Expected & string]: WireDrift<Expected[Name], Reply<Name>> | WireDrift<Reply<Name>, Expected[Name]>;
};

it('matches each registered Catalog action receipt to the published CatalogSummary', () => {
  expectTypeOf<Drift<CatalogReplies>>().toEqualTypeOf<Record<keyof CatalogReplies, never>>();
});

it('matches each registered Access action receipt to the documented fields and version', () => {
  expectTypeOf<Drift<AccessReplies>>().toEqualTypeOf<Record<keyof AccessReplies, never>>();
});

it.each([...catalogActions, ...accessActions])('marks the registered logKnowledge.%s handler', (name) => {
  const id = `logKnowledge.${name}`;
  expect(hasTypedHandler(defined(registry.action(id), id)), id).toBe(true);
});
