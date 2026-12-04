import { useState } from 'react';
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
    if (fail) throw new DOMException('rate', 'SecurityError');
    queued.push(delta!);
  });
  return {
    calls,
    pop: (delta: number) => act(() => move(delta)),
    flush: () => { while (queued.length) act(() => move(queued.shift()!)); },
    failReplay: () => { fail = true; },
    foreign: () => {
      stack.splice(cursor + 1, stack.length, { href: alias + '?v=1#fragment', state: null });
    },
  };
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
    useUnsavedGuard(dirty);
    probe = { host, request, dirty: setDirty };
    return host.pathname === editor ? <Writer /> : null;
  }
  const expectCalls = () => expect(history.calls).toEqual(model);
  const observe = (expected: Observation) => {
    const focus = probe.host.pageNavigation.consume(probe.host.pathname);
    const event = new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
    fireEvent(document.body, event);
    if (expected.undo) model.push(['go', -1]);
    expect({ origin: probe.host.returnOrigin().recorded === true, undo: event.defaultPrevented, focus }).toEqual(expected);
    expectCalls();
    // Return to the selected entry after probing its undo step.
    if (expected.undo) {
      history.flush();
      history.pop(1);
      expect(probe.host.pageNavigation.consume(probe.host.pathname)).toBeNull();
    }
  };
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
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
  if (failReplay) history.failReplay();
  act(() => probe.request!.confirm());
  model.push(['go', -1]);
  if (failReplay) model.push(['push', target, hiddenStamp(++index)]);
  history.flush();
  observe({ origin: !failReplay, undo: false, focus: 'page' });
  expect(probe.host.pageParam('privateKey')).toBe('hidden');

  act(() => probe.dirty(false));
  history.foreign();
  history.pop(1);
  model.push(['replace', timed + '?v=1#fragment', null], ['replace', materialized, null]);
  observe({ origin: false, undo: false, focus: 'page' });
  history.pop(-1);
  observe({ origin: false, undo: false, focus: 'page' });
  history.pop(failReplay ? -3 : -1);
  observe({ origin: false, undo: false, focus: 'page' });
});
