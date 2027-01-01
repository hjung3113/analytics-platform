import { House } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { createRegistry } from '@ap/kernel';
import { noContext, testSpace } from '@ap/kernel/testing';
import { carrySetId, emptyGlobal, groupId, spaceId, type GlobalContext } from '@ap/contracts';
import { freezeVocContext, type VocFreezeInput } from '../vocContext';
import { buildShareLink } from '../../context/shareLink';

const menu = (id: string, label: string, path: string) => ({
  id, group: groupId('overview'), primary: id === 'home', label: { ko: label, en: label }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: noContext, pageType: 'overview' as const, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['granularity', 'focus', 'q'],
});
const registry = createRegistry({
  spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [
    { ...menu('home', '홈', '/'), pageKeys: [] },
    menu('prod', '생산성', '/p/:id'),
  ],
});
const absoluteUrl = (url: string) => `https://app.test${url}`;
const GLOBAL: GlobalContext = {
  ...emptyGlobal, scopeId: 'MEM', from: '2026-10-20T09:00:00', to: '2026-10-23T18:00:00', condition: { area: ['A', 'B'] }, membershipBasis: 'asOf',
  selection: ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7'], lineNames: ['L1'], metricId: 'oee', metricVersion: '3',
};
const input = (over: Partial<VocFreezeInput> = {}): VocFreezeInput => ({
  route: { menu: registry.menus.find(entry => entry.path === '/mars/prod/:id')!, params: { id: '7' }, viaAlias: false }, platformScreen: null, global: GLOBAL,
  page: [['granularity', 'day'], ['focus', 'E-9'], ['q', 'x']], absoluteUrl, registry, lang: 'ko', axes: [], asOf: '그 시점 소속', ...over,
});

describe('freezeVocContext (ADR-0070 decision 5)', () => {
  it('lists the chips in order with their labels, collapsing unnamed page keys into one chip and capping long value lists', () => {
    const context = freezeVocContext(input());
    expect(context.items.map(item => item.id)).toEqual(['menu', 'page-conditions', 'period', 'global:lineNames', 'global:condition', 'global:selection', 'global:metricId', 'global:scopeId']);
    expect(Object.fromEntries(context.items.map(item => [item.id, [item.label, item.value]]))).toEqual({
      menu: ['화면', '분석 · 생산성'],
      'page-conditions': ['화면 조건', '3개 · 주소에 포함'],
      period: ['기간', '2026-10-20 09:00 – 2026-10-23 18:00'],
      'global:lineNames': ['Line', 'L1'],
      'global:condition': ['설비 그룹 조건', 'area: A, B · 그 시점 소속'],
      'global:selection': ['설비 선택', 'e1, e2, e3, e4, e5 외 2개'],
      'global:metricId': ['지표·버전', 'oee v3'],
      'global:scopeId': ['Scope', 'MEM'],
    });
    expect([context.spaceId, context.menuId]).toEqual(['mars', 'prod']);
  });

  it('rebuilds the address from every kept key, as an absolute URL of the route path', () => {
    const url = new URL(freezeVocContext(input()).href!);
    expect(url.origin + url.pathname).toBe('https://app.test/mars/prod/7');
    const params = url.searchParams;
    expect([params.get('granularity'), params.get('focus'), params.get('q'), params.get('from'), params.get('to'), params.get('scopeId'), params.get('metricId'), params.get('metricVersion'), params.get('membershipBasis')])
      .toEqual(['day', 'E-9', 'x', '2026-10-20T09:00:00', '2026-10-23T18:00:00', 'MEM', 'oee', '3', 'asOf']);
    expect(params.getAll('selectedEquipmentIds')).toHaveLength(7);
    expect(params.get('equipmentGroup')).toContain('"area"');
  });

  it.each([
    [{ platformScreen: 'board' as const, route: null }],
    [{ platformScreen: 'board' as const }],
  ])('freezes only the analysis board on the board screen (%j)', over => {
    expect(freezeVocContext(input(over))).toEqual({ items: [{ id: 'menu', label: '화면', value: '분석 보드' }], href: null, spaceId: null, menuId: null, carried: {}, traceId: null, errorMenuId: null });
  });

  it('carries the frozen values of the carry set page keys, including a removed chip, and none when the menu has no set', () => {
    const carrying = createRegistry({
      carrySets: [{ id: carrySetId('s'), pageKeys: ['q'] }],
      spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'home' })],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [{ ...menu('home', '홈', '/'), pageKeys: ['q'], carrySet: carrySetId('s') }, { ...menu('prod', '생산성', '/p/:id'), pageKeys: ['q'], carrySet: carrySetId('s') }],
    });
    const carried = (removed?: string[]) => freezeVocContext(input({ registry: carrying, route: { menu: carrying.menus.find(entry => entry.path === '/mars/prod/:id')!, params: { id: '7' }, viaAlias: false } }), new Set(removed)).carried;
    expect(carried()).toEqual({ q: 'x' });
    expect(carried(['page-conditions'])).toEqual({ q: 'x' });
    expect(freezeVocContext(input()).carried).toEqual({});
  });

  it('drops returnTo: no chip, not in the address, not in carried (navigation state, #760)', () => {
    const carrying = createRegistry({
      carrySets: [{ id: carrySetId('s'), pageKeys: ['q', 'returnTo'] }],
      spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'home' })],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [{ ...menu('home', '홈', '/'), pageKeys: ['q', 'returnTo'], carrySet: carrySetId('s') }, { ...menu('prod', '생산성', '/p/:id'), pageKeys: ['q', 'returnTo'], carrySet: carrySetId('s') }],
    });
    const context = freezeVocContext(input({ registry: carrying, page: [['q', 'x'], ['returnTo', '/origin?v=1']], route: { menu: carrying.menus.find(entry => entry.path === '/mars/prod/:id')!, params: { id: '7' }, viaAlias: false } }));
    expect(context.items.map(item => item.id)).not.toContain('page:returnTo');
    expect(new URL(context.href!).searchParams.has('returnTo')).toBe(false);
    expect(context.carried).toEqual({ q: 'x' });
  });

  it.each([
    ['the screen-conditions chip', ['page-conditions'], ['granularity', 'focus', 'q']],
    ['the period chip', ['period'], ['from', 'to']],
    ['the metric chip (the pair goes together)', ['global:metricId'], ['metricId', 'metricVersion']],
    ['the condition chip (its basis goes with it)', ['global:condition'], ['equipmentGroup', 'membershipBasis']],
  ])('removing %s leaves its keys out of items and href', (_name, removed, absent) => {
    const context = freezeVocContext(input(), new Set(removed));
    expect(context.items.some(item => removed.includes(item.id))).toBe(false);
    const params = new URL(context.href!).searchParams;
    for (const key of absent) expect(params.has(key)).toBe(false);
    if (!removed.includes('page-conditions')) expect(params.get('granularity')).toBe('day');
  });

  it('removing the menu chip drops the address but keeps the defaults-only space and menu ids', () => {
    expect(freezeVocContext(input(), new Set(['menu']))).toMatchObject({ href: null, spaceId: 'mars', menuId: 'prod' });
  });

  it('keeps the membership basis with the PRC groups when there is no Condition', () => {
    const global = { ...GLOBAL, condition: null, prcGroups: ['G1'] };
    expect(new URL(freezeVocContext(input({ global })).href!).searchParams.get('membershipBasis')).toBe('asOf');
    expect(new URL(freezeVocContext(input({ global }), new Set(['global:prcGroups'])).href!).searchParams.has('membershipBasis')).toBe(false);
  });

  it('reads the Condition with axis names and marks the as-of basis like the board header', () => {
    const axes = [{ id: 'area', label: { ko: '구역', en: 'Area' }, membershipHistory: true }];
    const chips = (over: Partial<VocFreezeInput>) => Object.fromEntries(freezeVocContext(input({ axes, ...over })).items.map(item => [item.id, item.value]));
    const chip = (over: Partial<VocFreezeInput>) => chips(over)['global:condition'];
    expect(chip({})).toBe('구역: A, B · 그 시점 소속');
    expect(chip({ global: { ...GLOBAL, membershipBasis: null } })).toBe('구역: A, B');
    expect(chips({ global: { ...GLOBAL, condition: null, prcGroups: ['G1'] } })['global:prcGroups']).toBe('G1 · 그 시점 소속');
  });
});

describe('freezeVocContext repro link', () => {
  it('is the shared conditions link of the kept state, not a separate serialization', () => {
    const route = { menu: registry.menus.find(entry => entry.path === '/mars/prod/:id')!, params: { id: '7' }, viaAlias: false };
    const page: [string, string][] = [['granularity', 'day'], ['returnTo', '/origin?v=1']];
    const shared = buildShareLink({ kind: 'conditions', route, global: GLOBAL, page, absoluteUrl });
    expect(shared.ok).toBe(true);
    expect(freezeVocContext(input({ page })).href).toBe((shared as { href: string }).href);
  });
});

describe('freezeVocContext from an error view (#606)', () => {
  const error = { traceId: 'client-abc-123', menuId: 'prod', menuLabel: '생산성' };

  it('keeps only the trace when the menu route is gone', () => {
    expect(freezeVocContext(input({ route: null, error }))).toEqual({
      items: [{ id: 'trace', label: '추적 번호', value: error.traceId }],
      href: null, spaceId: null, menuId: null, carried: {}, traceId: error.traceId, errorMenuId: null,
    });
  });

  it('adds the trace and menu chips after the screen chips and attaches their ids', () => {
    const context = freezeVocContext(input({ error }));
    expect(context.items.slice(-2)).toEqual([{ id: 'trace', label: '추적 번호', value: 'client-abc-123' }, { id: 'error-menu', label: '메뉴', value: '생산성' }]);
    expect([context.traceId, context.errorMenuId]).toEqual(['client-abc-123', 'prod']);
  });

  it('removes each chip on its own, and the trace chip drops traceId', () => {
    const noTrace = freezeVocContext(input({ error }), new Set(['trace']));
    expect([noTrace.traceId, noTrace.errorMenuId, noTrace.items.map(item => item.id).includes('trace')]).toEqual([null, 'prod', false]);
    const noMenu = freezeVocContext(input({ error }), new Set(['error-menu']));
    expect([noMenu.traceId, noMenu.errorMenuId, noMenu.items.map(item => item.id).includes('error-menu')]).toEqual(['client-abc-123', null, false]);
  });

  it('keeps the trace and menu when the screen chip is removed, and the address goes', () => {
    const context = freezeVocContext(input({ error }), new Set(['menu']));
    expect(context.href).toBeNull();
    expect(context.items.map(item => item.id)).toEqual(expect.arrayContaining(['trace', 'error-menu']));
    expect([context.traceId, context.errorMenuId]).toEqual(['client-abc-123', 'prod']);
  });

  it('leaves both ids null without an error (the rail path)', () => {
    const context = freezeVocContext(input());
    expect([context.traceId, context.errorMenuId]).toEqual([null, null]);
    expect(context.items.map(item => item.id).filter(id => id === 'trace' || id === 'error-menu')).toEqual([]);
  });

  it('labels the chips in English', () => {
    expect(freezeVocContext(input({ lang: 'en', error })).items.slice(-2).map(item => item.label)).toEqual(['Trace ID', 'Menu']);
  });
});

describe('freezeVocContext page key naming rule (#4694 C2, C3)', () => {
  it.each([
    ['ko', '보기', '화면 조건', '2개 · 주소에 포함'],
    ['en', 'View', 'Screen conditions', '2 · in the address'],
  ] as const)('names only platform-applied keys and groups other keys into one neutral chip in %s', (lang, viewLabel, otherLabel, otherValue) => {
    const richRegistry = createRegistry({
      spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'home' })],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [{
        ...menu('home', '분석', '/a'),
        context: { ...noContext, condition: 'apply' },
        pageKeys: ['step', 'preset', 'tab', 'sub', 'severity', 'mine', 'q'],
        contextResetKeys: ['step'],
        drill: { levels: [{ key: 'step', label: { ko: '단계', en: 'Step' }, valueLabel: (v, l) => l === 'ko' ? `모듈 ${v}` : `Module ${v}` }] },
        conditionPresets: [{ id: 'eq', label: { ko: '설비 기준', en: 'By equipment' }, axes: ['maker'] }, { id: 'org', label: { ko: '조직 기준', en: 'By org' }, axes: ['team'] }],
        conditionPreset: { key: 'preset', default: 'eq' },
        navViews: [{ id: 'unassigned', label: { ko: '미배정', en: 'Unassigned' }, page: { tab: 'unassigned', sub: 'open' } }],
        pageConditions: { categories: [{ id: 'sev', label: { ko: '심각도', en: 'Severity' }, kind: { type: 'select', key: 'severity', options: { static: [{ value: 'high', label: { ko: '높음', en: 'High' } }] } } }] },
      }],
    });
    const route = { menu: richRegistry.menus[0]!, params: {}, viaAlias: false };
    const page: [string, string][] = [['step', 'PM1'], ['preset', 'org'], ['tab', 'unassigned'], ['sub', 'open'], ['severity', 'high'], ['mine', 'true'], ['q', 'error']];
    const context = freezeVocContext(input({ registry: richRegistry, route, page, lang }));
    const byId = Object.fromEntries(context.items.map(item => [item.id, [item.label, item.value]]));
    expect(byId['page:step']).toEqual([lang === 'ko' ? '단계' : 'Step', lang === 'ko' ? '모듈 PM1' : 'Module PM1']);
    expect(byId['page:preset']).toEqual([lang === 'ko' ? '설비 그룹 조건' : 'Group condition', lang === 'ko' ? '조직 기준' : 'By org']);
    expect(byId['nav-view']).toEqual([viewLabel, lang === 'ko' ? '미배정' : 'Unassigned']);
    expect(byId['page:severity']).toEqual([lang === 'ko' ? '심각도' : 'Severity', lang === 'ko' ? '높음' : 'High']);
    expect(byId['page-conditions']).toEqual([otherLabel, otherValue]);
    // No wire key or wire value leaks into any chip.
    const serializedChips = context.items.map(item => `${item.label}:${item.value}`).join(' ');
    for (const raw of ['mine', 'true', 'error', 'tab', 'sub', 'unassigned']) expect(serializedChips).not.toContain(raw);
    // Handler still receives every raw wire key and value in href.
    const params = new URL(context.href!).searchParams;
    expect([params.get('step'), params.get('preset'), params.get('tab'), params.get('sub'), params.get('severity'), params.get('mine'), params.get('q')])
      .toEqual(['PM1', 'org', 'unassigned', 'open', 'high', 'true', 'error']);

    // Removing the neutral chip drops all unnamed keys while keeping named chips and href working.
    const withoutOther = freezeVocContext(input({ registry: richRegistry, route, page, lang }), new Set(['page-conditions']));
    const withoutOtherParams = new URL(withoutOther.href!).searchParams;
    expect([withoutOtherParams.has('mine'), withoutOtherParams.has('q')]).toEqual([false, false]);
    expect([withoutOtherParams.get('tab'), withoutOtherParams.get('sub'), withoutOtherParams.get('step')]).toEqual(['unassigned', 'open', 'PM1']);

    // Removing the sidebar view chip drops all keys of that navView.
    const withoutView = freezeVocContext(input({ registry: richRegistry, route, page, lang }), new Set(['nav-view']));
    const withoutViewParams = new URL(withoutView.href!).searchParams;
    expect([withoutViewParams.has('tab'), withoutViewParams.has('sub')]).toEqual([false, false]);
    expect([withoutViewParams.get('mine'), withoutViewParams.get('q')]).toEqual(['true', 'error']);
  });

  it('does not show a sidebar view chip when only part of its page matches, and never shows unknown preset or wire values', () => {
    const partialRegistry = createRegistry({
      spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'home' })],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [{
        ...menu('home', '분석', '/a'),
        context: { ...noContext, condition: 'apply' },
        pageKeys: ['preset', 'tab', 'sub'],
        conditionPresets: [{ id: 'eq', label: { ko: '설비 기준', en: 'By equipment' }, axes: ['maker'] }, { id: 'org', label: { ko: '조직 기준', en: 'By org' }, axes: ['team'] }],
        conditionPreset: { key: 'preset', default: 'eq' },
        navViews: [{ id: 'unassigned', label: { ko: '미배정', en: 'Unassigned' }, page: { tab: 'unassigned', sub: 'open' } }],
      }],
    });
    const route = { menu: partialRegistry.menus[0]!, params: {}, viaAlias: false };
    const context = freezeVocContext(input({ registry: partialRegistry, route, page: [['preset', 'unknown'], ['tab', 'unassigned']], lang: 'ko' }));
    const byId = Object.fromEntries(context.items.map(item => [item.id, [item.label, item.value]]));
    expect(byId['nav-view']).toBeUndefined();
    expect(byId['page:preset']).toBeUndefined();
    expect(byId['page-conditions']).toEqual(['화면 조건', '2개 · 주소에 포함']);
    const params = new URL(context.href!).searchParams;
    expect([params.get('preset'), params.get('tab')]).toEqual(['unknown', 'unassigned']);
  });
});
