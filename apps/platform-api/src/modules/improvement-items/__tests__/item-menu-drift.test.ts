import { expectTypeOf, it } from 'vitest';

import type * as menu from '../../../../../../platform/improvement-items/src/endpoints.js';
import type { z } from 'zod';
import type { ITEM_INPUT_SCHEMAS } from '../domain/item-input.js';
import type { DETAIL_PARAM_KEYS, EVENT_PARAM_KEYS, LIST_PARAM_KEYS } from '../domain/item-params.js';
import type { itemActions } from '../item-actions.js';
import type { itemEndpoints } from '../item-endpoints.js';

type Data<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type Read<Declaration extends { handle: (...args: never[]) => Promise<{ data: unknown }> }> =
  Extract<Awaited<ReturnType<Declaration['handle']>>, { outcome: 'ok' }>['data'];
type Write<Declaration extends { handle: (...args: never[]) => Promise<{ data: unknown }> }> =
  Awaited<ReturnType<Declaration['handle']>>['data'];

it('the menu can consume every item read response', () => {
  type Reads = ReturnType<typeof itemEndpoints>;
  expectTypeOf<Read<Reads[0]>>().toExtend<Data<typeof menu.itemsEndpoint>>();
  expectTypeOf<Read<Reads[1]>>().toExtend<Data<typeof menu.detailEndpoint>>();
  expectTypeOf<Read<Reads[2]>>().toExtend<Data<typeof menu.eventsEndpoint>>();
});

it('the menu can consume every item action receipt', () => {
  type Writes = ReturnType<typeof itemActions>;
  expectTypeOf<Write<Writes[0]>>().toExtend<Data<typeof menu.itemCreate>>();
  expectTypeOf<Write<Writes[1]>>().toExtend<Data<typeof menu.itemUpdate>>();
  expectTypeOf<Write<Writes[2]>>().toExtend<Data<typeof menu.itemSetStatus>>();
  expectTypeOf<Write<Writes[3]>>().toExtend<Data<typeof menu.itemReopen>>();
  expectTypeOf<Write<Writes[4]>>().toExtend<Data<typeof menu.itemAssign>>();
  expectTypeOf<Write<Writes[5]>>().toExtend<Data<typeof menu.itemLinkQuest>>();
});

it('the server and menu admit the same input keys', () => {
  type ActionInputs = typeof ITEM_INPUT_SCHEMAS;
  expectTypeOf<(typeof LIST_PARAM_KEYS)[number]>().toEqualTypeOf<keyof typeof menu.itemsEndpoint.paramKeys>();
  expectTypeOf<(typeof DETAIL_PARAM_KEYS)[number]>().toEqualTypeOf<keyof typeof menu.detailEndpoint.paramKeys>();
  expectTypeOf<(typeof EVENT_PARAM_KEYS)[number]>().toEqualTypeOf<keyof typeof menu.eventsEndpoint.paramKeys>();
  expectTypeOf<keyof z.input<ActionInputs['itemCreate']>>().toEqualTypeOf<keyof typeof menu.itemCreate.inputKeys>();
  expectTypeOf<keyof z.input<ActionInputs['itemUpdate']>>().toEqualTypeOf<keyof typeof menu.itemUpdate.inputKeys>();
  expectTypeOf<keyof z.input<ActionInputs['itemSetStatus']>>().toEqualTypeOf<keyof typeof menu.itemSetStatus.inputKeys>();
  expectTypeOf<keyof z.input<ActionInputs['itemReopen']>>().toEqualTypeOf<keyof typeof menu.itemReopen.inputKeys>();
  expectTypeOf<keyof z.input<ActionInputs['itemAssign']>>().toEqualTypeOf<keyof typeof menu.itemAssign.inputKeys>();
  expectTypeOf<keyof z.input<ActionInputs['itemLinkQuest']>>().toEqualTypeOf<keyof typeof menu.itemLinkQuest.inputKeys>();
});
