import { expect, expectTypeOf, it } from 'vitest';

import {
  exploreModelsEndpoint,
  itemDetailEndpoint,
  itemsEndpoint,
  linkTopView,
  modelProfileEndpoint,
  modelTopViewEndpoint,
  topViewRevisionOptionsEndpoint,
  unlinkTopView,
} from '../../../../../../menus/log-dev/log-knowledge/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler, type WireDrift } from '../../menu-dispatch/types.js';
import { buildLogKnowledgeContribution } from '../catalog-endpoints.js';

const contribution = buildLogKnowledgeContribution({ db: {} as never, checkService: {} as never });
const registry = createMenuDispatchRegistry([contribution]);

type Read = typeof contribution.endpoints[number];
type Action = typeof contribution.actions[number];
type Reply<Id extends string> =
  Awaited<ReturnType<Extract<Read, { spec: { id: Id } }>['handle']>>;
type Receipt<Id extends string> =
  Awaited<ReturnType<Extract<Action, { spec: { id: Id } }>['handle']>>;
type Ok<Data> = { outcome: 'ok'; data: Data };
type Refusal = { outcome: 'error'; data: null; message: string };
type MenuData<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type Drift<Expected, Actual> = WireDrift<Expected, Actual> | WireDrift<Actual, Expected>;

it('retains the registered Explore models page and model profile reply', () => {
  expectTypeOf<Drift<Ok<MenuData<typeof exploreModelsEndpoint>> | Refusal, Reply<'logKnowledge.exploreModels'>>>().toBeNever();
  expectTypeOf<Drift<Ok<MenuData<typeof modelProfileEndpoint>> | Refusal, Reply<'logKnowledge.modelProfile'>>>().toBeNever();
});

type MenuItemPage = MenuData<typeof itemsEndpoint>;
type MenuOwner = MenuItemPage['rows'][number]['owner'];
// A software owner always includes both SW fields on this server.
type Owner = Pick<MenuOwner, 'modelId' | 'modelName'> & (
  | { kind: 'model' }
  | ({ kind: 'software' } & Required<Pick<MenuOwner, 'softwareId' | 'versionLabel'>>)
);
type WithOwner<Row> = Omit<Row, 'owner'> & { owner: Owner };

it('retains the registered profile Item preview page and each related Item link', () => {
  type ItemRows = MenuItemPage['rows'][number];
  type Page = Omit<MenuItemPage, 'rows'> & { rows: WithOwner<ItemRows>[] };
  expectTypeOf<Drift<Ok<Page> | Refusal, Reply<'logKnowledge.items'>>>().toBeNever();

  type Detail = NonNullable<Extract<Reply<'logKnowledge.itemDetail'>, { outcome: 'ok' }>['data']>;
  type Link = NonNullable<MenuData<typeof itemDetailEndpoint>>['links'][number];
  expectTypeOf<Drift<WithOwner<Link>[], Detail['links']>>().toBeNever();
});

it('retains the registered Top View pointer and manager picker replies', () => {
  type Pointer = MenuData<typeof modelTopViewEndpoint>;
  type Picker = MenuData<typeof topViewRevisionOptionsEndpoint>;
  type Forbidden = { outcome: 'forbidden'; data: null };
  type PointerReply = Reply<'logKnowledge.modelTopView'>;
  expectTypeOf<Drift<Ok<NonNullable<Pointer>> | Ok<null> | Refusal, PointerReply>>().toBeNever();
  expectTypeOf<NonNullable<NonNullable<Extract<PointerReply, { outcome: 'ok' }>['data']>['resolved']>['document']>()
    .toBeUnknown();
  expectTypeOf<Drift<Ok<Picker> | Refusal | Forbidden, Reply<'logKnowledge.topViewRevisionOptions'>>>().toBeNever();
});

it('retains the registered Top View link and unlink receipts', () => {
  expectTypeOf<Drift<{ data: MenuData<typeof linkTopView>; version: string }, Receipt<'logKnowledge.linkTopView'>>>().toBeNever();
  expectTypeOf<Drift<{ data: MenuData<typeof unlinkTopView>; version: string }, Receipt<'logKnowledge.unlinkTopView'>>>().toBeNever();
});

it.each([exploreModelsEndpoint, modelProfileEndpoint, itemsEndpoint, itemDetailEndpoint, modelTopViewEndpoint, topViewRevisionOptionsEndpoint])(
  'marks the registered $id handler', ({ id }) => {
    expect(hasTypedHandler(defined(registry.endpoint(id), id))).toBe(true);
  },
);

it.each([linkTopView, unlinkTopView])('marks the registered $id handler', ({ id }) => {
  expect(hasTypedHandler(defined(registry.action(id), id))).toBe(true);
});
