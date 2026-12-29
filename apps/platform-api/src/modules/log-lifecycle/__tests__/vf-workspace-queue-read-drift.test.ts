import type { VfReadDecisionClass } from '@ap/feature-shared';
import { expect, expectTypeOf, it } from 'vitest';

import type { vfDefects } from '../../../../../../menus/log-dev/log-cross/src/endpoints.js';
import type { vfMyQueue } from '../../../../../../menus/log-dev/log-my-work/src/endpoints.js';
import { hasTypedHandler, type WireDrift } from '../../menu-dispatch/types.js';
import type { LogLifecycleContributionDeps } from '../deps.js';
import { buildLogLifecycleContribution, logLifecycleContribution } from '../index.js';

type Declaration = ReturnType<typeof buildLogLifecycleContribution>['endpoints'][number];
type QueueId = 'logLifecycle.vfDefects' | 'logLifecycle.vfMyQueue';
type Reply<Id extends QueueId> =
  Awaited<ReturnType<Extract<Declaration, { spec: { id: Id } }>['handle']>>;
type Success<Id extends QueueId> = Extract<Reply<Id>, { outcome: 'ok' }>['data'];
type EmptyPage = { rows: []; nextCursor: null; total: 0 };
type EmptyDefects = EmptyPage & { modelCounts: []; reconfirm: EmptyPage & { closedTotal: 0 } };
type Failure = {
  outcome: 'error';
  data: null;
  message: 'invalid VF queue params' | 'cursor_invalid';
};
type MenuData<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];

type DefectsMenuData = MenuData<typeof vfDefects>;
type ConfirmedRow = DefectsMenuData['rows'][number];
type ReconfirmPage = DefectsMenuData['reconfirm'];
type ReconfirmRow = ReconfirmPage['rows'][number];
type WorkspaceRow<Row extends { itemKind: string; reviewState: string }> = Omit<Row, 'itemKind' | 'reviewState'> & {
  itemKind: Row['itemKind'] & ('single' | 'group');
  reviewState: Row['reviewState'] & ('decidable' | 'hold');
};
type DefectsWire = Omit<DefectsMenuData, 'rows' | 'reconfirm'> & {
  rows: WorkspaceRow<ConfirmedRow>[];
  reconfirm: Omit<ReconfirmPage, 'rows'> & {
    rows: WorkspaceRow<ReconfirmRow>[];
  };
};

type MyQueueMenuData = MenuData<typeof vfMyQueue>;
type PendingRow = MyQueueMenuData['rows'][number];
// Pending page keys and counts share a SQL set. A visible queue row has a count.
type MyQueueProjection = Omit<MyQueueMenuData, 'rows'> & {
  rows: WorkspaceRow<PendingRow>[];
};

it('checks both defect lists and their empty pages against the menu facade and existing wire fields', () => {
  type Data = Success<'logLifecycle.vfDefects'>;
  expectTypeOf<ConfirmedRow['confirmation']['classification']>().toEqualTypeOf<VfReadDecisionClass>();
  expectTypeOf<EmptyDefects>().toExtend<Data>();
  expectTypeOf<WireDrift<DefectsWire, Data>>().toBeNever();
  expectTypeOf<WireDrift<Data, DefectsWire>>().toBeNever();
});

it('checks pending rows, their empty page and count lookup against the personal queue facade', () => {
  type Data = Success<'logLifecycle.vfMyQueue'>;
  expectTypeOf<Data['rows'][number]['roundPendingCount']>().toEqualTypeOf<number>();
  expectTypeOf<EmptyPage>().toExtend<Data>();
  expectTypeOf<WireDrift<MyQueueProjection, Data>>().toBeNever();
  expectTypeOf<WireDrift<Data, MyQueueProjection>>().toBeNever();
});

it.each(['logLifecycle.vfDefects', 'logLifecycle.vfMyQueue'] as const)(
  'registers the typed handler for %s',
  id => {
    expect(logLifecycleContribution).toBe(buildLogLifecycleContribution);
    // Building the declarations does not invoke their dependencies.
    const { endpoints } = buildLogLifecycleContribution({} as LogLifecycleContributionDeps);
    const registered = endpoints.filter(endpoint => endpoint.spec.id === id);
    expect(registered.map(hasTypedHandler)).toEqual([true]);
  },
);

it('retains the exact refusals on both registered handlers', () => {
  expectTypeOf<Exclude<Reply<'logLifecycle.vfDefects'>, { outcome: 'ok' }>>().toExtend<Failure>();
  expectTypeOf<Failure>().toExtend<Exclude<Reply<'logLifecycle.vfDefects'>, { outcome: 'ok' }>>();
  expectTypeOf<Exclude<Reply<'logLifecycle.vfMyQueue'>, { outcome: 'ok' }>>().toExtend<Failure>();
  expectTypeOf<Failure>().toExtend<Exclude<Reply<'logLifecycle.vfMyQueue'>, { outcome: 'ok' }>>();
});
