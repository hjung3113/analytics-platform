import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { group, installResizeObserver } from '../../dock/__tests__/harness';
import { QueryView } from '../../StateView';
import { PanelWorkspace } from '../../workspace/PanelWorkspace';

// The real kernel query drives every state here, so what cancel, retry and a new query leave behind is not assumed.
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', primary: true, group: groupId('overview'), path: '/', label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
    icon: House, permission: 'platform:view', requiresScope: false, context: noContext,
    features: { export: false, annotate: false, compare: false, savedView: false }, pageType: 'analysis', query: { mode: 'live' as const }, pageKeys: [] }],
});
const endpoint = defineEndpoint<{ page: number }, string>({
  id: 'fixture.panel-announce', menuId: 'home', paramKeys: { page: true }, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
});
const title = { ko: '추세', en: 'Trend' };
const presets = [{ id: 'fit', label: title, layout: group(['trend']) }];
const session = testSession(['platform:view']);
const ok: ApiResponse<string> = { outcome: 'ok', data: '결과 A', assessments: [], trust: null, correlationId: 'ok' };
const trust = { updatedAt: '2026-10-02T09:00:00+09:00', dataThrough: null, coverage: 1, provisional: false, source: 'mart' };
const empty: ApiResponse<string> = { ...ok, outcome: 'empty', data: null };
const failed: ApiResponse<string> = { ...ok, outcome: 'error', data: null, recovery: { retryable: true } };

const CANCELLED = '조회 취소됨';
const SLOW = '오래 걸립니다';
const FAILED = '불러오지 못함';
const LIVE = '[role="status"], [role="alert"], [aria-live]';

/** Every outermost live region a screen reader can reach that holds the words, once per occurrence. */
const speaking = (words: string) => [...document.querySelectorAll<HTMLElement>(LIVE)]
  .filter(node => !node.parentElement?.closest(LIVE) && !node.closest('[aria-hidden="true"]'))
  .flatMap(node => Array.from({ length: (node.textContent ?? '').split(words).length - 1 }, () => node));

let observer: ReturnType<typeof installResizeObserver>;
beforeEach(() => {
  observer = installResizeObserver();
  observer.resize(1200, 600);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], shouldAdvanceTime: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); observer.restore(); });

type Mode = 'page flow' | 'workspace tab';

function Trend({ page }: { page: number }) {
  const query = useMenuQuery(endpoint, { page });
  return <>
    <button type="button" onClick={query.refetch}>다시 읽기</button>
    <QueryView query={query} panel={{ title: title.ko, kind: 'chart', height: 400 }}>{data => <p>{data}</p>}</QueryView>
  </>;
}

async function mount(mode: Mode) {
  const pending: ((response: ApiResponse<string>) => void)[] = [];
  const adapter = testAdapter({
    session: () => session,
    menuQuery: () => new Promise<ApiResponse<string>>(resolve => { pending.push(resolve); }),
  });
  const view = (page: number) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    {mode === 'page flow' ? <Trend page={page} />
      : <PanelWorkspace panels={[{ id: 'trend', title, primary: true, render: () => <Trend page={page} /> }]}
        presets={presets} initialPreset="fit" initialMode="fit" persistKey="panel-announce" label={title} />}
  </PlatformProvider></I18nProvider>;
  const mounted = render(view(1));
  const user = userEvent.setup();
  const region = await waitFor(() => {
    const node = document.querySelector<HTMLElement>(`[aria-live][aria-label="${title.ko}"]`);
    expect(node).not.toBeNull();
    return node!;
  });
  await waitFor(() => { expect(pending).toHaveLength(1); });
  // Read last: the dock host replaces the section while it first loads. The dock names a region after the panel too; the panel's takes focus.
  const panel = screen.getAllByRole('region', { name: title.ko }).find(node => node.matches('section[tabindex="-1"]'))!;
  return {
    region,
    reply: async (response: ApiResponse<string>) => {
      act(() => { pending.splice(0).forEach(resolve => { resolve(response); }); });
      await waitFor(() => { expect(panel.querySelector('[aria-busy="true"]')).toBeNull(); });
    },
    read: async () => {
      await user.click(screen.getByRole('button', { name: '다시 읽기' }));
      await waitFor(() => { expect(pending).toHaveLength(1); });
    },
    wait: () => { act(() => { vi.advanceTimersByTime(10_000); }); },
    cancel: async () => {
      if (mode === 'page flow') { await user.click(within(panel).getByRole('button', { name: '취소' })); return; }
      // A narrow dock head keeps «취소» in the pane's modal menu, which hides everything around it except `aria-live` elements.
      observer.touch(target => target === panel, 320);
      act(() => { screen.getByRole('button', { name: '추세 동작' }).focus(); });
      await user.keyboard('{Enter}');
      const item = screen.getByRole('menuitem', { name: '취소' });
      expect(document.querySelector('[data-workspace-toolbar]')).toHaveAttribute('aria-hidden', 'true');
      expect(region.closest('[aria-hidden="true"]')).toBeNull();
      act(() => { item.focus(); });
      await user.keyboard('{Enter}');
    },
    retry: () => user.click(screen.getByRole('button', { name: '다시 시도' })),
    turnPage: () => { mounted.rerender(view(2)); },
  };
}

const modes: Mode[] = ['page flow', 'workspace tab'];
const histories: { before: string; replies: ApiResponse<string>[]; drawn: boolean }[] = [
  { before: 'no reply yet', replies: [], drawn: false },
  { before: 'an empty reply with Data Trust', replies: [{ ...empty, trust }], drawn: false },
  { before: 'a previous result', replies: [ok], drawn: true },
  { before: 'a previous result with Data Trust', replies: [{ ...ok, trust }], drawn: true },
];

it.each(modes.flatMap(mode => histories.map(history => ({ mode, ...history }))))(
  'announces a cancelled read once from the region that was already there ($mode, $before)', async ({ mode, replies, drawn }) => {
    const { region, reply, read, wait, cancel } = await mount(mode);
    for (const response of replies) {
      await reply(response);
      expect(screen.queryByRole('button', { name: /^데이터 신뢰/ }) !== null).toBe(response.trust !== null);
      await read();
    }
    wait();
    expect(region).toBeEmptyDOMElement();
    await cancel();
    expect(screen.queryByText('결과 A') !== null).toBe(drawn);
    expect(speaking(CANCELLED)).toEqual([region]);
    expect(region).toHaveTextContent(CANCELLED);
    expect(speaking(SLOW)).toEqual([]);
  });

it.each(modes)('clears the cancel on retry and announces the next cancel again (%s)', async mode => {
  const { region, reply, read, wait, cancel, retry } = await mount(mode);
  await reply(ok);
  await read();
  for (let round = 0; round < 2; round += 1) {
    wait();
    await cancel();
    expect(speaking(CANCELLED)).toEqual([region]);
    await retry();
    expect(speaking(CANCELLED)).toEqual([]);
    expect(region).toBeEmptyDOMElement();
  }
});

it.each(modes)('drops the cancel when the panel moves to another query (%s)', async mode => {
  const { region, wait, cancel, turnPage } = await mount(mode);
  wait();
  await cancel();
  expect(speaking(CANCELLED)).toEqual([region]);
  turnPage();
  expect(speaking(CANCELLED)).toEqual([]);
  expect(region).toBeInTheDocument();
});

it.each(modes)('announces a slow read, a failure over the previous result and a cancelled retry once each (%s)', async mode => {
  const { region, reply, read, wait, cancel } = await mount(mode);
  await reply(ok);
  await read();
  expect(speaking(SLOW)).toEqual([]);
  wait();
  expect(speaking(SLOW)).toHaveLength(1);
  await reply(failed);
  expect(speaking(SLOW)).toEqual([]);
  expect(speaking(FAILED)).toEqual([region]);
  await read();
  expect(speaking(FAILED)).toEqual([]);
  wait();
  expect(speaking(SLOW)).toHaveLength(1);
  await cancel();
  expect(speaking(CANCELLED)).toEqual([region]);
  expect(speaking(FAILED)).toEqual([]);
});
