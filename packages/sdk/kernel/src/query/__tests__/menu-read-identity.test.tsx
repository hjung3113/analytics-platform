import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useLayoutEffect, type ContextType } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, emptyGlobal, groupId, spaceId } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useQueryEngine, useScopeValidationId } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';
import { LentPanelQueryContext } from '../lent-panel-context';
import { useIsolatedMenuRead, useMenuQuery } from '../query';

type Reader = 'menu' | 'isolated';
type Params = { reader: Reader };
type Lent = ContextType<typeof LentPanelQueryContext>;

const scoped = defineEndpoint<Params, string>({
  id: 'fixture.identity', menuId: 'home', paramKeys: { reader: true }, permission: 'platform:view',
  requiresScope: true, context: { line: 'apply' }, kinds: ['collection'], mergeTimeDomain: false,
});
const unscoped = { ...scoped, id: 'fixture.unscoped', requiresScope: false };
const label = { ko: '홈', en: 'Home' };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: false,
    context: {
      time: 'unsupported', roomNames: 'apply', line: 'apply', prcGroup: 'unsupported', condition: 'unsupported',
      selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
    },
    pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const generation = ['reader', 0, 0] as const;

function lentPanel(instanceId: string): NonNullable<Lent> {
  return {
    instanceId, context: emptyGlobal, signal: new AbortController().signal, current: () => true,
    source: {
      id: 'list', title: label, grain: 'row', menuId: 'home', permissions: ['platform:view'],
      queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [scoped], disabledReason: () => undefined,
    },
  };
}

async function mount({ spec = scoped, lent = null }: { spec?: typeof scoped; lent?: Lent } = {}) {
  const sent: Record<Reader, number> = { menu: 0, isolated: 0 };
  const session = testSession(['platform:view']);
  const adapter = testAdapter({
    session: () => session,
    validateScope: async () => ({ status: 'valid', grantedRooms: [] }),
    menuQuery: async request => {
      const { reader } = request.params as Params;
      sent[reader] += 1;
      return { outcome: 'ok', data: `${reader} ${sent[reader]}` as never, assessments: [{ kind: 'collection', state: 'clear' }], trust: null, correlationId: 'ok' };
    },
  });
  let latest!: {
    platform: ReturnType<typeof useHostPlatform>;
    engine: ReturnType<typeof useQueryEngine>;
    validationId: number | null;
    shown: Record<Reader, string>;
  };
  /** Every committed pair of shown answers, so a frame that still shows the earlier answer is caught. */
  const frames: Record<Reader, string>[] = [];
  function Probe() {
    const platform = useHostPlatform();
    const engine = useQueryEngine();
    const validationId = useScopeValidationId();
    // keepPrevious compares the identity itself, so an identity change must hide the answer here too.
    const menu = useMenuQuery(spec, { reader: 'menu' }, { keepPrevious: true });
    const isolated = useIsolatedMenuRead(spec, { reader: 'isolated' }, generation, true);
    useLayoutEffect(() => {
      latest = { platform, engine, validationId, shown: { menu: menu.response?.data ?? menu.status, isolated: isolated.response?.data ?? isolated.status } };
      frames.push(latest.shown);
    });
    return null;
  }
  const tree = (value: Lent) => (
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <LentPanelQueryContext.Provider value={value}><Probe /></LentPanelQueryContext.Provider>
      </PlatformProvider>
    </I18nProvider>
  );
  const view = render(tree(lent));
  await waitFor(() => expect(latest.shown).toEqual({ menu: 'menu 1', isolated: 'isolated 1' }));
  const key = (kind: string) => {
    const active = latest.engine.client.getQueryCache().findAll({ queryKey: [kind], type: 'active' });
    expect(active).toHaveLength(1);
    return active[0]?.queryKey;
  };
  return {
    sent,
    frames,
    latest: () => latest,
    keys: () => ({ menu: key('menu'), isolated: key('menu-isolated') }),
    lend: (value: Lent) => view.rerender(tree(value)),
  };
}

type Fixture = Awaited<ReturnType<typeof mount>>;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&line=L1');
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('the identity useMenuQuery and useIsolatedMenuRead share (#3676)', () => {
  it.each([
    { name: 'a Scope endpoint', spec: scoped, lent: null, instanceId: null },
    { name: 'a lent panel', spec: scoped, lent: lentPanel('panel-a'), instanceId: 'panel-a' },
    { name: 'an endpoint without Scope', spec: unscoped, lent: null, instanceId: null },
  ])('keys $name by endpoint, projected Context, lent instance and Scope validation, in that order', async ({ spec, lent, instanceId }) => {
    const f = await mount({ spec, lent });
    const { engine: { gen }, validationId } = f.latest();
    expect(validationId).not.toBeNull();
    const { menu, isolated } = f.keys();
    const identity = [spec.id, menu?.[3], instanceId, spec.requiresScope ? validationId : null];
    expect(menu?.[3]).toHaveProperty('lineNames');
    expect(menu).toEqual(['menu', gen, ...identity, { reader: 'menu' }, false]);
    expect(isolated).toEqual(['menu-isolated', gen, generation, ...identity, { reader: 'isolated' }, false]);
  });

  it('a chosen custom group puts the Scope validation into both keys of an endpoint without Scope', async () => {
    const f = await mount({ spec: { ...unscoped, context: { condition: 'apply', selection: 'apply' } } });
    const validation = () => ({ menu: f.keys().menu?.[5], isolated: f.keys().isolated?.[6] });
    expect(validation()).toEqual({ menu: null, isolated: null });
    await act(async () => f.latest().platform.setGlobal({ condition: { customGroup: ['g1'] } }));
    const { validationId } = f.latest();
    expect(validationId).not.toBeNull();
    expect(validation()).toEqual({ menu: validationId, isolated: validationId });
  });

  it.each([
    { part: 'Scope validation', index: 3, lent: null, change: (f: Fixture) => act(async () => f.latest().platform.retryScope()) },
    { part: 'lent instance', index: 2, lent: lentPanel('panel-a'), change: async (f: Fixture) => f.lend(lentPanel('panel-b')) },
    { part: 'projected Context', index: 1, lent: null, change: (f: Fixture) => act(async () => f.latest().platform.setGlobal({ lineNames: ['L2'] })) },
  ])('a $part change hides both answers and reads each again', async ({ index, lent, change }) => {
    const f = await mount({ lent });
    const before = f.keys();
    f.frames.length = 0;
    await change(f);
    await waitFor(() => expect(f.latest().shown).toEqual({ menu: 'menu 2', isolated: 'isolated 2' }));
    expect(f.sent).toEqual({ menu: 2, isolated: 2 });
    // The first frame after the change already hides both earlier answers.
    expect(f.frames[0]).toEqual({ menu: 'loading', isolated: 'loading' });
    // Only that part of the key moved, in both.
    const after = f.keys();
    const moved = (reader: Reader) => after[reader]?.flatMap((part, at) => JSON.stringify(part) === JSON.stringify(before[reader]?.[at]) ? [] : [at]);
    expect(moved('menu')).toEqual([2 + index]);
    expect(moved('isolated')).toEqual([3 + index]);
  });

  it('a Context key the endpoint does not apply leaves both answers and sends nothing', async () => {
    const f = await mount();
    const before = f.keys();
    f.frames.length = 0;
    await act(async () => f.latest().platform.setGlobal({ roomNames: ['ETCH'] }));
    expect(f.latest().platform.global.roomNames).toEqual(['ETCH']);
    expect(f.sent).toEqual({ menu: 1, isolated: 1 });
    expect(f.keys()).toEqual(before);
    expect(f.frames.every(shown => shown.menu === 'menu 1' && shown.isolated === 'isolated 1')).toBe(true);
  });
});
