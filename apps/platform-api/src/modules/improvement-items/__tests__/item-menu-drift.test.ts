import type { EnumOp } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';

import * as menu from '../../../../../../platform/improvement-items/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import type { ClosedWire } from '../../menu-dispatch/types.js';
import { improvementItemsContribution } from '../item-endpoints.js';

type Data<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type Params<Spec extends { readonly _types?: { params: unknown } }> = NonNullable<Spec['_types']>['params'];
type Input<Spec extends { readonly _types?: { input: unknown } }> = NonNullable<Spec['_types']>['input'];
type Wire<D extends { spec: { readonly _wireInput?: unknown } }> = NonNullable<D['spec']['_wireInput']>;
type Read<D extends { handle: (...args: never[]) => Promise<{ data: unknown }> }> =
  Extract<Awaited<ReturnType<D['handle']>>, { outcome: 'ok' }>['data'];
type Write<D extends { handle: (...args: never[]) => Promise<{ data: unknown }> }> =
  Awaited<ReturnType<D['handle']>>['data'];

type Contribution = ReturnType<typeof improvementItemsContribution>;
type ReadById<Id extends Contribution['endpoints'][number]['spec']['id']> =
  Extract<Contribution['endpoints'][number], { spec: { id: Id } }>;
type WriteById<Id extends Contribution['actions'][number]['spec']['id']> =
  Extract<Contribution['actions'][number], { spec: { id: Id } }>;
// The menu reuses its read Origin type in writes. Keep checking the value type of its optional
// mask flag while the write parser continues to reject that flag when sent.
type WithMenuOrigin<Input extends { origin?: unknown }> = Input & {
  origin?: (NonNullable<Input['origin']> & { restricted?: true }) | null | undefined;
};

it('the menu can consume the closed response shapes for every item read', () => {
  type Items = Read<ReadById<'improvement.items'>>;
  type Detail = Read<ReadById<'improvement.itemDetail'>>;
  type Events = Read<ReadById<'improvement.itemEvents'>>;
  expectTypeOf<Items>().toExtend<ClosedWire<Data<typeof menu.itemsEndpoint>, Items>>();
  expectTypeOf<Detail>().toExtend<ClosedWire<Data<typeof menu.detailEndpoint>, Detail>>();
  expectTypeOf<Events>().toExtend<ClosedWire<Data<typeof menu.eventsEndpoint>, Events>>();
});

it('the menu can consume the closed receipt shapes for every item action', () => {
  type Create = Write<WriteById<'improvement.itemCreate'>>;
  type Update = Write<WriteById<'improvement.itemUpdate'>>;
  type Status = Write<WriteById<'improvement.itemSetStatus'>>;
  type Reopen = Write<WriteById<'improvement.itemReopen'>>;
  type Assign = Write<WriteById<'improvement.itemAssign'>>;
  type Link = Write<WriteById<'improvement.itemLinkQuest'>>;
  expectTypeOf<Create>().toExtend<ClosedWire<Data<typeof menu.itemCreate>, Create>>();
  expectTypeOf<Update>().toExtend<ClosedWire<Data<typeof menu.itemUpdate>, Update>>();
  expectTypeOf<Status>().toExtend<ClosedWire<Data<typeof menu.itemSetStatus>, Status>>();
  expectTypeOf<Reopen>().toExtend<ClosedWire<Data<typeof menu.itemReopen>, Reopen>>();
  expectTypeOf<Assign>().toExtend<ClosedWire<Data<typeof menu.itemAssign>, Assign>>();
  expectTypeOf<Link>().toExtend<ClosedWire<Data<typeof menu.itemLinkQuest>, Link>>();
});

it('the registered input contracts admit the menu wire value types', () => {
  type List = Params<typeof menu.itemsEndpoint>;
  type ListWire = Wire<ReadById<'improvement.items'>>;
  type CatalogFilter = NonNullable<ListWire['filters']>[number];
  // The SDK table type also represents operators for column kinds this menu does not use.
  type MenuCatalogFilter = Extract<NonNullable<List['filters']>[number], { op: EnumOp }>;
  type Create = Input<typeof menu.itemCreate>;
  type Update = Input<typeof menu.itemUpdate>;
  type Status = Input<typeof menu.itemSetStatus>;
  expectTypeOf<MenuCatalogFilter>().toEqualTypeOf<CatalogFilter>();
  expectTypeOf<Omit<List, 'filters'>>().toExtend<Omit<ListWire, 'filters'>>();
  expectTypeOf<Params<typeof menu.detailEndpoint>>().toExtend<Wire<ReadById<'improvement.itemDetail'>>>();
  expectTypeOf<Params<typeof menu.eventsEndpoint>>().toExtend<Wire<ReadById<'improvement.itemEvents'>>>();
  expectTypeOf<Create>().toExtend<ClosedWire<WithMenuOrigin<Wire<WriteById<'improvement.itemCreate'>>>, Create>>();
  expectTypeOf<Update>().toExtend<ClosedWire<WithMenuOrigin<Wire<WriteById<'improvement.itemUpdate'>>>, Update>>();
  expectTypeOf<Status>().toExtend<ClosedWire<Wire<WriteById<'improvement.itemSetStatus'>>, Status>>();
  expectTypeOf<Input<typeof menu.itemReopen>>().toExtend<Wire<WriteById<'improvement.itemReopen'>>>();
  expectTypeOf<Input<typeof menu.itemAssign>>().toExtend<Wire<WriteById<'improvement.itemAssign'>>>();
  expectTypeOf<Input<typeof menu.itemLinkQuest>>().toExtend<Wire<WriteById<'improvement.itemLinkQuest'>>>();
});

it('the registered allow-lists have exactly the declared menu keys', () => {
  type ParamsById<Id extends Contribution['endpoints'][number]['spec']['id']> = ReadById<Id>['spec']['paramKeys'][number];
  type InputById<Id extends Contribution['actions'][number]['spec']['id']> = WriteById<Id>['spec']['inputKeys'][number];

  expectTypeOf<ParamsById<'improvement.items'>>().toEqualTypeOf<keyof typeof menu.itemsEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'improvement.itemDetail'>>().toEqualTypeOf<keyof typeof menu.detailEndpoint.paramKeys>();
  expectTypeOf<ParamsById<'improvement.itemEvents'>>().toEqualTypeOf<keyof typeof menu.eventsEndpoint.paramKeys>();
  expectTypeOf<InputById<'improvement.itemCreate'>>().toEqualTypeOf<keyof typeof menu.itemCreate.inputKeys>();
  expectTypeOf<InputById<'improvement.itemUpdate'>>().toEqualTypeOf<keyof typeof menu.itemUpdate.inputKeys>();
  expectTypeOf<InputById<'improvement.itemSetStatus'>>().toEqualTypeOf<keyof typeof menu.itemSetStatus.inputKeys>();
  expectTypeOf<InputById<'improvement.itemReopen'>>().toEqualTypeOf<keyof typeof menu.itemReopen.inputKeys>();
  expectTypeOf<InputById<'improvement.itemAssign'>>().toEqualTypeOf<keyof typeof menu.itemAssign.inputKeys>();
  expectTypeOf<InputById<'improvement.itemLinkQuest'>>().toEqualTypeOf<keyof typeof menu.itemLinkQuest.inputKeys>();
});

const registry = createMenuDispatchRegistry([
  improvementItemsContribution({ db: {} as never, checkService: {} as never, notify: {} as never }),
]);

const ITEM_ID = '33333333-3333-4333-8333-333333333333';
const ORIGIN = { menuId: 'analysis', context: {} };
const itemReads = [
  [menu.itemsEndpoint, { page: 1, pageSize: 5, sorting: [] }],
  [menu.detailEndpoint, { itemNo: 'IM-12' }],
  [menu.eventsEndpoint, { itemId: ITEM_ID, page: 1, pageSize: 5, order: 'asc' }],
] as const;

it('the registry has every item read and write represented in the menu drift check', () => {
  expect([...registry.endpointIds].sort()).toEqual(itemReads.map(([spec]) => spec.id).sort());
  expect([...registry.actionIds].sort()).toEqual(menu.actionSpecs.map(spec => spec.id).sort());
});

it.each(itemReads.map(([spec, input]) => ({ id: spec.id, spec, input })))(
  'the registered read $id uses the menu keys and accepts its input', ({ spec, input }) => {
    const declaration = defined(registry.endpoint(spec.id), spec.id);
    expect([...declaration.spec.paramKeys].sort()).toEqual(Object.keys(spec.paramKeys).sort());
    expect(declaration.validate(input)).toEqual({ ok: true });
  },
);

type RequiredKeys<Input> = {
  [Key in keyof Input]-?: Record<never, never> extends Pick<Input, Key> ? never : Key;
}[keyof Input];

const requiredListInput = {};
const requiredHistoryInput = { itemId: ITEM_ID };
expectTypeOf<keyof typeof requiredListInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'improvement.items'>>>>();
expectTypeOf<RequiredKeys<Wire<ReadById<'improvement.itemDetail'>>>>().toBeNever();
expectTypeOf<keyof typeof requiredHistoryInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'improvement.itemEvents'>>>>();

it.each([
  { id: menu.itemsEndpoint.id, input: requiredListInput },
  { id: menu.detailEndpoint.id, input: { itemId: ITEM_ID } },
  { id: menu.detailEndpoint.id, input: { itemNo: 'IM-12' } },
  { id: menu.eventsEndpoint.id, input: requiredHistoryInput },
])('the registered read $id accepts $input with defaults', ({ id, input }) => {
  expect(defined(registry.endpoint(id), id).validate(input)).toEqual({ ok: true });
});

it.each([
  { id: menu.detailEndpoint.id, message: 'give exactly one of itemId or itemNo' },
  { id: menu.eventsEndpoint.id, message: 'itemId must be a uuid string' },
])('the registered read $id refuses missing selectors', ({ id, message }) => {
  expect(defined(registry.endpoint(id), id).validate({})).toEqual({ ok: false, message });
});

const itemWrites = [
  [menu.itemCreate, { problem: 'p', origin: ORIGIN }, { problem: 42, origin: ORIGIN }, 'problem'],
  [menu.itemUpdate, { itemId: ITEM_ID, action: 'a' }, { itemId: ITEM_ID, action: 42 }, 'action'],
  [menu.itemSetStatus, { itemId: ITEM_ID, status: 'done' }, { itemId: ITEM_ID, status: 'bad' }, 'status'],
  [menu.itemReopen, { itemId: ITEM_ID, reason: 'r' }, { itemId: ITEM_ID, reason: 42 }, 'reason'],
  [menu.itemAssign, { itemId: ITEM_ID, assigneeId: null }, { itemId: ITEM_ID, assigneeId: 42 }, 'assigneeId'],
  [menu.itemLinkQuest, { itemId: ITEM_ID, questId: 'Q', questTitle: 'Quest' }, { itemId: ITEM_ID, questId: 42, questTitle: 'Quest' }, 'questId'],
] as const;

it.each(itemWrites.map(([spec, input, invalid, field]) => ({ id: spec.id, spec, input, invalid, field })))(
  'the registered action $id uses the menu keys and validates its own fields', ({ spec, input, invalid, field }) => {
    const declaration = defined(registry.action(spec.id), spec.id);
    expect([...declaration.spec.inputKeys].sort()).toEqual(Object.keys(spec.inputKeys).sort());
    expect(declaration.validate(input)).toEqual([]);
    expect(declaration.validate(invalid).map(error => error.path)).toContainEqual([field]);
  },
);
