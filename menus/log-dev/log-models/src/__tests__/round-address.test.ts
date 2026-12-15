// @vitest-environment jsdom
import { Cpu } from 'lucide-react';
import { buildQuery, emptyGlobal, groupId, parseQuery, spaceId } from '@ap/contracts';
import { createBasePathLocation, createRegistry, pathFor } from '@ap/kernel';
import { expect, it } from 'vitest';
import { manifests } from '../index';
import { mapLegacyRoundAddress } from '../round-address';

const project = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const round = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const request = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const attempt = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const row = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const node = `v/${project}/p/none/m/${round}/s/${request}`;
const registry = createRegistry({
  spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('log-dev') }],
  menus: manifests,
});
const destination = registry.menuById('log-model-project');
const legacy = registry.menuById('log-model-round');
const canon = pathFor(legacy, { projectId: project, roundId: round });
const alias = `/log/models/${project.toUpperCase()}/rounds/${round.toUpperCase()}`;
const global = { ...emptyGlobal, scopeId: 'synthetic-scope' };
const sourceFilters = {
  sourceLogType: 'type', sourceModule: 'module', sourceEvent: 'event', sourceContextKey: 'key',
  sourceContextValue: 'value #42', sourceText: 'literal // evidence?',
};

it('maps old canonical and alias round addresses to the same project and exact round (bare v1)', () => {
  const expected = pathFor(destination, { projectId: project }) + buildQuery(emptyGlobal, [
    ['round', round], ['stage', 'validate'], ['view', 'verify'],
  ]);
  expect(mapLegacyRoundAddress(registry, canon)).toBe(expected);
  expect(mapLegacyRoundAddress(registry, alias + '?v=1')).toBe(expected);
});

it.each([
  { page: {}, view: 'verify', stage: 'validate' },
  { page: { view: 'verify', result: 'FAIL', required: 'true', sort: 'result', rulesPage: '2', rule: row }, view: 'verify', stage: 'validate' },
  { page: { issue: row }, view: 'verify', stage: 'validate' },
  { page: { view: 'history', requestsPage: '3' }, view: 'history', stage: 'validate' },
  { page: { view: 'diagnostics', diagnostic: 'producer:key:part', diagnosticRule: row }, view: 'diagnostics', stage: 'validate' },
  { page: { view: 'source', sourceTab: 'raw', sourceFocus: '2:9007199254740991', sourceDrawer: 'record', ...sourceFilters }, view: 'source', stage: 'validate' },
  { page: { view: 'source', sourceTab: 'sequence' }, view: 'source', stage: 'validate' },
  { page: { view: 'discussion' }, view: 'discussion', stage: 'review' },
  { page: { vfItem: 'VF-002' }, view: 'vf-review', stage: 'review' },
  { page: { view: 'vf-review' }, view: 'vf-review', stage: 'review' },
  { page: { view: 'gate' }, view: 'gate', stage: 'review' },
])('maps old canonical and alias round addresses to the same project and exact round ($view, $page)', ({ page, view, stage }) => {
  const search = buildQuery(global, Object.entries({ node, tab: 'history', page: '4', request, attempt, ...page }), [['expand', '1'], ['unknown', 'discarded']]);
  const canonical = mapLegacyRoundAddress(registry, canon + search + '#detail');
  const fromAlias = mapLegacyRoundAddress(registry, alias + search + '#detail');
  expect(canonical).toBe(fromAlias);
  const mapped = new URL(canonical ?? '', location.origin);
  expect(mapped.pathname).toBe(`/log-dev/log-model-project/${project}`);
  expect(mapped.hash).toBe('#detail');
  const parsed = parseQuery(mapped.search, destination.pageKeys);
  expect(parsed.global).toEqual(global);
  expect(Object.fromEntries(parsed.page)).toEqual({ node, request, attempt, ...page, round, stage, view });
  expect(parsed.extras).toEqual([['expand', '1']]);
});

it.each(['?v=2', '?request=one&request=two', '?s=unresolved'])('keeps invalid or unresolved legacy state outside the destination (%s)', search => {
  expect(mapLegacyRoundAddress(registry, canon + search)).toBeNull();
  expect(mapLegacyRoundAddress(registry, '/log/models/invalid/rounds/' + round)).toBeNull();
  expect(mapLegacyRoundAddress(registry, '//outside.invalid' + canon)).toBeNull();
});

it('preserves a Round address from favorites, share and cross-menu return', () => {
  // Favorites reference menu IDs. A saved shared-conditions address or recent visit supplies the concrete path.
  const returnTo = pathFor(registry.menuById('log-validation-requests')) + buildQuery(emptyGlobal, [['request', request]]);
  const search = buildQuery(emptyGlobal, [['view', 'vf-review'], ['request', request], ['attempt', attempt], ['vfItem', 'VF-002'], ['returnTo', returnTo]]);
  const boundary = createBasePathLocation('/deployment');
  window.history.replaceState(null, '', boundary.href(alias + search));
  const stored = boundary.read();
  expect(stored).toBe(alias + search);
  const mapped = mapLegacyRoundAddress(registry, stored!);
  const copied = new URL(boundary.absoluteUrl(mapped!));
  expect(copied.pathname).toBe(`/deployment/log-dev/log-model-project/${project}`);
  expect(copied.searchParams.get('returnTo')).toBe(returnTo);
  expect(copied.searchParams.get('vfItem')).toBe('VF-002');
  const foreignOrigin = mapLegacyRoundAddress(registry, canon + buildQuery(emptyGlobal, [['returnTo', '//outside.invalid']]));
  expect(new URL(foreignOrigin!, location.origin).searchParams.has('returnTo')).toBe(false);
});

it.each([
  ['unregistered', '/missing?v=1'],
  ['another Scope', '/log-dev/log-validation-requests?v=1&scopeId=PHOTO'],
  ['an unproved short origin', '/log-dev/log-validation-requests?s=0000000000000000'],
  ['a hidden entry', canon],
])('drops %s return without changing the Round selection', (_case, returnTo) => {
  const address = canon + buildQuery(emptyGlobal, [['request', request], ['attempt', attempt], ['vfItem', 'VF-002'], ['returnTo', returnTo]]);
  const mapped = new URL(mapLegacyRoundAddress(registry, address)!, location.origin);
  expect(Object.fromEntries(mapped.searchParams)).toMatchObject({ round, request, attempt, vfItem: 'VF-002' });
  expect(mapped.searchParams.has('returnTo')).toBe(false);
});
