import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type ApiResponse, type MenuQuery, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';
import { useProtectedRead, type ProtectedRead, type ProtectedReadOptions } from '../protected-read';

type Params = { id: string };
type Row = { name: string };
const endpoint = defineEndpoint<Params, Row>({
  id: 'fixture.single', menuId: 'home', paramKeys: { id: true }, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: ['collection'], mergeTimeDomain: false,
});
const label = { ko: '홈', en: 'Home' };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: false,
    context: {
      time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'apply',
      selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
    },
    pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['view'],
    conditionPresets: [{ id: 'a', label, axes: ['team'] }, { id: 'b', label, axes: ['maker'] }],
    conditionPreset: { key: 'view', default: 'a' },
  }],
});

const equipmentAxes = ['team', 'maker'].map(id => ({ id, label, membershipHistory: false }));

const ok = (name: string): ApiResponse<Row> =>
  ({ outcome: 'ok', data: { name }, assessments: [{ kind: 'collection', state: 'clear' }], trust: null, correlationId: name });
const failed = (outcome: 'forbidden' | 'too_large' | 'error' | 'timeout'): ApiResponse<Row> =>
  ({ outcome, data: null, assessments: [], trust: null, correlationId: outcome, message: outcome });

type Inputs = ProtectedReadOptions & { id?: string };
type Commit = { inputs: Inputs; read: ProtectedRead<Row> };

function mount(answer: (call: number) => ApiResponse<Row> | Promise<ApiResponse<Row>>, {
  spec = endpoint, initial = {}, validateScope = async () => ({ status: 'valid', grantedRooms: [] }),
}: { spec?: typeof endpoint; initial?: Inputs; validateScope?: PlatformAdapter['validateScope'] } = {}) {
  const requests: MenuQuery[] = [];
  const commits: Commit[] = [];
  const session = testSession(['platform:view']);
  const adapter = testAdapter({
    session: () => session,
    validateScope,
    menuQuery: async request => {
      requests.push(request);
      return await answer(requests.length) as ApiResponse<never>;
    },
  });
  let platform!: ReturnType<typeof useHostPlatform>;
  function Probe({ inputs }: { inputs: Inputs }) {
    const host = useHostPlatform();
    const { id = 'one', ...options } = inputs;
    const read = useProtectedRead(spec, { id }, options);
    useLayoutEffect(() => {
      platform = host;
      commits.push({ inputs, read });
    });
    return null;
  }
  const tree = (inputs: Inputs) => (
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={equipmentAxes}><Probe inputs={inputs} /></PlatformProvider>
    </I18nProvider>
  );
  const view = render(tree(initial));
  const read = () => commits.at(-1)!.read;
  return {
    requests, commits, read,
    platform: () => platform,
    /** Re-renders with new inputs and returns every commit that saw them, the first one included. */
    show: (inputs: Inputs) => {
      view.rerender(tree(inputs));
      return commits.filter(commit => commit.inputs === inputs).map(commit => commit.read);
    },
    bump: (id: string) => act(() => platform.refreshEpochs.bump([id])),
    answered: (name: string) => waitFor(() => expect(read()).toMatchObject({ status: 'answered', data: { name } })),
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('protected single read', () => {
  it('hides the answer in the render that closes `enabled` and reads again when it reopens', async () => {
    const f = mount(call => ok(`answer ${call}`));
    await f.answered('answer 1');
    expect(f.read().completedAt).not.toBeNull();

    const closed = f.show({ enabled: false });
    expect(closed.map(read => read.status)).toEqual(closed.map(() => 'loading'));
    expect(closed[0]).toMatchObject({ requestReady: true, completedAt: null });
    expect(closed[0]).not.toHaveProperty('response');
    act(() => f.read().retry());
    await act(async () => {});
    expect(f.requests).toHaveLength(1);

    const reopened = f.show({ enabled: true });
    expect(reopened[0]!.status).toBe('loading');
    await f.answered('answer 2');
    expect(f.requests).toHaveLength(2);
  });

  it('hides the answer while the Scope is validated again, then reads again', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    type Validation = Awaited<ReturnType<PlatformAdapter['validateScope']>>;
    let release: (value: Validation) => void = () => {};
    let held: Promise<Validation> = Promise.resolve({ status: 'valid', grantedRooms: [] });
    const f = mount(call => ok(`answer ${call}`), { spec: { ...endpoint, requiresScope: true }, validateScope: () => held });
    await f.answered('answer 1');

    held = new Promise(resolve => { release = resolve; });
    const before = f.commits.length;
    await act(async () => f.platform().retryScope());
    const waiting = f.commits.slice(before).map(({ read }) => read).filter(read => !read.requestReady);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every(read => read.status === 'loading')).toBe(true);
    expect(f.read()).toMatchObject({ status: 'loading', requestReady: false });
    expect(f.requests).toHaveLength(1);

    await act(async () => release({ status: 'valid', grantedRooms: [] }));
    await f.answered('answer 2');
    expect(f.requests).toHaveLength(2);
  });

  it.each([
    ['forbidden', 'denied'], ['too_large', 'error'], ['error', 'error'], ['timeout', 'error'],
  ] as const)('reports %s as %s with its response', async (outcome, status) => {
    const response = failed(outcome);
    const f = mount(() => response);
    await waitFor(() => expect(f.read().status).toBe(status));
    expect(f.read()).toMatchObject({ response: { outcome, correlationId: outcome } });
    expect(f.read()).not.toHaveProperty('data');
  });

  it('answers an `empty` response without data with null', async () => {
    const f = mount(() => ({ ...ok('none'), outcome: 'empty', data: null }));
    await waitFor(() => expect(f.read().status).toBe('answered'));
    expect(f.read()).toMatchObject({ data: null, response: { outcome: 'empty' } });
  });

  it.each([
    { part: '`readKey`', change: { readKey: 'b' } },
    { part: 'params', change: { readKey: 'a', id: 'two' } },
  ])('hides the earlier answer and reads again when $part changes', async ({ change }) => {
    const f = mount(call => ok(`answer ${call}`), { initial: { readKey: 'a' } });
    await f.answered('answer 1');
    expect(f.show(change)[0]!.status).toBe('loading');
    await f.answered('answer 2');
    expect(f.requests.map(({ params }) => params)).toEqual([{ id: 'one' }, { id: change.id ?? 'one' }]);
  });

  it('hides the earlier answer when a Condition preset changes the Context the endpoint receives', async () => {
    const f = mount(call => ok(`answer ${call}`), { spec: { ...endpoint, context: { condition: 'apply' } } });
    await f.answered('answer 1');
    act(() => f.platform().setGlobal({ condition: { team: ['T1'], maker: ['M1'] } }));
    await waitFor(() => expect(f.requests.at(-1)?.context.condition).toEqual({ team: ['T1'] }));
    await waitFor(() => expect(f.read().status).toBe('answered'));
    const sent = f.requests.length;
    act(() => f.platform().setPage({ view: 'b' }));
    await f.answered(`answer ${sent + 1}`);
    expect(f.requests.at(-1)?.context.condition).toEqual({ maker: ['M1'] });
  });

  it('reads again when its own or an added endpoint is invalidated, and counts its own once', async () => {
    const watch = { alsoInvalidatedBy: ['fixture.other', endpoint.id] };
    const f = mount(call => ok(`answer ${call}`), { initial: watch });
    await f.answered('answer 1');
    const { refreshEpoch } = f.read();

    f.bump('fixture.unrelated');
    await act(async () => {});
    expect(f.requests).toHaveLength(1);
    f.bump('fixture.other');
    await f.answered('answer 2');
    f.bump(endpoint.id);
    await f.answered('answer 3');
    expect(f.requests).toHaveLength(3);
    expect(f.read().refreshEpoch).toBe(refreshEpoch + 2);
  });

  it('reads again on `retry`, also after a refusal', async () => {
    const f = mount(call => call === 1 ? failed('forbidden') : ok('reopened'));
    await waitFor(() => expect(f.read().status).toBe('denied'));
    act(() => f.read().retry());
    expect(f.read().status).toBe('loading');
    await f.answered('reopened');
    expect(f.requests).toHaveLength(2);
  });

  it('stays without an answer after `cancel` until `retry`', async () => {
    const f = mount(call => call === 1 ? new Promise<never>(() => {}) : ok('second'));
    await waitFor(() => expect(f.requests).toHaveLength(1));
    act(() => f.read().cancel!());
    expect(f.read()).toMatchObject({ status: 'loading', cancelled: true });
    expect(f.read().cancel).toBeUndefined();
    act(() => f.read().retry());
    await f.answered('second');
    expect(f.read().cancelled).toBeUndefined();
  });
});
