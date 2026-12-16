import type { knowledgeSearchResponseSchema, knowledgeSearchSuggestResponseSchema } from '@ap/contract-schemas';
import { expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod/v4';

import { searchEndpoint, searchSuggestEndpoint } from '../../../../../../menus/log-dev/log-knowledge/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/index.js';
import { hasTypedHandler, type WireDrift } from '../../menu-dispatch/types.js';
import { buildLogKnowledgeContribution } from '../catalog-endpoints.js';

const contribution = buildLogKnowledgeContribution({ db: {} as never, checkService: {} as never });
const registry = createMenuDispatchRegistry([contribution]);

type Reply<Declaration extends { handle: (...args: never[]) => unknown }, Id extends string> =
  Awaited<ReturnType<Extract<Declaration, { spec: { id: Id } }>['handle']>>;
type Read<Id extends string> = Reply<typeof contribution.endpoints[number], Id>;
type Action<Id extends string> = Reply<typeof contribution.actions[number], Id>;
type MenuData<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type Ok<Data> = { outcome: 'ok'; data: Data };
type Refusal = { outcome: 'error'; data: null; message: string };
type Drift<Expected, Actual> = WireDrift<Expected, Actual> | WireDrift<Actual, Expected>;

it('keeps search success and refusal aligned with the menu DTO and wire schema', () => {
  type Data = MenuData<typeof searchEndpoint>;
  type Registered = Read<'logKnowledge.search'>;
  expectTypeOf<Drift<Ok<Data> | Refusal, Registered>>().toBeNever();
  expectTypeOf<Drift<Ok<z.output<typeof knowledgeSearchResponseSchema>> | Refusal, Registered>>().toBeNever();
});

it('keeps suggestion success and refusal aligned with the menu DTO and wire schema', () => {
  type Data = MenuData<typeof searchSuggestEndpoint>;
  type Registered = Read<'logKnowledge.searchSuggest'>;
  expectTypeOf<Drift<Ok<Data> | Refusal, Registered>>().toBeNever();
  expectTypeOf<Drift<Ok<z.output<typeof knowledgeSearchSuggestResponseSchema>> | Refusal, Registered>>().toBeNever();
});

it('keeps the registered index status aligned with the operations API', () => {
  type Status = {
    outbox: { pending: number; running: number; failed: number; dead: number };
    lagSeconds: number | null;
    backfill:
      | { state: 'running' | 'done'; generation: number; done: number; total: number }
      | { state: 'none'; generation: null; done: number; total: number };
    generation: { active: number; building: number | null; previous: number | null };
  };
  expectTypeOf<Drift<Ok<Status>, Read<'logKnowledge.searchIndexStatus'>>>().toBeNever();
});

it('keeps the registered index requeue receipt aligned with the operations API', () => {
  expectTypeOf<Drift<{ data: { requeued: number }; version: null }, Action<'logKnowledge.searchIndexRequeue'>>>().toBeNever();
});

it.each([searchEndpoint.id, searchSuggestEndpoint.id, 'logKnowledge.searchIndexStatus'])('marks the registered %s handler', (id) => {
  expect(hasTypedHandler(defined(registry.endpoint(id), id))).toBe(true);
});

it('marks the registered index requeue handler', () => {
  const id = 'logKnowledge.searchIndexRequeue';
  expect(hasTypedHandler(defined(registry.action(id), id))).toBe(true);
});
