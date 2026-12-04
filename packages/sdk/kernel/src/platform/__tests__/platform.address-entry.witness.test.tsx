import { useState } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { useAnalysisSelectionOutput } from '../../context/analysisSelection';
import { useHostPlatform, useLeaveRequest } from '../../host';
import { createRegistry, I18nProvider, PlatformProvider, useUnsavedGuard } from '../../index';
import { noContext, testAdapter, testSession, testSpace } from '../../testing';

const group = groupId('witness');
const editor = '/mars/editor';
const detail = '/mars/detail';
const timed = '/mars/timed';
const alias = '/old-timed';
const segment = 'witness';
const restartRandom = 0.5;
const restartedSegment = 'si';
const start = editor + '?v=1';
const returnAddress = detail + '?v=1&returnTo=' + encodeURIComponent(start);
const stamp = (apIdx: number) => ({ apIdx, apSeg: segment });
const hiddenStamp = (index: number) => ({ ...stamp(index), apHidden: { v: 1, pairs: [['privateKey', 'hidden']] } });
const entry = (id: string, path: string, pageKeys: string[]) => ({
  id, path, pageKeys, group, icon: House, label: { ko: id, en: id }, description: { ko: '', en: '' },
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false },
});
const selection = { dimension: 'equipment', shape: 'set' } as const;
const registry = createRegistry({
  groups: [{ id: group, label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  spaces: [testSpace({ homeMenuId: 'editor' })],
  menus: [
    { ...entry('editor', editor, ['picked', 'q']), primary: true, repeatedPageKeys: ['picked'], contextResetKeys: ['picked'],
      panels: [{ id: 'chart', title: { ko: '차트', en: 'Chart' }, grain: 'daily', queryInputs: {}, displayInputs: {}, endpoints: [],
        outputs: [{ key: 'picked', action: 'brush', selection }] }] },
    { ...entry('detail', detail, ['returnTo', 'privateKey']), hiddenPageKeys: ['privateKey'] },
    { ...entry('timed', timed, []), aliases: [alias], context: { ...noContext, time: 'apply' as const }, defaultPeriodHours: 1 },
  ],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session, defaultRangeTo: () => '2026-10-02T05:00:00' });
const materialized = timed + '?v=1&from=2026-10-02T04%3A00%3A00&to=2026-10-02T05%3A00%3A00#fragment';
type Call = ['push' | 'replace', string, unknown] | ['go', number];
type Observation = { origin: boolean; undo: boolean; focus: 'page' | null };

function browser() {
  const place = window.history.replaceState.bind(window.history);
  const stack: { href: string; state: unknown }[] = [{ href: start, state: stamp(0) }];
  const calls: Call[] = [];
  const queued: number[] = [];
  let cursor = 0;
  let fail = false;
  let failPush = false;
  place(stamp(0), '', start);
  function move(delta: number) {
    cursor += delta;
    const destination = stack[cursor]!;
    place(destination.state, '', destination.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  vi.spyOn(window.history, 'pushState').mockImplementation((state, _, href) => {
    const next = String(href);
    calls.push(['push', next, state]);
    if (failPush) {
      failPush = false;
      throw new DOMException('rate', 'SecurityError');
    }
    stack.splice(++cursor, stack.length, { href: next, state });
    place(state, '', next);
  });
  vi.spyOn(window.history, 'replaceState').mockImplementation((state, _, href) => {
    const next = String(href);
    calls.push(['replace', next, state]);
    stack[cursor] = { href: next, state };
    place(state, '', next);
  });
  vi.spyOn(window.history, 'go').mockImplementation(delta => {
    calls.push(['go', delta!]);
    if (fail) {
      fail = false;
      throw new DOMException('rate', 'SecurityError');
    }
    queued.push(delta!);
  });
  return {
    calls,
    pop: (delta: number) => act(() => move(delta)),
    flush: () => { while (queued.length) act(() => move(queued.shift()!)); },
    failNextGo: () => { fail = true; },
    failNextPush: () => { failPush = true; },
    coalesce: () => {
      const delta = queued.at(-1)!;
      queued.length = 0;
      act(() => move(delta));
    },
    foreign: () => {
      stack.splice(cursor + 1, stack.length, { href: alias + '?v=1#fragment', state: null });
    },
  };
}

function observeEntry(history: ReturnType<typeof browser>, model: Call[], getHost: () => ReturnType<typeof useHostPlatform>, expected: Observation) {
  const host = getHost();
  const focus = host.pageNavigation.consume(host.pathname);
  const event = new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
  fireEvent(document.body, event);
  if (expected.undo) model.push(['go', -1]);
  expect({ origin: getHost().returnOrigin().recorded === true, undo: event.defaultPrevented, focus }).toEqual(expected);
  expect(history.calls).toEqual(model);
  // Return to the selected entry after probing its undo step.
  if (expected.undo) {
    history.flush();
    history.pop(1);
    const returned = getHost();
    expect(returned.pageNavigation.consume(returned.pathname)).toBeNull();
  }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

const orders = [
  { name: 'replace then selection, confirmed replay', writes: ['replace', 'selection'], failReplay: false },
  { name: 'selection then replace, failed replay', writes: ['selection', 'replace'], failReplay: true },
  { name: 'replace then selection, failed replay', writes: ['replace', 'selection'], failReplay: true },
  { name: 'selection then replace, confirmed replay', writes: ['selection', 'replace'], failReplay: false },
] as const;

it.each(orders)('matches history, entry memos and focus for $name', ({ writes, failReplay }) => {
  const history = browser();
  const model: Call[] = [];
  let output!: ReturnType<typeof useAnalysisSelectionOutput>;
  function Writer() {
    output = useAnalysisSelectionOutput('chart', 'picked');
    return null;
  }
  let probe!: {
    host: ReturnType<typeof useHostPlatform>;
    request: ReturnType<typeof useLeaveRequest>;
    dirty: (dirty: boolean) => void;
  };
  function Probe() {
    const host = useHostPlatform();
    const request = useLeaveRequest();
    const [dirty, setDirty] = useState(false);
    useUnsavedGuard(dirty, { leaves: 'address' });
    probe = { host, request, dirty: setDirty };
    return host.pathname === editor ? <Writer /> : null;
  }
  const expectCalls = () => expect(history.calls).toEqual(model);
  const observe = (expected: Observation) => observeEntry(history, model, () => probe.host, expected);
  const visitForeign = () => {
    history.foreign();
    history.pop(1);
    model.push(['replace', timed + '?v=1#fragment', null], ['replace', materialized, null]);
    observe({ origin: false, undo: false, focus: 'page' });
  };
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
  if (writes[0] === 'selection') {
    // The alias must redirect before materializing, but the pair can come before the ordinary writes.
    visitForeign();
    history.pop(-1);
    observe({ origin: false, undo: false, focus: 'page' });
  }
  let index = 0;
  let q = '';
  let picked = '';
  for (const write of writes) {
    if (write === 'replace') {
      act(() => { probe.host.setPage({ q: 'query' }, { replace: true }); });
      q = '&q=query';
      model.push(['replace', start + picked + q, stamp(index)]);
    } else {
      act(() => { output.select({ shape: 'set', values: ['E1'] }); });
      picked = '&picked=E1';
      model.push(['push', start + q + picked, stamp(++index)]);
    }
    expectCalls();
  }
  const selectionAddress = start + (writes[0] === 'replace' ? q + picked : picked + q);
  const target = returnAddress.replace(encodeURIComponent(start), encodeURIComponent(selectionAddress));
  observe({ origin: false, undo: writes[1] === 'selection', focus: null });
  act(() => { probe.host.navigate(target + '&privateKey=hidden', { focus: 'page' }); });
  model.push(['push', target, hiddenStamp(++index)]);
  observe({ origin: true, undo: false, focus: 'page' });
  act(() => { probe.host.navigate(start); });
  model.push(['push', start, stamp(++index)]);
  observe({ origin: false, undo: false, focus: null });

  act(() => probe.dirty(true));
  history.pop(-1);
  model.push(['go', 1]);
  history.flush();
  expect(probe.request?.via).toBe('history');
  observe({ origin: false, undo: false, focus: null });
  const stale = probe.request!;
  act(() => probe.host.setDetailExpanded(true));
  model.push(['replace', start + '&expand=1', stamp(index)]);
  expect(probe.request).toBeNull();
  act(() => stale.confirm());
  expectCalls();
  history.pop(-1);
  model.push(['go', 1]);
  history.flush();
  expect(probe.request?.via).toBe('history');
  if (failReplay) history.failNextGo();
  act(() => probe.request!.confirm());
  model.push(['go', -1]);
  if (failReplay) model.push(['push', target, hiddenStamp(++index)]);
  history.flush();
  observe({ origin: !failReplay, undo: false, focus: 'page' });
  expect(probe.host.pageParam('privateKey')).toBe('hidden');

  act(() => probe.dirty(false));
  visitForeign();
  history.pop(-1);
  observe({ origin: false, undo: false, focus: 'page' });
  history.pop(failReplay ? -3 : -1);
  observe({ origin: false, undo: false, focus: 'page' });

  history.pop(1);
  observe({ origin: false, undo: false, focus: 'page' });
  act(() => { probe.host.navigate(start); });
  model.push(['push', start, stamp(3)]);
  observe({ origin: false, undo: false, focus: null });
  history.pop(-1);
  observe({ origin: false, undo: false, focus: 'page' });
  act(() => probe.dirty(true));
  history.failNextGo();
  history.pop(1);
  model.push(['go', -1]);
  expect(probe.request).toBeNull();
  observe({ origin: false, undo: false, focus: 'page' });

  history.pop(-1);
  history.pop(-1);
  model.push(['go', 1], ['go', 2]);
  history.coalesce();
  act(() => probe.request!.confirm());
  model.push(['go', -2]);
  history.flush();
  observe({ origin: false, undo: false, focus: null });
  history.pop(1);
  model.push(['go', -1]);
  history.flush();
  act(() => probe.request!.confirm());
  model.push(['go', 1]);
  history.flush();
  observe({ origin: false, undo: false, focus: 'page' });

  visitForeign();
  expect(probe.request).toBeNull();
  act(() => probe.dirty(false));
  const random = vi.spyOn(Math, 'random').mockReturnValue(restartRandom);
  try { act(() => { probe.host.navigate(start); }); } finally { random.mockRestore(); }
  model.push(['replace', materialized, { apIdx: 0, apSeg: restartedSegment }],
    ['push', start, { apIdx: 1, apSeg: restartedSegment }]);
  observe({ origin: false, undo: false, focus: null });
  act(() => probe.dirty(true));
  history.pop(-2);
  expect(probe.request).toBeNull();
  observe({ origin: false, undo: false, focus: 'page' });
  history.pop(2);
  expect(probe.request).toBeNull();
  observe({ origin: false, undo: false, focus: 'page' });

  act(() => probe.dirty(false));
  const restartStamp = (apIdx: number) => ({ apIdx, apSeg: restartedSegment });
  const selected = start + '&picked=E1';
  const displayAddress = selected + '&q=display';
  act(() => { output.select({ shape: 'set', values: ['E1'] }); });
  model.push(['push', selected, restartStamp(2)]);
  act(() => probe.host.setPage({ q: 'display' }, { replace: true, preserveSelectionUndo: true }));
  model.push(['replace', displayAddress, restartStamp(2)]);
  observe({ origin: false, undo: true, focus: null });
  const returning = detail + '?v=1&returnTo=' + encodeURIComponent(displayAddress);
  const restoredStamp = { ...hiddenStamp(3), ...restartStamp(3) };
  act(() => { probe.host.navigate(returning + '&privateKey=hidden'); });
  model.push(['push', returning, restoredStamp]);
  observe({ origin: true, undo: false, focus: null });
  history.pop(-1);
  observe({ origin: false, undo: false, focus: 'page' });
  history.failNextPush();
  expect(() => act(() => { probe.host.navigate(start); })).toThrow('rate');
  model.push(['push', start, restartStamp(3)]);
  history.pop(1);
  observe({ origin: true, undo: false, focus: 'page' });
  history.pop(-1);
  observe({ origin: false, undo: false, focus: 'page' });
  act(() => { probe.host.navigate(start); });
  model.push(['push', start, restartStamp(3)]);
  observe({ origin: false, undo: false, focus: null });
});

const ownerChanges = [
  ['W-C6 Registry swap inside run, then Back', 'registry'],
  ['W-C7 adapter swap after a selection push, then undo', 'adapter'],
] as const;

it.each(ownerChanges)('owner changes: %s', (_name, change) => {
  const history = browser();
  const model: Call[] = [];
  let host!: ReturnType<typeof useHostPlatform>;
  let output!: ReturnType<typeof useAnalysisSelectionOutput>;
  type Owners = { adapter: typeof adapter; registry: typeof registry };
  let swap!: (owners: Partial<Owners>) => void;
  function Writer() {
    output = useAnalysisSelectionOutput('chart', 'picked');
    return null;
  }
  function Probe() {
    host = useHostPlatform();
    return host.pathname === editor ? <Writer /> : null;
  }
  function Host() {
    const [owners, setOwners] = useState({ adapter, registry });
    swap = patch => setOwners(current => ({ ...current, ...patch }));
    return <PlatformProvider {...owners}><Probe /></PlatformProvider>;
  }
  render(<I18nProvider><Host /></I18nProvider>);
  const observe = (origin: boolean, focus: Observation['focus']) => observeEntry(history, model, () => host, { origin, focus, undo: false });
  const navigate = (url: string, options?: Parameters<typeof host.navigate>[1]) => {
    act(() => { expect(host.navigate(url, options)).toBe(true); });
  };

  if (change === 'registry') {
    navigate(returnAddress, { run: () => {
      flushSync(() => swap({ registry: { ...registry } }));
      return true;
    } });
    model.push(['push', returnAddress, stamp(1)]);
    observe(false, null);
    navigate(start);
    model.push(['push', start, stamp(2)]);
    observe(false, null);
    history.pop(-1);
    observe(false, 'page');

    navigate(start);
    model.push(['push', start, stamp(2)]);
    navigate(returnAddress);
    model.push(['push', returnAddress, stamp(3)]);
    observe(true, null);
    navigate(start);
    model.push(['push', start, stamp(4)]);
    history.pop(-1);
    observe(true, 'page');
  } else {
    act(() => { output.select({ shape: 'set', values: ['E1'] }); });
    model.push(['push', start + '&picked=E1', stamp(1)]);
    expect(history.calls).toEqual(model);
    act(() => swap({ adapter: testAdapter({ session: () => session }) }));
    observeEntry(history, model, () => host, { origin: false, undo: true, focus: null });
  }
});
