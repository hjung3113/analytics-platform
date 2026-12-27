// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, PortError, spaceId, type PlatformAdapter, type SelectionResolution } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, usePlatform } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { at } from '../../test-support';
import { useConfirmedSelections, useResolvedSelection } from '../selection-ports';

const axes = [{ id: 'a', label: { ko: 'A', en: 'A' }, membershipHistory: true }];
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true,
    label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view', requiresScope: true, context: noContext, pageType: 'overview',
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); window.history.replaceState(null, '', '/?scopeId=S'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function fixture(over: Partial<PlatformAdapter>) {
  const session = testSession(['platform:view']);
  return testAdapter({ session: () => session, ...over });
}
function mount(adapter: PlatformAdapter, child: React.ReactNode) {
  return render(<I18nProvider><PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}>{child}</PlatformProvider></I18nProvider>);
}
const okItem = (id: string): SelectionResolution => ({ id, status: 'ok', summary: { equipmentId: id, room: 'R1', axes: {} } });

it('answers ok, unconfirmed (without distinguishing forbidden/not_found/omitted), failed with retry, checking, and empty without a request', async () => {
  let attempt = 0;
  const resolveSelection = vi.fn<PlatformAdapter['resolveSelection']>(async ({ ids }) => {
    if (ids.includes('EQ-FAIL')) {
      attempt += 1;
      if (attempt === 1) throw new Error('network error');
      return { items: ids.map(okItem) };
    }
    return {
      items: ids.flatMap((id): SelectionResolution[] => {
        if (id === 'EQ-OK-1' || id === 'EQ-OK-2') return [okItem(id)];
        if (id === 'EQ-DENY') return [{ id, status: 'forbidden' }];
        if (id === 'EQ-MISS') return [{ id, status: 'not_found' }];
        // EQ-OMIT intentionally omitted from finished answer
        return [];
      }),
    };
  });

  let result: ReturnType<typeof useConfirmedSelections>;
  const lists = [
    [],
    ['EQ-OK-1', 'EQ-OK-2'],
    ['EQ-OK-1', 'EQ-DENY'],
    ['EQ-OK-1', 'EQ-MISS'],
    ['EQ-OK-1', 'EQ-OMIT'],
    ['EQ-FAIL'],
  ] as const;

  function Probe() {
    result = useConfirmedSelections(lists);
    return null;
  }

  const adapter = fixture({ resolveSelection });
  const tree = mount(adapter, <Probe />);
  // Empty list needs no question and is immediately ok.
  expect(result!.confirm([])).toEqual({ status: 'ok', confirmed: new Set() });

  await waitFor(() => expect(result!.results[5]?.status).toBe('failed'));
  expect(result!.results[0]).toEqual({ status: 'ok', confirmed: new Set() });
  expect(result!.results[1]).toEqual({ status: 'ok', confirmed: new Set(['EQ-OK-1', 'EQ-OK-2']) });
  // forbidden, not_found and omitted are all unconfirmed and never told apart.
  expect(result!.results[2]).toEqual({ status: 'unconfirmed', confirmed: new Set(['EQ-OK-1']) });
  expect(result!.results[3]).toEqual({ status: 'unconfirmed', confirmed: new Set(['EQ-OK-1']) });
  expect(result!.results[4]).toEqual({ status: 'unconfirmed', confirmed: new Set(['EQ-OK-1']) });
  expect(result!.results[5]).toEqual({ status: 'failed', confirmed: new Set(), retryable: true });

  // Stable reading when nothing changed.
  const stableBefore = result!;
  tree.rerender(<I18nProvider><PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
  expect(result!).toBe(stableBefore);
  expect(stableBefore.confirm(['EQ-OK-2', 'EQ-OK-1'])).toBe(stableBefore.results[1]);

  // Retry retries the failed list.
  const callsBeforeRetry = resolveSelection.mock.calls.length;
  act(() => result!.retry());
  await waitFor(() => expect(result!.results[5]?.status).toBe('ok'));
  expect(resolveSelection.mock.calls.length).toBeGreaterThan(callsBeforeRetry);
  expect(result!.results[5]).toEqual({ status: 'ok', confirmed: new Set(['EQ-FAIL']) });
});

it('says that asking again cannot help when the port refuses the request itself', async () => {
  const resolveSelection = vi.fn<PlatformAdapter['resolveSelection']>(async () => { throw new PortError('invalid_input', 'refused'); });
  let result: ReturnType<typeof useConfirmedSelections>;
  function Probe() { result = useConfirmedSelections([['EQ-1']]); return null; }
  mount(fixture({ resolveSelection }), <Probe />);
  await waitFor(() => expect(result!.results[0]?.status).toBe('failed'));
  expect(result!.results[0]?.retryable).toBeFalsy();
});

it('keeps reading referentially stable on rerenders when nothing changed and shares cache with useResolvedSelection', async () => {
  const resolveSelection = vi.fn<PlatformAdapter['resolveSelection']>(async ({ ids }) => ({ items: ids.map(okItem) }));
  const adapter = fixture({ resolveSelection });
  const snapshots: ReturnType<typeof useConfirmedSelections>[] = [];
  function Probe({ tick }: { tick: number }) {
    void tick;
    useResolvedSelection(['EQ-SHARED']);
    snapshots.push(useConfirmedSelections([['EQ-SHARED']]));
    return null;
  }
  const tree = mount(adapter, <Probe tick={0} />);
  await waitFor(() => expect(snapshots.at(-1)?.results[0]?.status).toBe('ok'));
  const settled = snapshots.at(-1)!;
  tree.rerender(<I18nProvider><PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}><Probe tick={1} /></PlatformProvider></I18nProvider>);
  expect(snapshots.at(-1)).toBe(settled);
  // Shared cache entry with useResolvedSelection: only 1 request sent.
  expect(resolveSelection).toHaveBeenCalledTimes(1);
});

it('answers checking while Scope is not valid yet and unconfirmed when there is no Scope at all', async () => {
  let finishScope: (v: { status: 'valid'; grantedRooms: string[] }) => void = () => {};
  const resolveSelection = vi.fn<PlatformAdapter['resolveSelection']>(async ({ ids }) => ({ items: ids.map(okItem) }));
  let result: ReturnType<typeof useConfirmedSelections>;
  function Probe() { result = useConfirmedSelections([['EQ-1']]); return null; }

  const tree = mount(fixture({
    validateScope: () => new Promise(resolve => { finishScope = resolve; }),
    resolveSelection,
  }), <Probe />);
  expect(result!.results[0]).toEqual({ status: 'checking', confirmed: new Set() });
  expect(resolveSelection).not.toHaveBeenCalled();

  await act(async () => finishScope({ status: 'valid', grantedRooms: ['R1'] }));
  await waitFor(() => expect(result!.results[0]?.status).toBe('ok'));
  tree.unmount();

  // No Scope at all -> unconfirmed.
  window.history.replaceState(null, '', '/');
  mount(fixture({ resolveSelection }), <Probe />);
  expect(result!.results[0]).toEqual({ status: 'unconfirmed', confirmed: new Set() });
  expect(resolveSelection).toHaveBeenCalledTimes(1);
});

it('adds a second list later without putting the first list back to checking', async () => {
  let resolveSecond: (v: { items: SelectionResolution[] }) => void = () => {};
  const resolveSelection = vi.fn<PlatformAdapter['resolveSelection']>(async ({ ids }) => {
    if (ids.includes('EQ-2')) return new Promise(resolve => { resolveSecond = resolve; });
    return { items: ids.map(okItem) };
  });
  const adapter = fixture({ resolveSelection });
  const firstStatuses: string[] = [];
  let result: ReturnType<typeof useConfirmedSelections>;
  function Probe({ lists }: { lists: readonly (readonly string[])[] }) {
    result = useConfirmedSelections(lists);
    if (result.results[0]) firstStatuses.push(result.results[0].status);
    return null;
  }
  const tree = mount(adapter, <Probe lists={[['EQ-1']]} />);
  await waitFor(() => expect(result!.results[0]?.status).toBe('ok'));
  firstStatuses.length = 0;

  tree.rerender(<I18nProvider><PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}><Probe lists={[['EQ-1'], ['EQ-2']]} /></PlatformProvider></I18nProvider>);
  expect(result!.results[0]?.status).toBe('ok');
  expect(result!.results[1]?.status).toBe('checking');
  expect(firstStatuses).not.toContain('checking');

  await waitFor(() => expect(resolveSelection).toHaveBeenCalledTimes(2));
  await act(async () => resolveSecond({ items: [okItem('EQ-2')] }));
  await waitFor(() => expect(result!.results[1]?.status).toBe('ok'));
});

it('asks again on session/revision renewal, ignores late answers from the earlier session, and rechecks on Scope change', async () => {
  let currentSession = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  const resolvers: Array<(v: { items: SelectionResolution[] }) => void> = [];
  const resolveSelection = vi.fn<PlatformAdapter['resolveSelection']>(() => new Promise(resolve => { resolvers.push(resolve); }));
  const adapter = testAdapter({
    session: () => currentSession,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    resolveSelection,
  });

  let result: ReturnType<typeof useConfirmedSelections>;
  let platform: ReturnType<typeof usePlatform>;
  function Probe() {
    platform = usePlatform();
    result = useConfirmedSelections([['EQ-1']]);
    return null;
  }
  mount(adapter, <Probe />);
  await waitFor(() => expect(resolvers).toHaveLength(1));
  expect(result!.results[0]?.status).toBe('checking');

  // Renew session before the first answer lands.
  currentSession = testSession(['platform:view']);
  await act(async () => { listeners.forEach(l => l()); });
  await waitFor(() => expect(resolvers).toHaveLength(2));
  expect(result!.results[0]?.status).toBe('checking');

  // Late answer from earlier session is ignored.
  await act(async () => { at(resolvers, 0)({ items: [okItem('EQ-1')] }); });
  expect(result!.results[0]?.status).toBe('checking');

  // Current session answers forbidden -> unconfirmed.
  await act(async () => { at(resolvers, 1)({ items: [{ id: 'EQ-1', status: 'forbidden' }] }); });
  await waitFor(() => expect(result!.results[0]?.status).toBe('unconfirmed'));

  // Scope change asks again and does not reuse the old Scope's answer.
  act(() => { platform!.setGlobal({ scopeId: 'S2' }); });
  await waitFor(() => expect(resolvers).toHaveLength(3));
  expect(result!.results[0]?.status).toBe('checking');
  await act(async () => { at(resolvers, 2)({ items: [okItem('EQ-1')] }); });
  await waitFor(() => expect(result!.results[0]?.status).toBe('ok'));
});

it('asks again when the person comes back to a Scope, without giving its earlier answer', async () => {
  const resolvers: Array<(v: { items: SelectionResolution[] }) => void> = [];
  const resolveSelection = vi.fn<PlatformAdapter['resolveSelection']>(() => new Promise(resolve => { resolvers.push(resolve); }));
  const statuses: string[] = [];
  let platform: ReturnType<typeof usePlatform>;
  function Probe() {
    platform = usePlatform();
    const shared = useResolvedSelection(['EQ-1']);
    statuses.push(at(useConfirmedSelections([['EQ-1']]).results, 0).status, shared.byId.get('EQ-1') ?? shared.status);
    return null;
  }
  mount(fixture({ resolveSelection }), <Probe />);
  await waitFor(() => expect(resolvers).toHaveLength(1));
  await act(async () => { at(resolvers, 0)({ items: [okItem('EQ-1')] }); });
  expect(statuses.slice(-2)).toEqual(['ok', 'ok']);

  act(() => { platform!.setGlobal({ scopeId: 'S2' }); });
  await waitFor(() => expect(resolvers).toHaveLength(2));
  await act(async () => { at(resolvers, 1)({ items: [{ id: 'EQ-1', status: 'forbidden' }] }); });
  statuses.length = 0;
  act(() => { platform!.setGlobal({ scopeId: 'S' }); });
  // Both readers of the Scope share the one new question.
  await waitFor(() => expect(resolvers).toHaveLength(3));
  expect(statuses).not.toContain('ok');
  await act(async () => { at(resolvers, 2)({ items: [{ id: 'EQ-1', status: 'not_found' }] }); });
  expect(statuses.slice(-2)).toEqual(['unconfirmed', 'not_found']);
  expect(statuses).not.toContain('ok');
});

it('lets the question of an unchanged list go on while other lists come and go, and drops the one that left', async () => {
  const asked: Array<{ ids: readonly string[]; signal: AbortSignal | undefined; answer: () => void }> = [];
  const resolveSelection = vi.fn<PlatformAdapter['resolveSelection']>(({ ids }, signal) => new Promise(resolve => {
    asked.push({ ids, signal, answer: () => resolve({ items: ids.map(okItem) }) });
  }));
  let result: ReturnType<typeof useConfirmedSelections>;
  function Probe({ lists }: { lists: readonly (readonly string[])[] }) { result = useConfirmedSelections(lists); return null; }
  const adapter = fixture({ resolveSelection });
  const page = (lists: readonly (readonly string[])[]) => <I18nProvider><PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}><Probe lists={lists} /></PlatformProvider></I18nProvider>;
  const tree = render(page([['EQ-1']]));
  await waitFor(() => expect(asked).toHaveLength(1));
  tree.rerender(page([['EQ-1'], ['EQ-2']]));
  await waitFor(() => expect(asked).toHaveLength(2));
  tree.rerender(page([['EQ-1']]));
  await act(async () => {});
  expect(asked.map(({ ids, signal }) => [ids[0], signal?.aborted])).toEqual([['EQ-1', false], ['EQ-2', true]]);
  await act(async () => at(asked, 0).answer());
  expect(at(result!.results, 0).status).toBe('ok');
  tree.unmount();
  expect(resolveSelection).toHaveBeenCalledTimes(2);
});
