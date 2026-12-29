import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, type MenuMeta } from '@ap/contracts';
import { createMockAdapter } from '../adapter';
import { defineMockEndpoint, MockRegistrationError } from '../query/endpoints';
import { getRole, setRole, setScenario } from '../server';
import type { RoleId } from '../world';

type Params = { key: string };
type Answer = { value: string } | null;

const menu: MenuMeta = {
  id: 'owner', group: groupId('analytics'), label: { ko: '메뉴', en: 'Menu' }, description: { ko: '', en: '' }, path: '/owner',
  permission: 'platform:view', requiresScope: false, context: {
    time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported',
    lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
  }, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
};
const spec = defineEndpoint<Params, Answer>({
  id: 'owner.file', menuId: 'owner', paramKeys: { key: true }, permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
});
const seeded: Record<string, string> = { stored: 'seeded value' };
const probeSample = vi.fn(({ params }: { params: Params }): Answer => ({ value: `sample for ${params.key}` }));
const endpoint = defineMockEndpoint(spec, {
  mart: false,
  isEmpty: data => data === null,
  handle: ({ params }) => (seeded[params.key] ? { value: seeded[params.key]! } : null),
  probeSample,
});
const rowsSpec = defineEndpoint<Params, string[]>({
  id: 'owner.rows', menuId: 'owner', paramKeys: { key: true }, permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
});
const rowsSample = vi.fn((): string[] => ['sample row']);
// `!data.length` also reads the malformed scenario's `{}` as empty, so only the scenario guard keeps the sample out.
const rows = defineMockEndpoint(rowsSpec, { isEmpty: data => !data.length, handle: () => [], probeSample: rowsSample });
const read = (adapter: ReturnType<typeof createMockAdapter>, key: string) => adapter.menuQuery({ endpoint: spec.id, context: {}, params: { key } });

let previousRole: RoleId;
beforeEach(() => { previousRole = getRole(); setRole('engineer'); setScenario('normal'); probeSample.mockClear(); rowsSample.mockClear(); });
afterEach(() => { setScenario('normal'); setRole(previousRole); });

describe('probe samples', () => {
  it('stay off by default: a seeded empty read answers empty and the sample never runs', async () => {
    const adapter = createMockAdapter({ endpoints: [endpoint], registry: { menus: [menu] } });
    expect(await read(adapter, 'missing')).toMatchObject({ outcome: 'empty', data: null });
    expect(probeSample).not.toHaveBeenCalled();
  });

  it('answer a seeded empty read with the declared sample when the adapter opts in', async () => {
    const adapter = createMockAdapter({ endpoints: [endpoint], registry: { menus: [menu] }, probeSamples: true });
    expect(await read(adapter, 'missing')).toMatchObject({ outcome: 'ok', data: { value: 'sample for missing' } });
  });

  it('keep a seeded answer that is not empty', async () => {
    const adapter = createMockAdapter({ endpoints: [endpoint], registry: { menus: [menu] }, probeSamples: true });
    expect(await read(adapter, 'stored')).toMatchObject({ outcome: 'ok', data: { value: 'seeded value' } });
    expect(probeSample).not.toHaveBeenCalled();
  });

  it.each(['empty', 'too_large', 'forbidden'] as const)('leave a forced %s outcome in charge', async outcome => {
    const adapter = createMockAdapter({
      endpoints: [endpoint], registry: { menus: [menu] }, probeSamples: true, endpointOutcomes: new Map([[spec.id, outcome]]),
    });
    expect(await read(adapter, 'missing')).toMatchObject({ outcome, data: null });
    expect(probeSample).not.toHaveBeenCalled();
  });

  it('replace a mart read whose seed answers empty under the normal scenario', async () => {
    const adapter = createMockAdapter({ endpoints: [rows], registry: { menus: [menu] }, probeSamples: true });
    expect(await adapter.menuQuery({ endpoint: rowsSpec.id, context: {}, params: { key: 'any' } })).toMatchObject({ outcome: 'ok', data: ['sample row'] });
  });

  it.each([
    { scenario: 'empty', outcome: 'empty', data: [] },
    { scenario: 'malformed', outcome: 'ok', data: {} },
  ] as const)('leave the answer of the global $scenario scenario alone', async ({ scenario, outcome, data }) => {
    const adapter = createMockAdapter({ endpoints: [rows], registry: { menus: [menu] }, probeSamples: true });
    setScenario(scenario);
    expect(await adapter.menuQuery({ endpoint: rowsSpec.id, context: {}, params: { key: 'any' } })).toMatchObject({ outcome, data });
    expect(rowsSample).not.toHaveBeenCalled();
  });

  it('keep the opt-in an adapter was created with when the caller later changes its options object', async () => {
    const options = { endpoints: [endpoint], registry: { menus: [menu] }, probeSamples: false };
    const adapter = createMockAdapter(options);
    options.probeSamples = true;
    expect(await read(adapter, 'missing')).toMatchObject({ outcome: 'empty', data: null });
    expect(probeSample).not.toHaveBeenCalled();
  });

  it('reject a sample on a read that declares no empty answer, since it could never apply', () => {
    const noEmpty = defineMockEndpoint(spec, { mart: false, handle: () => null, probeSample });
    expect(() => createMockAdapter({ endpoints: [noEmpty], registry: { menus: [menu] } })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [noEmpty], registry: { menus: [menu] } })).toThrow('owner.file: probeSample needs isEmpty');
  });

  it('answers the malformed envelope when an ordinary isEmpty callback requires the declared shape and does not double-check isEmpty', async () => {
    type Shaped = { current: string[] };
    const shapedSpec = defineEndpoint<Params, Shaped>({
      id: 'owner.shaped', menuId: 'owner', paramKeys: { key: true }, permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
    });
    const isEmpty = vi.fn((data: Shaped) => data.current.length === 0);
    const shapedSample = vi.fn((): Shaped => ({ current: ['sample'] }));
    const shaped = defineMockEndpoint(shapedSpec, {
      isEmpty,
      handle: () => ({ current: ['seeded'] }),
      probeSample: shapedSample,
    });
    const req = { endpoint: shapedSpec.id, context: {}, params: { key: 'any' } };

    const plainAdapter = createMockAdapter({ endpoints: [shaped], registry: { menus: [menu] } });
    expect(await plainAdapter.menuQuery(req)).toMatchObject({ outcome: 'ok', data: { current: ['seeded'] } });
    expect(isEmpty).toHaveBeenCalledTimes(1);

    isEmpty.mockClear();
    setScenario('malformed');
    expect(await plainAdapter.menuQuery(req)).toMatchObject({ outcome: 'ok', data: {} });
    expect(isEmpty).not.toHaveBeenCalled();

    const probeAdapter = createMockAdapter({ endpoints: [shaped], registry: { menus: [menu] }, probeSamples: true });
    expect(await probeAdapter.menuQuery(req)).toMatchObject({ outcome: 'ok', data: {} });
    expect(isEmpty).not.toHaveBeenCalled();
    expect(shapedSample).not.toHaveBeenCalled();
  });
});
