import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterRows, groupId, validateFilters, type ApiResponse, type PlatformAdapter, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { manifests } from './index';
import { filterSpecs, type ListParams, type Status } from './endpoints';
import { filtersForView } from './model';
import { improvementHomeTodoSlot } from './home-todo-slot';
import HomeAssignments from './HomeAssignments';

const registry = createRegistry({ spaces: [testSpace({ homeMenuId: 'test-home' })], menus: [...manifests, { ...manifests[0]!, id: 'test-home', path: '/test-home', group: groupId('test'), primary: true }], groups: [{ id: groupId('test'), label: { ko: 'Test', en: 'Test' }, icon: manifests[0]!.icon, space: testSpace().id }, { id: groupId('improvementItems'), label: { ko: '개선 아이템', en: 'Improvement items' }, icon: manifests[0]!.icon, space: null }] });
const persisted = memoryStorage();
const reply = (total: number): ApiResponse<unknown> => ({ outcome: total ? 'ok' : 'empty', data: { rows: [], total }, assessments: [], trust: null, correlationId: 'fixture' });
function mount(menuQuery: PlatformAdapter['menuQuery'], lang = 'ko', permissions: Session['user']['permissions'] = ['platform:view']) {
  persisted.setItem('platform:lang', lang);
  window.history.replaceState(null, '', '/test-home?v=1&scopeId=MEM');
  const session = testSession(permissions);
  const adapter = testAdapter({ session: () => session, menuQuery });
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Suspense fallback={null}><HomeAssignments /></Suspense></PlatformProvider></I18nProvider>);
}
beforeEach(() => { persisted.clear(); vi.stubGlobal('localStorage', persisted); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('home improvement assignments (#1328 e2)', () => {
  it.each([
    ['ko', '담당 개선 아이템 3건 · 조치 완료 · 효과 확인 대기 3건'],
    ['en', 'My improvement items 3 items · Done · Awaiting effect check: 3'],
  ])('names the whole row with the visible label and count (%s)', async (lang, name) => {
    mount(async () => reply(3), lang);
    const link = await screen.findByRole('link', { name });
    expect(link.closest('li')?.matches('[data-list-row]')).toBe(true);
  });

  it('provides one full-width row link with a visible keyboard focus treatment', async () => {
    mount(async () => reply(3));
    await screen.findByText(/^3건/);
    const link = screen.getByRole('link');
    for (const token of ['flex', 'w-full', 'min-h-11', 'items-center', 'focus-visible:ring-2', 'focus-visible:ring-focus-ring']) {
      expect(link.classList.contains(token)).toBe(true);
    }
    expect(link.classList.contains('self-start')).toBe(false);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(link.querySelector('a, button, input, [tabindex]')).toBeNull();
    expect(link.tabIndex).toBe(0);
    link.focus();
    expect(document.activeElement).toBe(link);
  });

  it.each(['ko', 'en'])('distinguishes loading and errors, then leaves successful zero to the enclosing panel (%s)', async lang => {
    const reads: ((response: ApiResponse<unknown>) => void)[] = [];
    const menuQuery = vi.fn(() => new Promise<ApiResponse<unknown>>(resolve => { reads.push(resolve); }));
    mount(menuQuery, lang);
    expect((await screen.findByRole('status')).textContent).toBe(lang === 'ko' ? '불러오는 중…' : 'Loading…');
    expect(screen.queryByRole('link')).toBeNull();
    await act(async () => { reads.splice(0).forEach(resolve => resolve({ ...reply(0), outcome: 'error', data: null })); });
    expect((await screen.findByRole('alert')).textContent).toContain(lang === 'ko' ? '담당 건수를 불러오지 못했습니다.' : 'Could not load assignment counts.');
    fireEvent.click(screen.getByRole('button', { name: lang === 'ko' ? '다시 시도' : 'Retry' }));
    await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(4));
    await act(async () => { reads.splice(0).forEach(resolve => resolve(reply(0))); });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each(['ko', 'en'])('counts the same open assignments as the saved view, including done, from total (%s)', async lang => {
    const rows = [
      ...(['open', 'in_progress', 'done', 'verified', 'dropped'] as Status[]).map(status => ({ status, assignee: 'me' })),
      { status: 'open', assignee: 'other' }, { status: 'done', assignee: 'other' }, { status: 'open', assignee: null },
    ];
    const requests: ListParams[] = [];
    mount(async request => {
      expect(request.endpoint).toBe('improvement.items');
      const params = request.params as ListParams;
      requests.push(params);
      expect(validateFilters(params.filters ?? [], filterSpecs).ok).toBe(true);
      const matching = filterRows(rows, params.filters, (row, id) => row[id as keyof typeof row], { specs: filterSpecs });
      return { ...reply(matching.length), data: { rows: matching.slice(0, params.pageSize), total: matching.length } };
    }, lang);
    const link = await screen.findByRole('link', { name: lang === 'ko' ? /담당 개선 아이템 3건/ : /My improvement items 3 items/ });
    expect(screen.getByText(lang === 'ko' ? /조치 완료 · 효과 확인 대기 1건/ : /Done · Awaiting effect check: 1/)).toBeTruthy();
    expect(requests).toHaveLength(2);
    expect(requests.every(p => p.page === 0 && p.pageSize === 1)).toBe(true);
    expect(requests.some(p => JSON.stringify(p.filters) === JSON.stringify(filtersForView('mine')))).toBe(true);
    const url = new URL(link.getAttribute('href')!, window.location.origin);
    expect(url.pathname).toBe('/improvement-items');
    expect(url.searchParams.get('view')).toBe('mine');
    expect(url.searchParams.get('scopeId')).toBe('MEM');
    expect(url.searchParams.getAll('filter')).toEqual(['assignee:in:me', 'status:notIn:verified~dropped']);
    for (const key of ['q', 'page', 'sort', 'focus', 'origin']) expect(url.searchParams.has(key)).toBe(false);
  });
  it('recovers both reads on retry without displaying a raw error', async () => {
    let failed = true;
    mount(async () => failed ? { ...reply(0), outcome: 'error', data: null, error: { message: 'private backend exception' } } : reply(2));
    expect(await screen.findByText('담당 건수를 불러오지 못했습니다.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('private backend exception');
    failed = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('link', { name: /담당 개선 아이템 2건/ })).toBeTruthy();
  });

  it('retries only the failed effect-check count and keeps the assigned count', async () => {
    let failWaiting = true;
    const reads: boolean[] = [];
    mount(async request => {
      const waiting = (request.params as ListParams).filters?.some(f => f.id === 'status' && f.op === 'in') === true;
      reads.push(waiting);
      return waiting && failWaiting ? { ...reply(0), outcome: 'error', data: null } : reply(waiting ? 1 : 3);
    });
    await screen.findByRole('alert');
    expect(screen.getByRole('link', { name: '담당 개선 아이템 3건' })).toBeTruthy();
    failWaiting = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('link', { name: /효과 확인 대기 1건/ });
    expect(reads.filter(waiting => waiting)).toHaveLength(2);
    expect(reads.filter(waiting => !waiting)).toHaveLength(1);
  });
  it('does not claim zero when the secondary count is refused', async () => {
    mount(async request => (request.params as ListParams).filters?.some(f => f.id === 'status' && f.op === 'in') ? { ...reply(0), outcome: 'forbidden', data: null } : reply(3));
    expect(await screen.findByText('담당 건수를 볼 권한이 없습니다.')).toBeTruthy();
    expect(screen.queryByText('담당 건수 없음')).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });
  it('does not request data when the menu is unavailable', async () => {
    const read = vi.fn(async () => reply(3));
    mount(read, 'ko', []);
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.queryByText('담당 건수를 볼 권한이 없습니다.')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('keeps the permitted assigned count and reports shown when the effect-check count is refused (#4694 C9)', async () => {
    const reported: string[] = [];
    persisted.setItem('platform:lang', 'ko');
    window.history.replaceState(null, '', '/test-home?v=1&scopeId=MEM');
    const session = testSession(['platform:view']);
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async request => (request.params as ListParams).filters?.some(f => f.id === 'status' && f.op === 'in')
        ? { ...reply(0), outcome: 'forbidden', data: null }
        : reply(3),
    });
    const { Todo } = improvementHomeTodoSlot.sources[0]!;
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Suspense fallback={null}><Todo onState={s => reported.push(s)} /></Suspense></PlatformProvider></I18nProvider>);
    expect(await screen.findByRole('link', { name: '담당 개선 아이템 3건' })).toBeTruthy();
    expect(screen.getByText('담당 건수를 볼 권한이 없습니다.')).toBeTruthy();
    expect(reported.at(-1)).toBe('shown');
  });

  it('keeps failure and retry when the effect-check count is refused and the assigned count fails (#4694 C9)', async () => {
    const reported: string[] = [];
    persisted.setItem('platform:lang', 'ko');
    window.history.replaceState(null, '', '/test-home?v=1&scopeId=MEM');
    const session = testSession(['platform:view']);
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async request => (request.params as ListParams).filters?.some(f => f.id === 'status' && f.op === 'in')
        ? { ...reply(0), outcome: 'forbidden', data: null }
        : { ...reply(0), outcome: 'error', data: null },
    });
    const { Todo } = improvementHomeTodoSlot.sources[0]!;
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Suspense fallback={null}><Todo onState={s => reported.push(s)} /></Suspense></PlatformProvider></I18nProvider>);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
    expect(screen.getByText('담당 건수를 볼 권한이 없습니다.')).toBeTruthy();
    expect(reported.at(-1)).toBe('shown');
  });

  it('offers Retry immediately for a 429 rate-limit response (#4694 C10)', async () => {
    const reads: number[] = [];
    mount(async () => {
      reads.push(1);
      if (reads.length <= 2) {
        return {
          ...reply(0),
          outcome: 'error',
          data: null,
          recovery: { retryable: true },
          capacity: { reason: 'rate_limit', retryAfterSeconds: 10 },
        } as ApiResponse<unknown>;
      }
      return reply(2);
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('요청이 너무 많습니다. 10초 후 다시 시도해 주세요.');
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    fireEvent.click(retry);
    expect(await screen.findByRole('link', { name: /담당 개선 아이템 2건/ })).toBeTruthy();
  });

  it.each([false, true])('keeps one focused Retry through partial settlement (offline=%s)', async offline => {
    let settleSlow!: (value: ApiResponse<unknown>) => void;
    const slow = new Promise<ApiResponse<unknown>>(resolve => { settleSlow = resolve; });
    const sent = { assigned: 0, waiting: 0 };
    mount(async request => {
      const counter = (request.params as ListParams).filters?.some(f => f.id === 'status' && f.op === 'in') ? 'waiting' : 'assigned';
      if (++sent[counter] === 1) return { ...reply(0), outcome: 'error', data: null };
      return counter === 'waiting' ? slow : reply(2);
    });
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      if (offline) act(() => { window.dispatchEvent(new Event('offline')); });
      retry.focus();
      await act(async () => retry.click());
      if (offline) {
        expect(sent).toEqual({ assigned: 1, waiting: 1 });
        expect(screen.queryByRole('button', { name: '다시 시도' }) === retry).toBe(true);
        expect(document.activeElement === retry).toBe(true);
        await act(async () => { window.dispatchEvent(new Event('online')); });
      }
      // The fast count has answered, but the query observers have not delivered their updates.
      retry.click();
      expect(sent).toEqual({ assigned: 2, waiting: 2 });
      expect(retry.getAttribute('aria-busy')).toBe('true');
      expect(retry.getAttribute('aria-disabled')).toBe('true');
      expect(document.activeElement === retry).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.queryByRole('button', { name: '다시 시도' }) === retry).toBe(true);
      expect(retry.getAttribute('aria-busy')).toBe('true');
      await act(async () => {
        settleSlow(reply(0));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.queryByRole('button', { name: '다시 시도' }) === null).toBe(true);
    } finally {
      settleSlow(reply(0));
      vi.useRealTimers();
      if (offline) act(() => { window.dispatchEvent(new Event('online')); });
    }
  });

  it('keeps the same busy, focusable Retry button without sending twice while held (#4694 C3)', async () => {
    const holds: ((response: ApiResponse<unknown>) => void)[] = [];
    const menuQuery = vi.fn(() => new Promise<ApiResponse<unknown>>(resolve => { holds.push(resolve); }));
    persisted.setItem('platform:lang', 'ko');
    window.history.replaceState(null, '', '/test-home?v=1&scopeId=MEM');
    const session = testSession(['platform:view']);
    const adapter = testAdapter({ session: () => session, menuQuery });
    const { Todo } = improvementHomeTodoSlot.sources[0]!;
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Suspense fallback={null}><Todo onState={() => {}} /></Suspense></PlatformProvider></I18nProvider>);
    await act(async () => { holds.splice(0).forEach(r => r({ ...reply(0), outcome: 'error', data: null })); });
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(4));
    expect(screen.getByRole('button', { name: '다시 시도' }) === retry).toBe(true);
    expect(retry.getAttribute('aria-busy')).toBe('true');
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement === retry).toBe(true);
    fireEvent.click(retry);
    expect(menuQuery).toHaveBeenCalledTimes(4);
    await act(async () => { holds.splice(0).forEach(r => r(reply(0))); });
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
  });

  it('leaves no element in Home while it has nothing to draw (#4694)', async () => {
    persisted.setItem('platform:lang', 'ko');
    const session = testSession(['platform:view']);
    const said: string[] = [];
    const { Todo } = improvementHomeTodoSlot.sources[0]!;
    const view = render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session, menuQuery: async () => reply(0) })} registry={registry}><Suspense fallback={null}><Todo onState={state => said.push(state)} /></Suspense></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(said.at(-1)).toBe('empty'));
    expect(view.container.innerHTML).toBe('');
  });

  it.each([
    ['terminal recovery.retryable: false', { outcome: 'error' as const, data: null, recovery: { retryable: false } }],
    ['too_large', { outcome: 'too_large' as const, data: null }],
  ])('omits Retry for %s responses (#4694 C10)', async (_label, body) => {
    mount(async () => ({ ...reply(0), ...body }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });
});
