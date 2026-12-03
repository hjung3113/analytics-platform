import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type ApiResponse, type EndpointSpec, type MenuQuery } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';
import { useCursorPaging, useProtectedCursorRead, type CursorPaging } from '../cursor-paging';

// The documented composition (contract §17, #3549): a pager in the page, a read child keyed on `readKey`.
type Page = { rows: string[]; nextCursor: string | null };
type Params = { cursor?: string };
const list: EndpointSpec<Params, Page> = defineEndpoint<Params, Page>({
  id: 'fixture.protected', menuId: 'home', paramKeys: { cursor: true }, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: ['collection'], mergeTimeDomain: false,
});

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: false,
    context: {
      time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported',
      lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
    },
    pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});

const ok = (rows: string[], nextCursor: string | null): ApiResponse<Page> =>
  ({ outcome: 'ok', data: { rows, nextCursor }, assessments: [{ kind: 'collection', state: 'clear' }], trust: null, correlationId: 'ok' });
const forbidden = (correlationId: string): ApiResponse<Page> =>
  ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId });

type Probe = { paging: CursorPaging<'list'>; bump: (ids: readonly string[]) => void };

function Reader({ paging }: { paging: CursorPaging<'list'> }) {
  const read = useProtectedCursorRead(list, paging.cursor.list ? { cursor: paging.cursor.list } : {}, paging, { empty: { rows: [], nextCursor: null } });
  if (read.status !== 'answered') return <p data-testid="read">{read.status}</p>;
  return <p data-testid="read">rows:{read.data.rows.join(',')}</p>;
}

function Page({ probe }: { probe: { current?: Probe } }) {
  const paging = useCursorPaging(['list'] as const, { endpointIds: [list.id] });
  probe.current = { paging, bump: useHostPlatform().refreshEpochs.bump };
  return (
    <>
      <p data-testid="state">{paging.denied ? `denied:${paging.denial?.correlationId}` : `open:${paging.page.list}:${paging.cursorResetNotice}`}</p>
      {paging.denied ? null : <Reader key={paging.readKey} paging={paging} />}
    </>
  );
}

function mount(answer: (request: MenuQuery, call: number) => ApiResponse<Page>) {
  const requests: MenuQuery[] = [];
  const session = testSession(['platform:view']);
  const adapter = testAdapter({
    menuQuery: vi.fn(async (request: MenuQuery) => { requests.push(request); return answer(request, requests.length) as ApiResponse<never>; }),
    session: () => session,
  });
  const probe: { current?: Probe } = {};
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Page probe={probe} /></PlatformProvider></I18nProvider>);
  return { requests, probe: () => probe.current! };
}

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('protected cursor paging, mounted (#3549)', () => {
  it('keeps the forbidden response on the pager after the read child unmounts, and retry reopens the same page', async () => {
    let deny = true;
    const f = mount(() => (deny ? forbidden('trace-9') : ok(['r1'], null)));
    expect(await screen.findByText('denied:trace-9')).toBeTruthy();
    deny = false;
    act(() => f.probe().paging.retry());
    expect(await screen.findByText('rows:r1')).toBeTruthy();
    expect(screen.getByTestId('state').textContent).toBe('open:1:false');
  });

  it('ignores reports of a generation an invalidation replaced, even before the pager rendered the invalidation', async () => {
    const f = mount((request) => (request.params as Params).cursor ? ok(['p2'], null) : ok(['p1'], 'c2'));
    expect(await screen.findByText('rows:p1')).toBeTruthy();
    act(() => f.probe().paging.next('list', 'c2'));
    expect(await screen.findByText('rows:p2')).toBeTruthy();
    const { reportDenied, reportCursorInvalid } = f.probe().paging;
    act(() => {
      f.probe().bump([list.id]);
      reportDenied(forbidden('stale'));
      reportCursorInvalid();
    });
    expect(await screen.findByText('rows:p2')).toBeTruthy();
    expect(screen.getByTestId('state').textContent).toBe('open:2:false');
  });
});
