import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { Suspense, use, type ComponentProps, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { HostPlatform, LinkOptions, LinkResolution, ObjectLink, ObjectLinkOptions, ObjectSelectionLink, SelectionLinkResolution } from '../platform';
import { I18nProvider } from '../../i18n';
import { PlatformLink, PlatformProvider, useHostPlatform, useLeaveRequest, useUnsavedGuard } from '../platform';
import { createRegistry } from '../../registry/registry';
import { useAnalysisSelectionChips, useAnalysisSelectionInputs } from '../../context/analysisSelection';
import { createBasePathLocation } from '../../context/location';
import { NAVIGATION_URL_MAX_LENGTH } from '../../context/shareLink';
import { writeSpaceLast } from '../preferences';
import { memoryStorage, noContext, testAdapter, testScreen, testSession, testSpace } from '../../testing';
import { at } from '../../test-support';
import { carrySetId, groupId, spaceId, type Permission, menuPermission, type Session, type SpaceDef } from '@ap/contracts';

const noFeatures = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, group: 'equipment' | 'admin' | 'overview', path: string, permission: Permission, pageKeys: string[]) => ({
  id, group: groupId(group), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission, requiresScope: false, context: noContext, pageType: 'analysis' as const, query: { mode: 'live' as const }, features: noFeatures, pageKeys,
});

const spaces: SpaceDef[] = [
  testSpace({ homeMenuId: 'source' }),
  testSpace({ id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations console' }, permission: 'console:access', homeMenuId: 'ops-home' }),
];
const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  spaces,
  groups: [
    { id: groupId('equipment'), label: { ko: '설비관리', en: 'Equipment' }, icon: House, space: spaceId('mars') },
    { id: groupId('admin'), label: { ko: '관리·감사', en: 'Administration' }, icon: House, space: spaceId('operations') },
  ],
  menus: [
    { ...entry('source', 'equipment', '/source', 'platform:view', []), primary: true },
    entry('analysis', 'equipment', '/analysis', menuPermission('analytics:view'), ['tab']),
    { ...entry('ops-home', 'admin', '/ops', 'console:access', []), primary: true },
    // Weaker menu permission than its space's gate: only the space entry can deny it.
    entry('ops-child', 'admin', '/ops/child', 'platform:view', []),
  ],
});

const overviewGroup = { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: null };
const URL_MEM = '/source?v=1&scopeId=MEM&roomNames=PHOTO&selectedEquipmentIds=E1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
const URL_FULL = URL_MEM + '&equipmentGroup=' + encodeURIComponent('{"axis":"team","id":"TEAM1"}') + '&lineNames=L1&prcGroups=P1&lotIds=L1&recipeIds=R1&ppid=P1';
const SITE_BOUND = ['lineNames', 'prcGroups', 'roomNames', 'equipmentGroup', 'selectedEquipmentIds', 'lotIds', 'recipeIds', 'ppid'];
const ANALYST: Session['user']['permissions'] = ['platform:view', 'analytics:view'];
const VIEWER: Session['user']['permissions'] = ['platform:view'];

function fixture(permissions: Session['user']['permissions']) {
  // One stable snapshot object: useSyncExternalStore compares by identity on every render.
  const session = testSession(permissions);
  const adapter = testAdapter({ session: () => session });
  return adapter;
}


let captured: ((id: string, options?: LinkOptions) => LinkResolution) | null = null;
function Probe() {
  const { resolveLink } = useHostPlatform();
  captured = resolveLink;
  return <p data-testid="ready">ready</p>;
}
function resolve(url: string, permissions: Session['user']['permissions'], menuId: string, options?: LinkOptions): LinkResolution {
  window.history.replaceState(null, '', url);
  render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(permissions)} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
  screen.getByTestId('ready');
  return captured!(menuId, options);
}
const query = (href: string | null) => {
  if (href === null) throw new Error('expected a destination href');
  return new URLSearchParams(href.slice(href.indexOf('?') + 1));
};

afterEach(() => { cleanup(); captured = null; vi.unstubAllGlobals(); });

describe('resolveLink (06 §22, issue #102)', () => {
  it('says whether the user may open the destination: menu permission and space entry', () => {
    expect(resolve(URL_MEM, ANALYST, 'analysis').allowed).toBe(true);
    cleanup();
    expect(resolve(URL_MEM, VIEWER, 'analysis').allowed).toBe(false);
    cleanup();
    // ops-child needs only platform:view, but its space needs console:access.
    expect(resolve(URL_MEM, VIEWER, 'ops-child').allowed).toBe(false);
    cleanup();
    expect(resolve(URL_MEM, [...VIEWER, 'console:access'], 'ops-child').allowed).toBe(true);
  });

  it('applies the site boundary: a different scopeId drops every carried site-bound set, explicit ones for the destination stay', () => {
    expect(SITE_BOUND.every(k => query(URL_FULL).has(k))).toBe(true);
    const cleared = query(resolve(URL_FULL, ANALYST, 'analysis', { global: { scopeId: 'FDRY' } }).href);
    expect(cleared.get('scopeId')).toBe('FDRY');
    for (const key of SITE_BOUND) expect(cleared.has(key), key).toBe(false);
    expect(cleared.get('from')).toBe('2026-09-25T09:00:00');
    cleanup();
    const explicit = query(resolve(URL_FULL, ANALYST, 'analysis', { global: { scopeId: 'FDRY', selection: ['FDRY-1'], lotIds: ['FDRY-L'], ppid: 'FDRY-P' } }).href);
    expect(explicit.get('selectedEquipmentIds')).toBe('FDRY-1');
    expect(explicit.get('lotIds')).toBe('FDRY-L');
    expect(explicit.get('ppid')).toBe('FDRY-P');
    for (const key of ['lineNames', 'prcGroups', 'roomNames', 'equipmentGroup', 'recipeIds']) expect(explicit.has(key), key).toBe(false);
    cleanup();
    const toNone = query(resolve(URL_FULL, ANALYST, 'analysis', { global: { scopeId: null } }).href);
    for (const key of SITE_BOUND) expect(toNone.has(key), key).toBe(false);
  });

  it('keeps every carried set when the scope is unchanged or not mentioned', () => {
    const same = query(resolve(URL_FULL, ANALYST, 'analysis', { global: { scopeId: 'MEM' } }).href);
    for (const key of SITE_BOUND) expect(same.has(key), key).toBe(true);
    cleanup();
    const unmentioned = query(resolve(URL_FULL, ANALYST, 'analysis').href);
    for (const key of SITE_BOUND) expect(unmentioned.has(key), key).toBe(true);
  });

  it('reports the page keys the destination does not register instead of dropping them silently', () => {
    const link = resolve(URL_MEM, ANALYST, 'analysis', { page: { tab: 'a', nope: 'b' } });
    expect(link.droppedPageKeys).toEqual(['nope']);
    expect(query(link.href).get('tab')).toBe('a');
    expect(query(link.href).has('nope')).toBe(false);
  });
});


describe('cross-menu analysis selection carry (#2735)', () => {
  const equipment = { dimension: 'equipment', shape: 'set' } as const;
  const interval = { dimension: 'time', shape: 'range' } as const;
  const output = (key: string, selection: typeof equipment | typeof interval) => ({ key, action: 'brush', selection });
  const location = createBasePathLocation('/deployment/' + '한'.repeat(20));
  const source = '/mars/selection-source?v=1&picked=E%26A&picked=E2';
  const target = { ...entry('inbound', 'equipment', '/inbound', 'platform:view', ['received', 'window', 'object', 'returnTo', 'pad']),
    repeatedPageKeys: ['received'], contextResetKeys: ['received', 'window'],
    analysisSelectionInbound: [{ key: 'window', ...interval }, { key: 'received', ...equipment }],
    panels: [{ id: 'reader', title: { ko: '수신', en: 'Reader' }, grain: 'daily', endpoints: [],
      queryInputs: { page: [{ key: 'received', selection: 'filter' as const }] }, displayInputs: {}, outputs: [] }],
    opensObject: { equipment: { pageKey: 'object' } } };
  const carryRegistry = createRegistry({ permissions: [menuPermission('analytics:view')], spaces, groups: registry.groups,
    menus: [...registry.menus, target, {
      ...entry('wrong-shape', 'equipment', '/wrong-shape', 'platform:view', ['received']),
      repeatedPageKeys: ['received'], contextResetKeys: ['received'],
      analysisSelectionInbound: [{ key: 'received', dimension: interval.dimension, shape: 'set' }],
    }, {
      ...entry('wrong-dimension', 'equipment', '/wrong-dimension', 'platform:view', ['received']),
      repeatedPageKeys: ['received'], contextResetKeys: ['received'],
      analysisSelectionInbound: [{ key: 'received', dimension: 'lot', shape: 'set' }],
    }, {
      ...entry('selection-source', 'equipment', '/selection-source', 'platform:view', ['picked', 'other', 'period', 'private']),
      repeatedPageKeys: ['picked', 'other'], contextResetKeys: ['picked', 'other', 'period'],
      panels: [{ id: 'chart', title: target.label, grain: 'daily', queryInputs: {}, displayInputs: {}, endpoints: [],
        outputs: [output('picked', equipment), output('other', equipment), output('period', interval)] }],
    }] });

  function mount(url = source, testRegistry = carryRegistry): HostPlatform {
    let platform!: HostPlatform;
    function Capture() {
      platform = useHostPlatform();
      return null;
    }
    window.history.replaceState(null, '', location.href(url));
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(ANALYST)} registry={testRegistry} location={location}><Capture /></PlatformProvider></I18nProvider>);
    return platform;
  }

  it('omits selections and drop metadata by default', () => {
    const link = mount().resolveLink('inbound');
    expect(query(link.href).has('received')).toBe(false);
    expect(link).not.toHaveProperty('droppedSelections');
  });

  it('carries only the matching selection under the target key', () => {
    const link = mount(source + '&private=keep&extra=keep&selectedEquipmentIds=E0').resolveSelectionLink('inbound');
    const q = query(link.href);
    expect([...q]).toEqual([['v', '1'], ['selectedEquipmentIds', 'E0'], ['received', 'E&A'], ['received', 'E2']]);
    expect(link).toMatchObject({ droppedSelections: [] });
  });

  it('applies a carried filter on arrival without a local writer', () => {
    const link = mount().resolveSelectionLink('inbound');
    if (link.kind !== 'link') throw new Error('expected a carried link');
    cleanup();
    window.history.replaceState(null, '', location.href(link.href));

    const adapter = fixture(ANALYST);
    function Arrival({ children }: { children: ReactNode }) {
      return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={carryRegistry} location={location}>{children}</PlatformProvider></I18nProvider>;
    }
    const { result } = renderHook(() => ({
      inputs: useAnalysisSelectionInputs('reader'),
      chips: useAnalysisSelectionChips().chips,
    }), { wrapper: Arrival });
    expect(result.current.inputs.filtered).toBe(true);
    expect(result.current.inputs.applied).toEqual([{
      key: 'received', use: 'filter', dimension: 'equipment', selection: { shape: 'set', values: ['E&A', 'E2'] },
    }]);
    expect(result.current.inputs.applied[0]).not.toHaveProperty('source');
    expect(result.current.chips).toEqual([{
      key: 'received', dimension: 'equipment', label: null, after: null, available: true,
      selection: { shape: 'set', values: ['E&A', 'E2'] },
    }]);
  });

  function trackCarries({ guarded = false, testRegistry = carryRegistry } = {}) {
    window.history.replaceState(null, '', location.href(source));
    const adapter = fixture(ANALYST);
    let activeAdapter = adapter;
    let activeRegistry = testRegistry;
    let anchorHref: string | undefined;
    const hook = renderHook(() => {
      useUnsavedGuard(guarded);
      return { host: useHostPlatform(), chips: useAnalysisSelectionChips().chips, leave: useLeaveRequest() };
    }, {
      wrapper: ({ children }) => <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={activeAdapter} registry={activeRegistry} location={location}>
        {children}{anchorHref && <PlatformLink href={anchorHref}>Open inbound</PlatformLink>}
      </PlatformProvider></I18nProvider>,
    });
    return {
      ...hook,
      showAnchor(href: string) { anchorHref = href; hook.rerender(); },
      swapRegistry() { activeRegistry = { ...activeRegistry }; hook.rerender(); },
      swapAdapter() { activeAdapter = fixture(ANALYST); hook.rerender(); },
      arrival: () => hook.result.current.chips.find(chip => chip.key === 'received')?.arrival,
    };
  }

  it('records an object link and its carried range when the return address contains an exact point mark', () => {
    const { result } = trackCarries();
    const point = JSON.stringify(['Chuck', 'SYNTH001']);
    const mark = JSON.stringify([JSON.stringify(['moduleMotions']), 'point', point]);
    act(() => result.current.host.setPage({ picked: ['SYNTH001'], period: '09-24/09-24', private: mark }));
    const departure = result.current.host.url;
    const [link] = result.current.host.objectSelectionLinks({ kind: 'equipment', id: 'SYNTH001' }, { returnTo: true, objectOutput: 'picked' });
    if (link?.kind !== 'link') throw new Error('expected an object selection link');
    expect(query(link.href).get('object')).toBe('SYNTH001');
    expect(query(link.href).get('window')).toBe('09-24/09-24');
    expect(query(link.href).get('returnTo')).toBe(departure);
    act(() => { result.current.host.navigate(link.href, { carryProof: link.proof }); });
    expect(result.current.host.returnOrigin()).toMatchObject({ accepted: true, recorded: true, href: departure });
    expect(result.current.chips.find(chip => chip.key === 'window')?.arrival?.origin?.menuLabel.en).toBe('selection-source');
    act(() => { result.current.host.navigate(result.current.host.returnOrigin().href); });
    expect(result.current.host.pageParam('private')).toBe(mark);
    expect(result.current.host.pageParam('period')).toBe('09-24/09-24');
  });

  it.each(['carried', 'object', 'changed object', 'explicit', 'manual'])('adds chip origin only for serialized carries (%s)', kind => {
    const { result, arrival } = trackCarries();
    const { host } = result.current;
    const options = { returnTo: true };
    if (kind === 'manual') {
      act(() => { host.navigate('/mars/inbound?v=1&returnTo=' + encodeURIComponent(source) + '&received=E%26A&received=E2'); });
    } else {
      const link = kind === 'object' || kind === 'changed object'
        ? at(host.objectSelectionLinks({ kind: 'equipment', id: 'E1' }, options), 0)
        : host.resolveSelectionLink('inbound', kind === 'explicit' ? { page: { returnTo: source, received: ['E&A', 'E2'] } } : options);
      if (link.kind !== 'link') throw new Error('expected a selection link');
      act(() => { host.navigate(link.href, { carryProof: link.proof }); });
    }
    expect(result.current.host.returnOrigin().recorded).toBe(true);
    expect(arrival()?.href).toBe(source);
    if (kind === 'explicit' || kind === 'manual') {
      expect(arrival()?.origin).toBeUndefined();
      return;
    }
    expect(arrival()?.origin?.menuLabel.en).toBe('selection-source');
    if (kind === 'changed object') {
      act(() => result.current.host.setPage({ object: 'E2' }, { replace: true }));
      expect(result.current.host.returnOrigin().recorded).toBe(false);
      expect(arrival()?.origin).toBeUndefined();
      return;
    }
    act(() => result.current.host.setPage({ received: 'different' }, { replace: true }));
    act(() => result.current.host.setPage({ received: ['E&A', 'E2'] }, { replace: true }));
    expect(arrival()?.href).toBe(source);
    expect(arrival()?.origin).toBeUndefined();
  });

  it.each([
    ['carried first', true, 'carried', true],
    ['carried last', false, 'carried', true],
    ['explicit first', false, 'explicit', false],
    ['explicit last', true, 'explicit', false],
  ] as const)('ties proof to the activated action with identical hrefs (%s)', (_label, carriedFirst, action, hasProof) => {
    const { result, arrival } = trackCarries();
    const { host } = result.current;
    const page = { returnTo: source, received: ['E&A', 'E2'] };
    const proposeCarry = () => host.resolveSelectionLink('inbound', { returnTo: true });
    const proposeExplicit = () => host.resolveSelectionLink('inbound', { page });
    const first = carriedFirst ? proposeCarry() : proposeExplicit();
    const second = carriedFirst ? proposeExplicit() : proposeCarry();
    const carried = carriedFirst ? first : second;
    const explicit = carriedFirst ? second : first;
    expect(explicit.href).toBe(carried.href);
    const link = action === 'carried' ? carried : explicit;
    if (link.kind !== 'link') throw new Error('expected a selection link');
    act(() => { host.navigate(link.href, { carryProof: link.proof }); });
    expect(result.current.host.returnOrigin().recorded).toBe(true);
    expect(arrival()?.href).toBe(source);
    expect(arrival()?.origin?.menuLabel.en).toBe(hasProof ? 'selection-source' : undefined);
  });

  it.each(['ordinary resolveLink', 'bare navigate', 'PlatformLink', 'forged proof'])('does not borrow a matching proposal through %s', action => {
    const { result, arrival, showAnchor } = trackCarries();
    const { host } = result.current;
    const carried = host.resolveSelectionLink('inbound', { returnTo: true });
    if (carried.kind !== 'link') throw new Error('expected a selection link');
    if (action === 'PlatformLink') {
      showAnchor(carried.href);
      fireEvent.click(screen.getByRole('link', { name: 'Open inbound' }));
    } else {
      act(() => {
        if (action === 'ordinary resolveLink') {
          const ordinary = host.resolveLink('inbound', { page: { returnTo: source, received: ['E&A', 'E2'] } });
          expect(ordinary.href).toBe(carried.href);
          host.navigate(ordinary.href!);
        } else if (action === 'forged proof') {
          host.navigate(carried.href, { carryProof: { ...carried.proof } as typeof carried.proof });
        } else host.navigate(carried.href);
      });
    }
    expect(result.current.host.returnOrigin().recorded).toBe(true);
    expect(arrival()?.href).toBe(source);
    expect(arrival()?.origin).toBeUndefined();
  });

  it.each(['arrival', 'registry', 'adapter', 'href'] as const)('rejects proof after a change to %s', async change => {
    const { result, arrival, swapRegistry, swapAdapter } = trackCarries();
    const link = result.current.host.resolveSelectionLink('inbound', { returnTo: true });
    if (link.kind !== 'link') throw new Error('expected a selection link');
    let href = link.href;
    if (change === 'arrival') {
      act(() => { result.current.host.navigate('/mars/source'); });
      act(() => window.history.back());
      await waitFor(() => expect(result.current.host.url).toBe(source));
    } else if (change === 'registry') swapRegistry();
    else if (change === 'adapter') swapAdapter();
    else href += '&pad=changed';
    act(() => { result.current.host.navigate(href, { carryProof: link.proof }); });
    expect(result.current.host.returnOrigin().recorded).toBe(true);
    expect(arrival()?.href).toBe(source);
    expect(arrival()?.origin).toBeUndefined();
  });

  it('keeps action proof through confirmed leave replay', () => {
    const { result, arrival } = trackCarries({ guarded: true });
    const link = result.current.host.resolveSelectionLink('inbound', { returnTo: true });
    if (link.kind !== 'link') throw new Error('expected a selection link');
    act(() => { result.current.host.navigate(link.href, { carryProof: link.proof }); });
    expect(result.current.host.url).toBe(source);
    expect(result.current.leave).not.toBeNull();
    act(() => result.current.leave!.confirm());
    expect(result.current.host.returnOrigin().recorded).toBe(true);
    expect(arrival()?.origin?.menuLabel.en).toBe('selection-source');
  });

  it('keeps the return record but drops chip proof on a carry-set hop with an equal explicit value', () => {
    const set = carrySetId('selection-return');
    const testRegistry = createRegistry({
      carrySets: [{ id: set, pageKeys: ['returnTo'] }],
      permissions: [menuPermission('analytics:view')], spaces, groups: carryRegistry.groups,
      menus: [...carryRegistry.menus.filter(menu => menu.id !== target.id), { ...target, carrySet: set },
        { ...target, carrySet: set, id: 'inbound-next', path: '/inbound-next' }],
    });
    const { result, arrival } = trackCarries({ testRegistry });
    const link = result.current.host.resolveSelectionLink('inbound', { returnTo: true });
    if (link.kind !== 'link') throw new Error('expected a selection link');
    act(() => { result.current.host.navigate(link.href, { carryProof: link.proof }); });
    expect(arrival()?.origin?.menuLabel.en).toBe('selection-source');

    const { host } = result.current;
    const hop = host.resolveLink('inbound-next', { page: { received: ['E&A', 'E2'] } });
    if (hop.kind !== 'link') throw new Error('expected a carry-set link');
    act(() => { host.navigate(hop.href); });
    expect(result.current.host.returnOrigin().recorded).toBe(true);
    expect(arrival()?.href).toBe(source);
    expect(arrival()?.origin).toBeUndefined();
  });

  it('preserves forward chip proof after a failed push', async () => {
    const { result, arrival } = trackCarries();
    const link = result.current.host.resolveSelectionLink('inbound', { returnTo: true });
    if (link.kind !== 'link') throw new Error('expected a selection link');
    act(() => { result.current.host.navigate(link.href, { carryProof: link.proof }); });
    expect(arrival()?.origin?.menuLabel.en).toBe('selection-source');
    act(() => window.history.back());
    await waitFor(() => expect(result.current.host.url).toBe(source));

    const push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); });
    try {
      expect(() => act(() => { result.current.host.navigate('/mars/source'); })).toThrow('rate');
    } finally {
      push.mockRestore();
    }
    act(() => window.history.forward());
    await waitFor(() => expect(result.current.host.url).toBe(link.href));
    expect(result.current.host.returnOrigin().recorded).toBe(true);
    expect(arrival()?.origin?.menuLabel.en).toBe('selection-source');
  });

  it('keeps the legacy types and exposes structured results through separate methods', () => {
    const { resolveLink, objectLinks, resolveSelectionLink, objectSelectionLinks } = mount();
    const linkOptions: LinkOptions = { returnTo: true };
    const objectOptions: ObjectLinkOptions = { returnTo: true };
    const object = { kind: 'equipment', id: 'object-id' };

    expectTypeOf(resolveLink).toEqualTypeOf<(menuId: string, options?: LinkOptions) => LinkResolution>();
    expectTypeOf(resolveLink('inbound', linkOptions).kind).toEqualTypeOf<'link' | 'none'>();
    expectTypeOf(objectLinks).toEqualTypeOf<(object: { kind: string; id: string }, options?: ObjectLinkOptions) => ObjectLink[]>();
    expectTypeOf(objectLinks(object, objectOptions)[0]!.kind).toEqualTypeOf<'link'>();
    expectTypeOf(resolveSelectionLink('inbound', linkOptions)).toEqualTypeOf<SelectionLinkResolution>();
    expectTypeOf(objectSelectionLinks(object, objectOptions)).toEqualTypeOf<ObjectSelectionLink[]>();
    // @ts-expect-error Analysis selection carry requires the separate resolver.
    resolveLink('inbound', { analysisSelection: 'carry' });
    // @ts-expect-error Analysis selection carry requires the separate object resolver.
    objectLinks(object, { analysisSelection: 'carry' });
  });

  it.each([
    ['no destination declaration', source, 'analysis', 'equipment', 'noInbound'],
    ['a dimension with a different shape', '/mars/selection-source?v=1&period=one%2Ftwo', 'wrong-shape', 'time', 'noInbound'],
    ['the same shape with a different dimension', source, 'wrong-dimension', 'equipment', 'noInbound'],
    ['two matching sources', source + '&other=E3', 'inbound', 'equipment', 'ambiguous'],
  ])('reports %s', (_name, url, menuId, dimension, reason) => {
    const link = mount(url).resolveSelectionLink(menuId);
    expect(query(link.href).has('received')).toBe(false);
    expect(link).toMatchObject({ droppedSelections: [{ dimension, reason }] });
  });

  it.each([[source, 'MEM'], [source + '&scopeId=MEM', 'FDRY'], [source + '&scopeId=MEM', null]])('drops selections on a Scope change', (url, scopeId) => {
    const link = mount(url).resolveSelectionLink('inbound', { global: { scopeId } });
    expect(query(link.href).has('received')).toBe(false);
    expect(link).toMatchObject({ droppedSelections: [{ dimension: 'equipment', reason: 'scope' }] });
  });

  it.each(['explicit', null])('honors explicit target input %j', value => {
    const link = mount().resolveSelectionLink('inbound', { page: { received: value } });
    expect(query(link.href).getAll('received')).toEqual(value === null ? [] : [value]);
    expect(link).toMatchObject({ droppedSelections: [] });
  });

  it.each(['/mars/inbound?v=1&received=E1', '/mars/selection-source?v=1&period=bad%2Frange%2Fvalue'])('ignores writerless or invalid selections at %s', url => {
    const link = mount(url).resolveSelectionLink('inbound');
    expect([...query(link.href)]).toEqual([['v', '1']]);
    expect(link).toMatchObject({ droppedSelections: [] });
  });

  it('counts the encoded deployment prefix and nested returnTo, then drops the last inbound selection whole', () => {
    const url = source + '&period=%ED%95%9C%2Fend';
    const { resolveLink, resolveSelectionLink } = mount(url);
    const unpadded = resolveLink('inbound', { returnTo: true, page: { received: ['E&A', 'E2'], window: '한/end', pad: 'x' } });
    const padding = NAVIGATION_URL_MAX_LENGTH - location.href(unpadded.href!).length + 1;
    const opts = { returnTo: true };
    const boundary = resolveSelectionLink('inbound', { ...opts, page: { pad: 'x'.repeat(padding) } });
    expect(location.href(boundary.href!).length).toBe(NAVIGATION_URL_MAX_LENGTH);
    expect(query(boundary.href).get('window')).toBe('한/end');
    expect(query(boundary.href).getAll('received')).toEqual(['E&A', 'E2']);
    const trimmed = resolveSelectionLink('inbound', { ...opts, page: { pad: 'x'.repeat(padding + 1) } });
    expect(query(trimmed.href).get('window')).toBe('한/end');
    expect(query(trimmed.href).getAll('received')).toEqual([]);
    expect(query(trimmed.href).get('returnTo')).toBe(url);
    expect(trimmed).toMatchObject({ droppedSelections: [{ dimension: 'equipment', reason: 'length' }] });
  });

  it('returns no href when even the link without carried selections is too long', () => {
    const { resolveLink, resolveSelectionLink } = mount(source + '&private=' + 'x'.repeat(NAVIGATION_URL_MAX_LENGTH));
    expect(resolveLink('inbound', { returnTo: true }).kind).toBe('link');
    expect(resolveSelectionLink('inbound', { returnTo: true })).toEqual({
      kind: 'tooLong', href: null, allowed: false, droppedPageKeys: [], droppedSelections: [{ dimension: 'equipment', reason: 'length' }],
    });
  });

  it('keeps the object selector separate from the carried selection', () => {
    const { objectSelectionLinks } = mount();
    const link = at(objectSelectionLinks({ kind: 'equipment', id: 'object-id' }), 0);
    expect(query(link.href).get('object')).toBe('object-id');
    expect(query(link.href).getAll('received')).toEqual(['E&A', 'E2']);
    expect(objectSelectionLinks({ kind: 'equipment', id: 'x'.repeat(NAVIGATION_URL_MAX_LENGTH) })[0]?.kind).toBe('tooLong');
  });

  it.each([
    ['picked=E1', 1],
    ['picked=E2', 2],
    ['picked=E1&picked=E2', 2],
  ])('only treats the named output as conveyed by the object id when it has that single value (%s)', (picked, missing) => {
    const objectTarget = { ...target, analysisSelectionInbound: undefined, panels: [] };
    const objectRegistry = createRegistry({ permissions: [menuPermission('analytics:view')], spaces, groups: carryRegistry.groups,
      menus: carryRegistry.menus.map(menu => menu.id === objectTarget.id ? objectTarget : menu) });
    const { objectSelectionLinks } = mount(`/mars/selection-source?v=1&${picked}&other=E1`, objectRegistry);
    const link = at(objectSelectionLinks({ kind: 'equipment', id: 'E1' }, { objectOutput: 'picked' }), 0);
    expect(query(link.href).get('object')).toBe('E1');
    expect(link.droppedSelections).toEqual(Array.from({ length: missing }, () => ({ dimension: 'equipment', reason: 'noInbound' })));
  });

  it('keeps carry out of linkTo, including when given a wider options object', () => {
    const { linkTo } = mount();
    const widerOptions = { analysisSelection: 'carry', returnTo: true };
    expect(query(linkTo('inbound', widerOptions)).has('received')).toBe(false);
    // @ts-expect-error Carry requires the structured resolver.
    expect(query(linkTo('inbound', { analysisSelection: 'carry' })).has('received')).toBe(false);
  });
});

describe('carry-set page keys (ADR-0081 decision 4 as replaced by #1099b, 06 §6.4 exception)', () => {
  const carryRegistry = createRegistry({
    permissions: [menuPermission('analytics:view')],
    spaces: [...spaces, testSpace({ id: spaceId('tracked'), label: { ko: '추적', en: 'Tracked' }, homeMenuId: 'a' }), testSpace({ id: spaceId('tracked2'), label: { ko: '추적2', en: 'Tracked 2' }, homeMenuId: 'c' })],
    carrySets: [{ id: carrySetId('tracked'), pageKeys: ['k'] }, { id: carrySetId('tracked2'), pageKeys: ['k'] }],
    groups: [...registry.groups, { id: groupId('tracked'), label: { ko: '추적', en: 'Tracked' }, icon: House, space: spaceId('tracked') }, { id: groupId('tracked2'), label: { ko: '추적2', en: 'Tracked 2' }, icon: House, space: spaceId('tracked2') }],
    menus: [...registry.menus, { ...entry('a', 'tracked' as 'admin', '/t/a', 'platform:view', ['k']), carrySet: carrySetId('tracked'), primary: true }, { ...entry('b', 'tracked' as 'admin', '/t/b', 'platform:view', ['k', 'other']), carrySet: carrySetId('tracked') }, { ...entry('c', 'tracked2' as 'admin', '/t2/c', 'platform:view', ['k']), carrySet: carrySetId('tracked2'), primary: true }],
  });
  function resolveIn(url: string, menuId: string, options?: LinkOptions) {
    window.history.replaceState(null, '', url);
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(ANALYST)} registry={carryRegistry}><Probe /></PlatformProvider></I18nProvider>);
    return captured!(menuId, options);
  }

  it.each([
    { name: 'copies the current value', options: undefined, k: 'x' },
    { name: 'an explicit value wins', options: { page: { k: 'y' } }, k: 'y' },
    { name: 'an explicit null omits the key', options: { page: { k: null } }, k: null },
  ])('K1 $name between menus of the set', ({ options, k }) => {
    expect(query(resolveIn('/t/a?v=1&k=x', 'b', options).href).get('k')).toBe(k);
  });

  it('K2 never carries into another set, and an explicit null on an uncarried key is omitted', () => {
    // Both sets carry `k` and both targets declare it: only set identity keeps it out.
    expect(query(resolveIn('/t/a?v=1&k=x', 'c').href).has('k')).toBe(false);
    cleanup();
    expect(query(resolveIn('/t/a?v=1&k=x', 'analysis').href).has('k')).toBe(false);
    cleanup();
    const link = resolveIn('/t/a?v=1&k=x', 'analysis', { page: { tab: null } });
    expect(query(link.href).has('tab')).toBe(false);
    expect(link.droppedPageKeys).toEqual([]);
  });

  it('K3 links from a menu without a carry set copy no page state', () => {
    window.history.replaceState(null, '', '/analysis?v=1&tab=a');
    const href = resolveIn('/analysis?v=1&tab=a', 'analysis').href;
    expect(query(href).has('tab')).toBe(false);
    cleanup();
    expect(query(resolveIn('/source?v=1', 'b').href).has('k')).toBe(false);
  });
});


describe('a carry set that spans spaces and a global menu (#1099b)', () => {
  const SET = carrySetId('span');
  const RET = (path: string) => encodeURIComponent(path);
  const member = (id: string, group: string, path: string, extra: Record<string, unknown> = {}) => ({ ...entry(id, group as 'admin', path, 'platform:view', ['k', 'returnTo']), carrySet: SET, ...extra });
  const spanRegistry = createRegistry({
    permissions: [menuPermission('analytics:view')],
    carrySets: [{ id: SET, pageKeys: ['k', 'returnTo'] }, { id: carrySetId('lonely'), pageKeys: ['k'] }],
    spaces: [...spaces, testSpace({ id: spaceId('left'), label: { ko: '왼쪽', en: 'Left' }, homeMenuId: 'l1' }), testSpace({ id: spaceId('right'), label: { ko: '오른쪽', en: 'Right' }, homeMenuId: 'r1' })],
    groups: [...registry.groups, overviewGroup,
      { id: groupId('left'), label: { ko: '왼쪽', en: 'Left' }, icon: House, space: spaceId('left') },
      { id: groupId('right'), label: { ko: '오른쪽', en: 'Right' }, icon: House, space: spaceId('right') }],
    menus: [...registry.menus,
      member('l1', 'left', '/l/one', { primary: true }),
      { ...entry('l2', 'left' as 'admin', '/l/two', 'platform:view', []) },
      member('r1', 'right', '/r/one', { primary: true }),
      member('r2', 'right', '/r/two', { permission: 'console:access' }),
      member('g1', 'overview', '/g/one', { primary: true }),
      { ...entry('lonely', 'right' as 'admin', '/r/lonely', 'platform:view', ['k']), carrySet: carrySetId('lonely') },
    ],
  });
  function resolveSpan(url: string, menuId: string, options?: LinkOptions) {
    window.history.replaceState(null, '', url);
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(ANALYST)} registry={spanRegistry}><Probe /></PlatformProvider></I18nProvider>);
    return captured!(menuId, options);
  }
  const ORIGIN = '/mars/source?v=1&tab=1';

  it.each([
    { name: 'left space to right space', from: '/l/one', to: 'r1' },
    { name: 'left space to the global menu', from: '/l/one', to: 'g1' },
    { name: 'the global menu back into a space', from: '/g/one', to: 'l1' },
  ])('carries the complete set across $name', ({ from, to }) => {
    const q = query(resolveSpan(`${from}?v=1&k=x&returnTo=${RET(ORIGIN)}`, to).href);
    expect(q.get('k')).toBe('x');
    expect(q.get('returnTo')).toBe(ORIGIN);
  });

  it.each([
    { name: 'an explicit value replaces', options: { page: { k: 'y' } }, k: 'y' },
    { name: 'an explicit null clears', options: { page: { k: null } }, k: null },
  ])('$name only that key and keeps the rest of the set', ({ options, k }) => {
    const q = query(resolveSpan(`/l/one?v=1&k=x&returnTo=${RET(ORIGIN)}`, 'r1', options).href);
    expect(q.get('k')).toBe(k);
    expect(q.get('returnTo')).toBe(ORIGIN);
  });

  it('an explicit null on returnTo ends the origin', () => {
    const q = query(resolveSpan(`/l/one?v=1&k=x&returnTo=${RET(ORIGIN)}`, 'r1', { page: { returnTo: null } }).href);
    expect(q.has('returnTo')).toBe(false);
    expect(q.get('k')).toBe('x');
  });

  it('inside the set returnTo:true only retains the accepted origin and never mints or replaces it', () => {
    expect(query(resolveSpan(`/l/one?v=1&returnTo=${RET(ORIGIN)}`, 'r1', { returnTo: true }).href).get('returnTo')).toBe(ORIGIN);
    cleanup();
    expect(query(resolveSpan('/l/one?v=1&k=x', 'r1', { returnTo: true }).href).has('returnTo')).toBe(false);
    cleanup();
    expect(query(resolveSpan('/g/one?v=1&k=x', 'l1').href).has('returnTo')).toBe(false);
  });

  it.each([
    { name: 'explicit null', page: { returnTo: null } },
    { name: 'an explicit origin', page: { returnTo: '/mars/other?v=1' } },
  ])('from outside the set returnTo:true yields to $name on the returnTo key', ({ page }) => {
    const q = query(resolveSpan('/source?v=1&tab=1', 'l1', { returnTo: true, page }).href);
    expect(q.get('returnTo')).toBe(page.returnTo);
  });

  it('from outside the set returnTo:true mints the current origin, and a different set or no set carries nothing', () => {
    expect(query(resolveSpan('/source?v=1&tab=1', 'l1', { returnTo: true }).href).get('returnTo')).toBe(ORIGIN);
    cleanup();
    const toLonely = query(resolveSpan(`/l/one?v=1&k=x&returnTo=${RET(ORIGIN)}`, 'lonely').href);
    expect(toLonely.has('k')).toBe(false);
    expect(toLonely.has('returnTo')).toBe(false);
    cleanup();
    const fromLonely = query(resolveSpan('/r/lonely?v=1&k=x', 'r1').href);
    expect(fromLonely.has('k')).toBe(false);
    cleanup();
    const unrelated = query(resolveSpan(`/l/one?v=1&k=x&returnTo=${RET(ORIGIN)}`, 'l2').href);
    expect(unrelated.has('k')).toBe(false);
    expect(unrelated.has('returnTo')).toBe(false);
  });
});

describe('kernel entries start clean even inside a carry set (#1099b)', () => {
  const SET = carrySetId('span');
  const member = (id: string, group: string, path: string, extra: Record<string, unknown> = {}) => ({ ...entry(id, group as 'admin', path, 'platform:view', ['k', 'returnTo']), carrySet: SET, ...extra });
  const entryRegistry = createRegistry({
    permissions: [menuPermission('analytics:view')],
    carrySets: [{ id: SET, pageKeys: ['k', 'returnTo'] }],
    spaces: [...spaces, testSpace({ id: spaceId('left'), label: { ko: '왼쪽', en: 'Left' }, homeMenuId: 'l1' }), testSpace({ id: spaceId('gated'), label: { ko: '잠김', en: 'Gated' }, homeMenuId: 'q1' })],
    groups: [...registry.groups, overviewGroup,
      { id: groupId('left'), label: { ko: '왼쪽', en: 'Left' }, icon: House, space: spaceId('left') },
      { id: groupId('gated'), label: { ko: '잠김', en: 'Gated' }, icon: House, space: spaceId('gated') }],
    menus: [...registry.menus,
      member('l1', 'left', '/l/one', { primary: true, component: testScreen }), member('l2', 'left', '/l/two', { component: testScreen }),
      member('q1', 'gated', '/q/one', { primary: true, permission: 'console:access' }), member('q2', 'gated', '/q/two'),
      member('g1', 'overview', '/g/one', { primary: true }),
    ],
  });
  const ORIGIN = encodeURIComponent('/mars/source?v=1&tab=1');
  beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
  function EntryProbe() {
    const { spaceEntry, spaceResume, resolveLink } = useHostPlatform();
    const show = (id: string) => { const e = spaceEntry(spaceId(id)); return e ? `${e.menuId}|${e.href}|${e.resumed}` : 'null'; };
    const resume = spaceResume(spaceId('left'));
    return <div><p data-testid="left">{show('left')}</p><p data-testid="gated">{show('gated')}</p><p data-testid="resume">{resume ? resume.href : 'null'}</p><p data-testid="link">{resolveLink('l2').href}</p></div>;
  }
  const text = (id: string) => screen.getByTestId(id).textContent!;
  function mount(url: string) {
    window.history.replaceState(null, '', url);
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(ANALYST)} registry={entryRegistry}><EntryProbe /></PlatformProvider></I18nProvider>);
  }

  it('a global set member with k and returnTo enters a space home with a clean URL, while a public link still carries', () => {
    mount(`/g/one?v=1&k=x&returnTo=${ORIGIN}`);
    expect(text('left')).toBe('l1|/left/l1?v=1|false');
    expect(text('link')).toContain('/left/l2');
    expect(query(text('link')).get('k')).toBe('x');
  });

  it('the first-allowed fallback entry is clean too', () => {
    mount(`/g/one?v=1&k=x&returnTo=${ORIGIN}`);
    // q1 needs console:access, which the analyst lacks, so the entry falls through to q2 (the space itself has no gate).
    expect(text('gated')).toBe('q2|/gated/q2?v=1|false');
  });

  it('a resumed target restores neither the current set state nor its stored set keys (06 §22)', () => {
    writeSpaceLast('u1', spaceId('left'), `/left/l2?v=1&k=stored&returnTo=${ORIGIN}`);
    mount(`/g/one?v=1&k=live&returnTo=${ORIGIN}`);
    const q = query(text('resume'));
    expect(text('resume')).toContain('/left/l2');
    expect(q.has('k')).toBe(false);
    expect(q.has('returnTo')).toBe(false);
  });
});


describe('return fallback without a fixed home ID (#298)', () => {
  function ReturnProbe() {
    const platform = useHostPlatform();
    return <output>{JSON.stringify({ target: platform.returnTarget(), origin: platform.returnOrigin() })}</output>;
  }

  it.each([
    { name: 'platform home first', url: '/analysis?v=1', root: true, permissions: ANALYST, id: 'platform-start', href: '/?v=1' },
    { name: 'space home after denied platform home', url: '/analysis?v=1', root: true, permissions: VIEWER, id: 'source', href: '/mars/source?v=1' },
    { name: 'sidebar space home outside registered routes', url: '/outside?v=1', root: false, permissions: VIEWER, id: 'source', href: '/mars/source?v=1' },
    { name: 'exact emergency fallback when all homes denied', url: '/analysis?v=1', root: true, permissions: [] as Session['user']['permissions'], id: null, href: '/' },
    { name: 'emergency fallback with an accessible space but denied space home', url: '/analysis?v=1', root: false, permissions: ['analytics:view'] as Session['user']['permissions'], id: null, href: '/' },
    { name: 'space home when platform home absent', url: '/analysis?v=1', root: false, permissions: VIEWER, id: 'source', href: '/mars/source?v=1' },
  ])('$name', ({ url, root, permissions, id, href }) => {
    const fallbackRegistry = createRegistry({ permissions: [menuPermission('analytics:view')],
      spaces, groups: [...registry.groups, ...(root ? [overviewGroup] : [])],
      ...(root ? { platformHomeMenuId: 'platform-start' } : {}),
      menus: [...registry.menus, ...(root ? [{ ...entry('platform-start', 'overview', '/', menuPermission('analytics:view'), []), primary: true }] : [])],
    });
    window.history.replaceState(null, '', url);
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(permissions)} registry={fallbackRegistry}><ReturnProbe /></PlatformProvider></I18nProvider>);
    expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({
      target: href,
      origin: { href, menuLabel: id ? { ko: id, en: id } : { ko: '홈', en: 'Home' }, trail: [], revertedContext: [], accepted: false, spaceLabel: null },
    });
  });
});


describe('return permission and reverted Context (#298 FIX1)', () => {
  function ReturnProbe() {
    const platform = useHostPlatform();
    return <output>{JSON.stringify({ target: platform.returnTarget(), origin: platform.returnOrigin() })}</output>;
  }
  function mountReturn(current: string, origin: string, permissions = VIEWER, parent = 'source') {
    const returnRegistry = createRegistry({ permissions: [menuPermission('analytics:view')],
      spaces, groups: [...registry.groups, overviewGroup],
      platformHomeMenuId: 'platform-start',
      menus: [...registry.menus,
        { ...entry('platform-start', 'overview', '/', 'console:access', []), primary: true },
        { ...entry('detail', 'equipment', '/detail', 'platform:view', ['returnTo', 'version']), parent, navHidden: true },
      ],
    });
    window.history.replaceState(null, '', `/detail?v=1${current}&returnTo=${encodeURIComponent(origin)}`);
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(permissions)} registry={returnRegistry}><ReturnProbe /></PlatformProvider></I18nProvider>);
    return JSON.parse(screen.getByRole('status').textContent!);
  }

  it.each([
    { name: 'denied menu', origin: '/analysis?v=1', permissions: VIEWER, parent: 'source', id: 'source', href: '/mars/source?v=1' },
    { name: 'denied space with granted menu', origin: '/ops/child?v=1', permissions: VIEWER, parent: 'source', id: 'source', href: '/mars/source?v=1' },
    { name: 'denied parent then platform home', origin: '/analysis?v=1', permissions: [...VIEWER, 'console:access'] as Session['user']['permissions'], parent: 'analysis', id: 'platform-start', href: '/?v=1' },
    { name: 'denied parent and platform home then space home', origin: '/ops?v=1', permissions: VIEWER, parent: 'analysis', id: 'source', href: '/mars/source?v=1' },
  ])('$name', ({ origin, permissions, parent, id, href }) => {
    expect(mountReturn('', origin, permissions, parent)).toEqual({
      target: href, origin: { href, menuLabel: { ko: id, en: id }, trail: [], revertedContext: [], accepted: false, spaceLabel: null },
    });
  });

  it.each([
    { name: 'different Scope only', current: '&scopeId=FDRY', origin: '/source?v=1&scopeId=MEM', keys: ['scope'] },
    { name: 'equal Scope', current: '&scopeId=MEM', origin: '/source?v=1&scopeId=MEM', keys: [] },
    { name: 'different Scope and metric pair', current: '&scopeId=FDRY&metricId=cycle_time&metricVersion=4', origin: '/source?v=1&scopeId=MEM', keys: ['scope', 'metric'] },
    { name: 'origin without Scope', current: '&scopeId=FDRY', origin: '/source?v=1', keys: ['scope'] },
    { name: 'rejected returnTo with different Scope', current: '&scopeId=FDRY', origin: '/analysis?v=1&scopeId=MEM', keys: [] },
    { name: 'current metric pair only', current: '&metricId=cycle_time&metricVersion=4', origin: '/source?v=1', keys: ['metric'] },
    { name: 'equal metric pairs', current: '&metricId=cycle_time&metricVersion=4', origin: '/source?v=1&metricId=cycle_time&metricVersion=4', keys: [] },
    { name: 'page version only', current: '&version=4', origin: '/source?v=1', keys: [] },
    { name: 'rejected returnTo', current: '&metricId=cycle_time&metricVersion=4', origin: '/analysis?v=1', keys: [] },
    { name: 'metric version materialized in current URL', current: '&metricId=cycle_time&metricVersion=4', origin: '/source?v=1&metricId=cycle_time', keys: ['metric'] },
    { name: 'codec normalizes selection sets', current: '&selectedEquipmentIds=E2&selectedEquipmentIds=E1', origin: '/source?v=1&selectedEquipmentIds=E1&selectedEquipmentIds=E2', keys: [] },
  ])('$name', ({ current, origin, keys }) => {
    expect(mountReturn(current, origin).origin.revertedContext).toEqual(keys);
  });
});

const equipmentAxes = [
  { id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false },
  { id: 'team', label: { ko: '분임조', en: 'Team' }, membershipHistory: false },
  { id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false },
  { id: 'model', label: { ko: 'Model', en: 'Model' }, membershipHistory: false, dependsOn: 'maker' },
];

describe('unregistered destination (06 §22, ADR-0158, #1903)', () => {
  let host: { canOpen: (id: string) => boolean; linkTo: (id: string, options?: LinkOptions) => string } | null = null;
  function HostProbe() {
    const { canOpen, linkTo } = useHostPlatform();
    host = { canOpen, linkTo };
    return <p data-testid="host-ready">ready</p>;
  }
  const mount = () => {
    window.history.replaceState(null, '', URL_MEM);
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(ANALYST)} registry={registry}><HostProbe /></PlatformProvider></I18nProvider>);
    screen.getByTestId('host-ready');
    return host!;
  };
  afterEach(() => { host = null; });

  it('resolveLink returns kind none with no href instead of throwing, page keys included', () => {
    expect(resolve(URL_MEM, ANALYST, 'nowhere', { page: { tab: 'a' }, params: { id: 'E1' }, returnTo: true })).toEqual({ kind: 'none', href: null, allowed: false, droppedPageKeys: [] });
  });
  it('a registered destination resolves with kind link and the same href, allowed and dropped keys as before', () => {
    expect(resolve(URL_MEM, ANALYST, 'analysis', { page: { tab: 'a', nope: 'x' } })).toMatchObject({ kind: 'link', allowed: true, droppedPageKeys: ['nope'] });
  });
  it('canOpen is false for an unregistered id; linkTo still throws for it', () => {
    const { canOpen, linkTo } = mount();
    expect(canOpen('nowhere')).toBe(false);
    expect(canOpen('analysis')).toBe(true);
    expect(() => linkTo('nowhere')).toThrow(/Unknown menu nowhere/);
  });
  it('a screen linking to a menu this assembly lacks still renders (the "Unknown menu" case of #1903)', () => {
    function LinkingScreen() {
      const { resolveLink } = useHostPlatform();
      const link = resolveLink('eqv:topview', { params: { equipmentId: 'E1' } });
      return link.kind === 'link' ? <a href={link.href}>open</a> : <p data-testid="no-link">value only</p>;
    }
    window.history.replaceState(null, '', URL_MEM);
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture(ANALYST)} registry={registry}><LinkingScreen /></PlatformProvider></I18nProvider>);
    expect(screen.getByTestId('no-link')).toBeTruthy();
  });
});

describe('a rest on a menu link downloads that menu code ahead (#4380)', () => {
  const never = () => new Promise<unknown>(() => {});
  /** The Host's own `downloadAhead` stand-in: starts the downloads and keeps quiet about their failures. */
  type Ahead = (start: () => readonly Promise<unknown>[] | undefined) => void;
  function fixtureAhead() {
    const download = { source: vi.fn<() => readonly Promise<unknown>[]>(() => [never()]), analysis: vi.fn<() => readonly Promise<unknown>[]>(() => [never()]) };
    const menus = [
      { ...entry('source', 'equipment', '/source', 'platform:view', []), primary: true, preload: download.source },
      { ...entry('analysis', 'equipment', '/analysis', menuPermission('analytics:view'), ['tab']), preload: download.analysis },
      entry('plain', 'equipment', '/plain', 'platform:view', []),
    ];
    const reg = createRegistry({ permissions: [menuPermission('analytics:view')], spaces: [testSpace({ homeMenuId: 'source' })], groups: [{ id: groupId('equipment'), label: { ko: '설비관리', en: 'Equipment' }, icon: House, space: spaceId('mars') }], menus });
    const host = vi.fn<Ahead>(start => { start(); });
    return { download, reg, host };
  }
  function mountLink(props: ComponentProps<typeof PlatformLink>, permissions: Session['user']['permissions'] = ANALYST, withHost = true) {
    const f = fixtureAhead();
    window.history.replaceState(null, '', '/mars/source');
    const ui = (next: ComponentProps<typeof PlatformLink>, adapter: ReturnType<typeof fixture>, host: Ahead | undefined) => <I18nProvider><PlatformProvider downloadAhead={host} adapter={adapter} registry={f.reg}><PlatformLink data-testid="link" {...next} /></PlatformProvider></I18nProvider>;
    const adapter = fixture(permissions);
    const host = withHost ? f.host : undefined;
    const view = render(ui(props, adapter, host));
    /** Renders the same link again with what changed. */
    const change = (next: { props?: ComponentProps<typeof PlatformLink>; permissions?: Session['user']['permissions']; noHost?: boolean }) =>
      view.rerender(ui(next.props ?? props, next.permissions ? fixture(next.permissions) : adapter, next.noHost ? undefined : host));
    return { ...f, view, change, link: screen.getByTestId('link') };
  }
  const rest = (link: HTMLElement) => act(() => { fireEvent.pointerEnter(link); });
  const leave = (link: HTMLElement) => act(() => { fireEvent.pointerLeave(link); });
  const settle = () => act(async () => { await Promise.resolve(); });
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });

  it('a rest starts one download after the wait: no navigation, no address change', () => {
    const { host, download, link } = mountLink({ href: '/mars/analysis?tab=a' });
    const before = window.location.href;
    rest(link);
    act(() => { vi.advanceTimersByTime(49); });
    expect(download.analysis).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(download.analysis).toHaveBeenCalledOnce();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(download.analysis).toHaveBeenCalledOnce();
    expect(host).toHaveBeenCalledOnce();
    expect(window.location.href).toBe(before);
    expect(document.querySelector('[data-testid="link"]')).toBe(link);
  });

  it.each([
    ['a quick pass (leave inside the wait)', async (link: HTMLElement) => { leave(link); }],
    ['a leave', async (link: HTMLElement) => { act(() => { vi.advanceTimersByTime(30); }); leave(link); }],
    ['a blur', async (link: HTMLElement) => { act(() => { fireEvent.focus(link); }); act(() => { fireEvent.blur(link); }); }],
    ['an unmount', async (_link: HTMLElement, view: ReturnType<typeof render>) => { view.unmount(); }],
  ])('%s starts none', async (_name, actOn) => {
    const { download, host, link, view } = mountLink({ href: '/mars/analysis' });
    rest(link);
    await actOn(link, view);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(download.analysis).not.toHaveBeenCalled();
    expect(host).not.toHaveBeenCalled();
  });

  it.each([
    ['its address', { props: { href: '/mars/plain' } }],
    ['it being disabled', { props: { href: '/mars/analysis', 'aria-disabled': true } }],
    ['the permission', { permissions: VIEWER }],
    ['the Host runner', { noHost: true }],
  ])('a change of %s during the wait starts nothing for the old link', (_name, next) => {
    const { download, change, link } = mountLink({ href: '/mars/analysis' });
    rest(link);
    act(() => { vi.advanceTimersByTime(25); });
    change(next);
    expect(screen.getByTestId('link')).toBe(link);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(download.analysis).not.toHaveBeenCalled();
  });

  it('a link hidden behind a Suspense fallback during the wait starts nothing', () => {
    const f = fixtureAhead();
    const adapter = fixture(ANALYST);
    const waiting = never();
    function Neighbour({ loading }: { loading: boolean }) {
      if (loading) use(waiting);
      return null;
    }
    const ui = (loading: boolean) => <I18nProvider><PlatformProvider downloadAhead={f.host} adapter={adapter} registry={f.reg}>
      <Suspense fallback={<p>loading</p>}><PlatformLink data-testid="link" href="/mars/analysis">link</PlatformLink><Neighbour loading={loading} /></Suspense>
    </PlatformProvider></I18nProvider>;
    window.history.replaceState(null, '', '/mars/source');
    const view = render(ui(false));
    const link = screen.getByTestId('link');
    rest(link);
    act(() => { vi.advanceTimersByTime(25); });
    view.rerender(ui(true));
    expect(screen.getByText('loading')).toBeTruthy();
    expect(link.isConnected).toBe(true);
    expect(link.style.display).toBe('none');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(f.download.analysis).not.toHaveBeenCalled();
  });

  it('a new address during the wait downloads the menu the link points at now', () => {
    const { download, change, link } = mountLink({ href: '/mars/plain' });
    rest(link);
    act(() => { vi.advanceTimersByTime(25); });
    change({ props: { href: '/mars/analysis' } });
    act(() => { vi.advanceTimersByTime(25); });
    expect(download.analysis).toHaveBeenCalledOnce();
  });

  it('download={false} is an ordinary link', () => {
    const { download, link } = mountLink({ href: '/mars/analysis', download: false });
    expect(link.hasAttribute('download')).toBe(false);
    rest(link);
    act(() => { vi.advanceTimersByTime(50); });
    expect(download.analysis).toHaveBeenCalledOnce();
  });

  it('focus starts one download', () => {
    const { download, link } = mountLink({ href: '/mars/analysis' });
    act(() => { fireEvent.focus(link); });
    act(() => { vi.advanceTimersByTime(50); });
    expect(download.analysis).toHaveBeenCalledOnce();
  });

  it.each([
    ['a disabled link', { href: '/mars/analysis', 'aria-disabled': true }, ANALYST],
    ['a link with aria-disabled="true"', { href: '/mars/analysis', 'aria-disabled': 'true' }, ANALYST],
    ['a download link', { href: '/mars/analysis', download: 'report.csv' }, ANALYST],
    ['a download link without a file name', { href: '/mars/analysis', download: true }, ANALYST],
    ['an address that matches no menu', { href: '/mars/nowhere' }, ANALYST],
    ['a menu the person cannot open', { href: '/mars/analysis' }, VIEWER],
    ['the menu already open', { href: '/mars/source' }, ANALYST],
    ['a menu without preload', { href: '/mars/plain' }, ANALYST],
  ])('nothing for %s', (_name, props, permissions) => {
    const { host, link } = mountLink(props as ComponentProps<typeof PlatformLink>, permissions);
    rest(link);
    act(() => { fireEvent.focus(link); });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(host).not.toHaveBeenCalled();
  });

  it('nothing without a Host-supplied download function', () => {
    const { download, link } = mountLink({ href: '/mars/analysis' }, ANALYST, false);
    rest(link);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(download.analysis).not.toHaveBeenCalled();
  });

  it('nothing while the person asks the browser to save data', () => {
    Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true });
    try {
      const { download, link } = mountLink({ href: '/mars/analysis' });
      rest(link);
      act(() => { vi.advanceTimersByTime(5000); });
      expect(download.analysis).not.toHaveBeenCalled();
    } finally { delete (navigator as { connection?: unknown }).connection; }
  });

  it.each(['still downloading', 'downloaded'] as const)('a second rest does not repeat a download that is %s', async state => {
    const { download, link } = mountLink({ href: '/mars/analysis' });
    if (state === 'downloaded') download.analysis.mockImplementationOnce(() => [Promise.resolve()]);
    rest(link);
    act(() => { vi.advanceTimersByTime(50); });
    expect(download.analysis).toHaveBeenCalledOnce();
    await settle();
    leave(link);
    rest(link);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(download.analysis).toHaveBeenCalledOnce();
  });

  it('a failed download is tried again on a later rest, and its failure is not left unhandled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const error = new TypeError('Failed to fetch dynamically imported module: /assets/analysis.js');
    const { download, link } = mountLink({ href: '/mars/analysis' });
    download.analysis.mockImplementationOnce(() => [Promise.reject(error)]);
    try {
      rest(link);
      act(() => { vi.advanceTimersByTime(50); });
      expect(download.analysis).toHaveBeenCalledOnce();
      await settle();
      leave(link);
      rest(link);
      act(() => { vi.advanceTimersByTime(50); });
      expect(download.analysis).toHaveBeenCalledTimes(2);
      expect(unhandled).not.toHaveBeenCalled();
    } finally { process.off('unhandledRejection', unhandled); }
  });

  it('a failed file is tried again while another file of the same menu is still downloading', async () => {
    const { download, link } = mountLink({ href: '/mars/analysis' });
    download.analysis.mockImplementationOnce(() => [Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/analysis.js')), never()]);
    rest(link);
    act(() => { vi.advanceTimersByTime(50); });
    await settle();
    leave(link);
    rest(link);
    act(() => { vi.advanceTimersByTime(50); });
    expect(download.analysis).toHaveBeenCalledTimes(2);
  });

  it('a Host runner that starts nothing leaves the menu for a later rest', () => {
    const { download, host, link } = mountLink({ href: '/mars/analysis' });
    host.mockImplementationOnce(() => {});
    rest(link);
    act(() => { vi.advanceTimersByTime(50); });
    expect(download.analysis).not.toHaveBeenCalled();
    leave(link);
    rest(link);
    act(() => { vi.advanceTimersByTime(50); });
    expect(download.analysis).toHaveBeenCalledOnce();
  });

  it('the caller handlers still run', () => {
    const onPointerEnter = vi.fn(), onPointerLeave = vi.fn(), onFocus = vi.fn(), onBlur = vi.fn();
    const { link } = mountLink({ href: '/mars/analysis', onPointerEnter, onPointerLeave, onFocus, onBlur });
    rest(link); leave(link);
    act(() => { fireEvent.focus(link); }); act(() => { fireEvent.blur(link); });
    expect(onPointerEnter).toHaveBeenCalledOnce();
    expect(onPointerLeave).toHaveBeenCalledOnce();
    expect(onFocus).toHaveBeenCalledOnce();
    expect(onBlur).toHaveBeenCalledOnce();
  });

  /** What the Host puts on its runner to add the shell chunks a menu's route draws. */
  const withShellParts = (host: Ahead) => {
    const parts = vi.fn<(menu: { id: string }) => readonly Promise<unknown>[]>(() => [never()]);
    Object.defineProperty(host, Symbol.for('platform:link-shell-downloads'), { value: parts });
    return parts;
  };

  it('a rest on a link to a menu without code of its own starts the Host shell list for that menu once', () => {
    const { host, link } = mountLink({ href: '/mars/plain' });
    const parts = withShellParts(host);
    rest(link);
    act(() => { fireEvent.focus(link); });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(parts).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'plain' }));
  });

  it('the shell list starts beside the menu download', () => {
    const { host, download, link } = mountLink({ href: '/mars/analysis' });
    const parts = withShellParts(host);
    rest(link);
    act(() => { vi.advanceTimersByTime(50); });
    expect(download.analysis).toHaveBeenCalledOnce();
    expect(parts).toHaveBeenCalledOnce();
  });

  it.each([
    ['the menu already open', '/mars/source', false],
    ['the person asking the browser to save data', '/mars/analysis', true],
  ])('no shell list for %s', (_name, href, saveData) => {
    if (saveData) Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true });
    try {
      const { host, link } = mountLink({ href });
      const parts = withShellParts(host);
      rest(link);
      act(() => { vi.advanceTimersByTime(5000); });
      expect(parts).not.toHaveBeenCalled();
    } finally { delete (navigator as { connection?: unknown }).connection; }
  });

  it('no shell list once the session is no longer the one the link was drawn for', () => {
    const f = fixtureAhead();
    const parts = withShellParts(f.host);
    const adapter = fixture(ANALYST);
    window.history.replaceState(null, '', '/mars/source');
    render(<I18nProvider><PlatformProvider downloadAhead={f.host} adapter={adapter} registry={f.reg}><PlatformLink data-testid="link" href="/mars/analysis">link</PlatformLink></PlatformProvider></I18nProvider>);
    const next = { ...adapter.session() };
    rest(screen.getByTestId('link'));
    vi.spyOn(adapter, 'session').mockReturnValue(next);
    act(() => { vi.advanceTimersByTime(50); });
    expect(f.host).toHaveBeenCalledOnce();
    expect(parts).not.toHaveBeenCalled();
    expect(f.download.analysis).not.toHaveBeenCalled();
  });
});
