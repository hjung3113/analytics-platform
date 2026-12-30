import { act, lazy } from 'react';
import { Inbox } from 'lucide-react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_FEATURES, contextCapabilities, carrySetId, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform, type MenuEntry } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useToastsForTest } from '@ap/kernel/testing';
import { featureApi, setFeatureApi } from '../feature-api';
import { featureQueryClient, retireFeatureSession } from '../feature/session';
import { inboxRoute, triageRoute } from '../feature/voc-routes';
import { resetDeletedViewsForTests } from '../pages/deleted-views';
import { savedViewsSlot } from '../saved-views';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SPACE = spaceId('flow');
const GROUP = groupId('voc');
const menu = (id: string, path: string, pageKeys: string[], primary = false) => ({
  id, primary, group: GROUP, label: { ko: id, en: id }, description: { ko: id, en: id }, path, icon: Inbox, permission: 'features:access' as const,
  requiresScope: false, pageType: 'management' as const, context: contextCapabilities(), features: NO_FEATURES, pageKeys, carrySet: carrySetId('features'), component: lazy(async () => ({ default: () => null })),
});
const registry = createRegistry({
  carrySets: [{ id: carrySetId('features'), pageKeys: ['managedSystem', 'returnTo'] }],
  spaces: [{ id: SPACE, label: { ko: 'Feature', en: 'Feature' }, description: { ko: '목적', en: 'Purpose' }, permission: 'features:access', homeMenuId: 'dashboard' }],
  groups: [{ id: GROUP, label: { ko: 'VOC', en: 'VOC' }, icon: Inbox, space: SPACE }],
  menus: [
    menu('dashboard', '/flow/dashboard', ['managedSystem', 'returnTo'], true),
    menu('inbox', '/flow/inbox', ['focus', 'q', 'tab', 'sort', 'severity', 'reporterStatus', 'owner', 'area', 'managedSystem', 'returnTo']),
    menu('triage', '/flow/triage', ['focus', 'tab', 'managedSystem', 'area', 'returnTo']),
  ],
});

const section = savedViewsSlot.For(SPACE, registry.menuById('inbox'))!;
const Body = section.Body;

type Row = { id: string; surface: 'voc'; name: string; filter: Record<string, unknown>; created_at: string; updated_at: string };
/** The server issues UUID ids for saved views (`z.string().uuid()`); the fixtures use the same shape. */
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const row = (id: string, name: string, filter: Record<string, unknown>): Row => ({ id, surface: 'voc', name, filter, created_at: '', updated_at: '' });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let root: Root | null = null;
let host: HTMLElement | null = null;
let rows: Row[] = [];
let posted: unknown[] = [];
let calls: string[] = [];
let failPost: { status: number; code: string } | null = null;
let failDelete = false;
let deleteGate: Promise<void> | null = null;
const deleteGates = new Map<string, Promise<void>>();
let getGate: Promise<void> | null = null;
let unauthorized = false;
let go: (path: string) => void = () => undefined;

function Nav() {
  const { navigate } = usePlatform();
  go = path => navigate(path);
  return null;
}

function Toasts() {
  const toasts = useToastsForTest();
  return <ul data-testid="toasts">{toasts.map(toast => <li key={toast.id} data-tone={toast.tone}>{toast.text}</li>)}</ul>;
}

const signedIn = () => testSession(['platform:view', 'features:access'], { user: { id: 'admin', name: 'admin', title: { ko: 'admin', en: 'admin' } } });
/** One host for the lists of a case, with a way to start its next session generation. */
function oneHost() {
  let session = signedIn();
  const listeners = new Set<() => void>();
  const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  return { adapter, renew: () => { session = signedIn(); listeners.forEach(listener => listener()); } };
}
async function mount(url: string, adapter = oneHost().adapter, { waitForInitialRead = true } = {}) {
  window.history.replaceState(null, '', url);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Body /><Toasts /><Nav /></PlatformProvider></I18nProvider>);
  });
  // The first mount in a run loads the lazy list chunk (a cold import of the feature modules).
  for (let i = 0; waitForInitialRead && featureApi() !== null && getGate === null && host.textContent!.includes('불러오는 중…') && i < 60; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
const listState = () => featureQueryClient.getQueryState(['saved-views', 'voc'])!;
/** Starts another read of the list, as a save or a returning window does, and holds its answer. */
async function holdNextRead(): Promise<{ answer: () => Promise<void> }> {
  let open!: () => void;
  getGate = new Promise<void>(resolve => { open = resolve; });
  await act(async () => { void featureQueryClient.invalidateQueries({ queryKey: ['saved-views', 'voc'] }); });
  expect(listState().fetchStatus).toBe('fetching');
  const { dataUpdateCount } = listState();
  return { answer: async () => {
    await act(async () => { open(); });
    await settle();
    expect(listState()).toMatchObject({ fetchStatus: 'idle', dataUpdateCount: dataUpdateCount + 1 });
  } };
}
const applyButton = (name: string) => host!.querySelector<HTMLButtonElement>(`button[title="${name}"]`)!;
const input = () => host!.querySelector<HTMLInputElement>('input[aria-label="저장된 보기 이름"]');
const toasts = () => [...host!.querySelectorAll('[data-testid="toasts"] li')].map(li => [li.getAttribute('data-tone'), li.textContent]);
async function type(value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input(), value);
    input()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { host!.querySelector('form')!.requestSubmit(); });
  await settle();
}

// The first mount lazily imports the whole SavedViews page graph: about 2 s cold on a quiet machine, over 5 s on a loaded CI runner. Pay it in a hook with its own budget so the first test never races the default 5 s timeout (the rest of the file failed with it).
beforeAll(async () => { await import('../pages/SavedViews'); }, 60_000);

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  featureQueryClient.clear();
  resetDeletedViewsForTests();
  deleteGates.clear();
  rows = []; posted = []; calls = []; failPost = null; failDelete = false; deleteGate = null; getGate = null; unauthorized = false;
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (method === 'GET') {
      if (unauthorized) return json({ code: 'auth.unauthenticated', message: 'x' }, 401);
      await getGate;
      return json({ items: rows });
    }
    if (method === 'POST') {
      if (failPost !== null) return json({ code: failPost.code, message: 'x' }, failPost.status);
      const body = JSON.parse(String(init!.body)) as Row;
      posted.push(body);
      rows = [...rows, row(`${String(rows.length + 1).padStart(8, '0')}-dddd-4ddd-8ddd-dddddddddddd`, body.name, body.filter)];
      return json(rows[rows.length - 1], 201);
    }
    await deleteGates.get(url.split('/').at(-1) ?? '');
    await deleteGate;
    if (failDelete) return json({ code: 'internal.error', message: 'x' }, 500);
    rows = rows.filter(r => url.endsWith(`/${r.id}`) === false);
    return new Response(null, { status: 204 });
  }));
});
afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = null; host = null;
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('savedViewsSlot', () => {
  it('is the feature section with one module-level Body', () => {
    const inbox = registry.menuById('inbox');
    expect(savedViewsSlot.For(spaceId('bravo'), inbox)!.Body).toBe(Body);
    expect(section.label).toEqual({ ko: '저장된 보기', en: 'Saved views' });
    expect(savedViewsSlot.For(SPACE, inbox)!.Body).toBe(Body);
  });

  it.each<[string, MenuEntry | null]>([
    ['no current menu', null],
    ['a platform administration menu', ({ ...registry.menuById('inbox'), id: 'admin-roles', group: groupId('admin'), pageKeys: [] }) as MenuEntry],
    ['an access menu', ({ ...registry.menuById('inbox'), id: 'permission-grants', group: groupId('access') }) as MenuEntry],
    ['a menu without the managedSystem key', ({ ...registry.menuById('inbox'), pageKeys: ['q'] }) as MenuEntry],
    ['a Task menu (saved views are the VOC views)', ({ ...registry.menuById('inbox'), id: 'tasks', group: groupId('tasks') }) as MenuEntry],
  ])('draws no section, and mounts no session or query, for %s', (_, menu) => {
    expect(savedViewsSlot.For(SPACE, menu)).toBeNull();
  });

  it('shows one muted 실서버 필요 line and requests nothing without a feature API', async () => {
    setFeatureApi(null);
    await mount('/flow/dashboard');
    expect(host!.textContent).toContain('실서버 필요');
    expect(calls).toEqual([]);
  });

  it('on the dashboard shows the guidance line, never an empty body', async () => {
    await mount('/flow/dashboard');
    await settle();
    expect(host!.textContent).toContain('VOC 처리함이나 분류에서 현재 필터를 저장할 수 있습니다.');
    expect(input()).toBeNull();
  });

  it('on the dashboard lists the saved views', async () => {
    rows = [row(A, '높음 보기', { view: 'inbox', 'filter.severity': 'high' })];
    await mount('/flow/dashboard');
    await settle();
    expect(applyButton('높음 보기')).toBeTruthy();
    expect(host!.textContent).not.toContain('VOC 처리함이나 분류');
  });
});

describe('save', () => {
  it('centres the name input and save button in the same 32px row', async () => {
    await mount('/flow/inbox');
    const field = input()!;
    const row = field.form!;
    const save = row.querySelector('button[type="submit"]')!;
    expect(field.parentElement).toBe(row);
    expect(save.parentElement).toBe(row);
    expect([...row.classList]).toEqual(expect.arrayContaining(['flex', 'items-center']));
    expect(field.classList.contains('h-8')).toBe(true);
    expect(save.classList.contains('h-8')).toBe(true);
  });

  it('posts the mapped inbox filter', async () => {
    await mount('/flow/inbox?q=abc&severity=high&managedSystem=ms1&area=x&focus=9');
    await settle();
    await type('내 보기');
    expect(posted).toEqual([{ surface: 'voc', name: '내 보기', filter: { view: 'inbox', q: 'abc', 'filter.severity': 'high', managed_system_id: 'ms1', 'filter.analytics_area': 'x' } }]);
    expect(applyButton('내 보기')).toBeTruthy();
  });

  it('stores no returnTo when saved from a screen that carries one (#760)', async () => {
    await mount('/flow/inbox?q=abc&managedSystem=ms1&returnTo=%2Forigin%3Fv%3D1');
    await settle();
    await type('돌아가기 없는 보기');
    expect(JSON.stringify(posted)).not.toContain('returnTo');
    expect(JSON.stringify(posted)).not.toContain('origin');
  });

  it('posts the Triage view with its fixed view key', async () => {
    await mount('/flow/triage?tab=high&managedSystem=ms1');
    await settle();
    await type('트리아지');
    expect(posted).toEqual([{ surface: 'voc', name: '트리아지', filter: { view: 'triage', tab: 'high', managed_system_id: 'ms1' } }]);
  });

  it('reports a taken name through the kernel toast with screen copy and keeps the typed name', async () => {
    failPost = { status: 409, code: 'conflict.saved_view_name_taken' };
    await mount('/flow/inbox');
    await settle();
    await type('중복');
    expect(toasts()).toEqual([['danger', '이미 사용 중인 저장된 보기 이름입니다.']]);
    expect(input()!.value).toBe('중복');
  });
});

describe('apply', () => {
  const path = () => `${window.location.pathname}${window.location.search}`;
  const click = async (name: string) => { await act(async () => { applyButton(name).click(); }); await settle(); };

  it('lands on 수신함 with exactly the stored keys and clears a carried managedSystem', async () => {
    rows = [row(A, '높음', { view: 'inbox', 'filter.severity': 'high' })];
    await mount('/flow/inbox?q=old&managedSystem=ms1&sort=-created&returnTo=%2Forigin%3Fv%3D1');
    await settle();
    await click('높음');
    expect(window.location.pathname).toBe('/flow/inbox');
    const search = new URLSearchParams(window.location.search);
    expect(search.get('severity')).toBe('high');
    expect([...search.keys()].filter(key => key !== 'severity' && key !== 'v')).toEqual([]);
    expect(search.has('returnTo')).toBe(false);
  });

  it('keeps the stored managedSystem and lands on Triage for a triage view from another menu', async () => {
    rows = [row(A, '트리아지', { view: 'triage', tab: 'high', managed_system_id: 'ms2' })];
    await mount('/flow/dashboard');
    await settle();
    await click('트리아지');
    expect(new URL(path(), 'http://x').pathname).toBe('/flow/triage');
    const search = new URLSearchParams(window.location.search);
    expect(search.get('tab')).toBe('high');
    expect(search.get('managedSystem')).toBe('ms2');
  });

  it.each([
    ['inbox', '/flow/inbox?managedSystem=ms1', '/flow/inbox'],
    ['triage', '/flow/triage?managedSystem=ms1', '/flow/triage'],
  ])('applies a stored managed_system_id all as a cleared scope for a %s view', async (view, start, pathname) => {
    rows = [row(A, '전체', { view, managed_system_id: 'all' })];
    await mount(start);
    await settle();
    await click('전체');
    expect(window.location.pathname).toBe(pathname);
    expect(new URLSearchParams(window.location.search).has('managedSystem')).toBe(false);
    expect(window.location.search).not.toContain('all');
  });

  it('leaves a stored view no table maps inert', async () => {
    rows = [row(A, '이상함', { view: 'mystery' })];
    await mount('/flow/dashboard');
    await settle();
    await click('이상함');
    expect(path()).toBe('/flow/dashboard');
  });

  it.each(['triage', 'my'].flatMap(view => ['all', 'mine'].map(tab => ({ view, tab }))))(
    'rejects a historical $view view with an Inbox-only $tab tab before navigating',
    async (filter) => {
      rows = [row(A, '잘못된 보기', filter)];
      await mount('/flow/dashboard');
      await settle();
      await click('잘못된 보기');
      expect(path()).toBe('/flow/dashboard');
      expect(toasts()).toEqual([['danger', '이 보기의 필터가 올바르지 않습니다.']]);
    },
  );

  it('applies a legacy scope-only filter to Inbox', async () => {
    rows = [row(A, '범위 보기', { managed_system_id: 'ms2' })];
    await mount('/flow/dashboard');
    await settle();
    await click('범위 보기');
    expect(window.location.pathname).toBe('/flow/inbox');
    expect(new URLSearchParams(window.location.search).get('managedSystem')).toBe('ms2');
  });

  it.each(['all', 'mine'])('applies an Inbox view with tab=%s', async (tab) => {
    rows = [row(A, '수신함 보기', { view: 'inbox', tab })];
    await mount('/flow/dashboard');
    await settle();
    await click('수신함 보기');
    expect(window.location.pathname).toBe('/flow/inbox');
    expect(new URLSearchParams(window.location.search).get('tab')).toBe(tab);
  });
});

// #4599: a page key of a menu that can save a view comes back from the saved view, or is listed here with its reason.
const NOT_SAVED = ['focus']; // the selected row: a view is a list filter, not one opened VOC

describe.each([['inbox', inboxRoute], ['triage', triageRoute]] as const)('a view saved on %s with every page key set', (menuId, route) => {
  it('opens with every key except the listed ones', async () => {
    const page = Object.fromEntries(route.pageKeys.map(key => [key, `value-${key}`]));
    await mount(`/flow/${menuId}?${new URLSearchParams(page)}`);
    await settle();
    await type('모든 조건');
    await act(async () => { go('/flow/dashboard'); });
    await act(async () => { applyButton('모든 조건').click(); });
    await settle();
    expect(window.location.pathname).toBe(`/flow/${menuId}`);
    const opened = new URLSearchParams(window.location.search);
    expect(route.pageKeys.filter(key => opened.get(key) !== page[key])).toEqual(NOT_SAVED);
  });
});

describe('session states', () => {
  it('shows a loading line, not 실서버 필요, while the list loads', async () => {
    let release!: () => void;
    getGate = new Promise<void>(resolve => { release = resolve; });
    await mount('/flow/dashboard');
    await settle();
    expect(host!.textContent).toContain('불러오는 중…');
    expect(host!.textContent).not.toContain('실서버 필요');
    expect(host!.textContent).not.toContain('VOC 처리함이나 분류');
    await act(async () => { release(); });
    await settle();
    expect(host!.textContent).not.toContain('불러오는 중…');
  });

  it('shows the session-lost wording once the session is retired', async () => {
    unauthorized = true;
    await mount('/flow/dashboard');
    await settle();
    expect(host!.textContent).toContain('세션이 만료되었습니다');
    expect(host!.textContent).not.toContain('실서버 필요');
  });
});

describe('delete and focus recovery', () => {
  const removeButton = (name: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="저장된 보기 ${name} 삭제"]`);
  const del = async (name: string) => {
    await act(async () => { removeButton(name)!.click(); });
    await settle();
  };
  const three = () => [row(A, 'A', { view: 'inbox' }), row(B, 'B', { view: 'inbox' }), row(C, 'C', { view: 'inbox' })];

  it('focuses the next surviving row', async () => {
    rows = three();
    await mount('/flow/dashboard');
    await settle();
    await del('B');
    expect(document.activeElement).toBe(removeButton('C'));
  });

  it('focuses the previous row when the last one is deleted', async () => {
    rows = three();
    await mount('/flow/dashboard');
    await settle();
    await del('C');
    expect(document.activeElement).toBe(removeButton('B'));
  });

  it('focuses the save input when the last row is deleted on 수신함', async () => {
    rows = [row(A, 'A', { view: 'inbox' })];
    await mount('/flow/inbox');
    await settle();
    await del('A');
    expect(document.activeElement).toBe(input());
  });

  it('keeps focus and reports a rejected delete through the toast', async () => {
    rows = three();
    failDelete = true;
    await mount('/flow/dashboard');
    await settle();
    const button = host!.querySelector<HTMLButtonElement>('button[aria-label="저장된 보기 B 삭제"]')!;
    button.focus();
    await del('B');
    expect(document.activeElement).toBe(button);
    expect(applyButton('B')).toBeTruthy();
    expect(toasts()).toEqual([['danger', '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.']]);
  });

  it('moves no focus when a delayed delete resolves after navigating away', async () => {
    rows = three();
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    await mount('/flow/inbox');
    await settle();
    await act(async () => { host!.querySelector<HTMLButtonElement>('button[aria-label="저장된 보기 B 삭제"]')!.click(); });
    await act(async () => { go('/flow/triage'); });
    await settle();
    input()!.focus();
    await act(async () => { release(); });
    await settle();
    expect(applyButton('B')).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it('keeps the focus the person moved on another route while the list is read again after a delete', async () => {
    rows = three();
    await mount('/flow/inbox');
    await settle();
    await act(async () => { host!.querySelector<HTMLButtonElement>('button[aria-label="저장된 보기 B 삭제"]')!.click(); });
    await settle();
    const read = await holdNextRead();
    await act(async () => { go('/flow/triage'); });
    input()!.focus();
    await read.answer();
    expect(applyButton('B')).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it('still recovers when the delayed delete resolves on the same route', async () => {
    rows = three();
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    await mount('/flow/dashboard');
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    await act(async () => { release(); });
    await settle();
    expect(document.activeElement).toBe(removeButton('C'));
  });

  it('sends one delete for one view however often its button is pressed, and again after a failure', async () => {
    rows = three();
    failDelete = true;
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    await mount('/flow/dashboard');
    await settle();
    const deletes = () => calls.filter(call => call.startsWith('DELETE')).length;
    await act(async () => { removeButton('B')!.click(); removeButton('B')!.click(); });
    expect(deletes()).toBe(1);
    await act(async () => { release(); });
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    expect(deletes()).toBe(2);
  });

  it('sends no second delete from a list that was closed and opened before the answer', async () => {
    rows = three();
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    const { adapter } = oneHost();
    await mount('/flow/dashboard', adapter);
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    act(() => { root!.unmount(); });
    host!.remove();
    await mount('/flow/dashboard', adapter);
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    expect(calls.filter(call => call.startsWith('DELETE'))).toHaveLength(1);
    await act(async () => { release(); });
    await settle();
    expect(applyButton('B')).toBeNull();
  });

  it('a delete answered in the next session replaces the read under way there, whose answer lands once', async () => {
    rows = three();
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    const { adapter, renew } = oneHost();
    await mount('/flow/dashboard', adapter);
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    await act(async () => { renew(); });
    await settle();
    expect(applyButton('A')).not.toBeNull();
    // The new generation reads its list again while the earlier delete is still unanswered.
    let answerRead!: () => void;
    getGate = new Promise<void>(resolve => { answerRead = resolve; });
    await act(async () => { void featureQueryClient.invalidateQueries({ queryKey: ['saved-views', 'voc'] }); });
    const before = { reads: calls.filter(call => call.startsWith('GET')).length, writes: listState().dataUpdateCount };
    expect(listState().fetchStatus).toBe('fetching');
    await act(async () => { release(); });
    await settle();
    expect({ reads: calls.filter(call => call.startsWith('GET')).length, writes: listState().dataUpdateCount }).toEqual({ ...before, reads: before.reads + 1 });
    await act(async () => { answerRead(); });
    await settle();
    expect(listState().dataUpdateCount).toBe(before.writes + 1);
    expect(applyButton('A')).not.toBeNull();
    expect(applyButton('B')).toBeNull();
  });

  it('a view deleted before the session changed leaves a list the next session had already read', async () => {
    rows = three();
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    const { adapter, renew } = oneHost();
    await mount('/flow/dashboard', adapter);
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    await act(async () => { renew(); });
    await settle();
    expect(applyButton('B')).not.toBeNull();
    await act(async () => { release(); });
    await settle();
    expect(applyButton('A')).not.toBeNull();
    expect(applyButton('B')).toBeNull();
  });

  it('a delete answered in the next session shows there what was deleted elsewhere (ADR-0071 decision 5)', async () => {
    rows = three();
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    const { adapter, renew } = oneHost();
    await mount('/flow/dashboard', adapter);
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    await act(async () => { renew(); });
    await settle();
    const reads = () => calls.filter(call => call.startsWith('GET')).length;
    const before = reads();
    expect(listState()).toMatchObject({ fetchStatus: 'idle', isInvalidated: false });
    expect(applyButton('C')).not.toBeNull();
    rows = rows.filter(view => view.id !== C);
    await act(async () => { release(); });
    await settle();
    expect(reads()).toBe(before + 1);
    expect(applyButton('A')).not.toBeNull();
    expect(applyButton('B')).toBeNull();
    expect(applyButton('C')).toBeNull();
  });

  it('a deleted view stays away and the focus on its neighbour when the read after the delete fails', async () => {
    rows = three();
    await mount('/flow/dashboard');
    await settle();
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(null, { status: 204 }));
    vi.mocked(fetch).mockImplementationOnce(async () => json({ code: 'internal.error', message: 'x' }, 500));
    const pressed = removeButton('B')!;
    pressed.focus();
    await act(async () => { pressed.click(); });
    await settle();
    expect(listState().status).toBe('error');
    expect(applyButton('B')).toBeNull();
    expect(applyButton('A')).not.toBeNull();
    expect(document.activeElement).toBe(removeButton('C'));
  });

  it('can apply a retained view after a failed read and can delete it once confirmed again', async () => {
    rows = three();
    await mount('/flow/dashboard');
    await settle();
    vi.mocked(fetch).mockImplementationOnce(async () => json({ code: 'internal.error', message: 'x' }, 500));
    await act(async () => { void featureQueryClient.invalidateQueries({ queryKey: ['saved-views', 'voc'] }); });
    await settle();
    const deletes = () => calls.filter(call => call.startsWith('DELETE '));
    await del('B');
    expect(deletes()).toHaveLength(0);
    expect(removeButton('B')!.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { applyButton('B').click(); });
    expect(window.location.pathname).toBe('/flow/inbox');

    await (await holdNextRead()).answer();
    await del('B');
    expect(deletes()).toHaveLength(1);
    expect(applyButton('B')).toBeNull();
  });

  it('offers a retry beside retained views when the refresh after a delete fails', async () => {
    rows = three();
    await mount('/flow/dashboard');
    await settle();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      rows = rows.filter(view => view.id !== B);
      return new Response(null, { status: 204 });
    });
    vi.mocked(fetch).mockImplementationOnce(async () => json({ code: 'internal.error', message: 'x' }, 500));
    await del('B');

    expect(applyButton('A')).toBeTruthy();
    expect(removeButton('A')!.getAttribute('aria-disabled')).toBe('true');
    expect(host!.querySelector('[role="status"]')?.textContent ?? '').toContain('저장된 보기를 불러오지 못했습니다.');
    const retry = Array.from(host!.querySelectorAll('button')).find(button => button.textContent === '다시 시도');
    expect(retry).toBeDefined();
    const focusHome = retry!.closest('[tabindex="-1"]');
    expect(focusHome).not.toBeNull();
    retry!.focus();
    await act(async () => { retry!.click(); });
    await settle();

    expect(host!.textContent).not.toContain('저장된 보기를 불러오지 못했습니다.');
    expect(document.activeElement === focusHome).toBe(true);
    expect(removeButton('A')!.getAttribute('aria-disabled')).toBeNull();
    await del('A');
    expect(applyButton('A')).toBeNull();
  });

  it('a delete replaces a read that began before it, and shows what was deleted elsewhere', async () => {
    rows = three();
    await mount('/flow/dashboard');
    await settle();
    const early = json({ items: three() });
    let answerRead!: () => void;
    const held = new Promise<void>(resolve => { answerRead = resolve; });
    vi.mocked(fetch).mockImplementationOnce(async () => { await held; return early; });
    await act(async () => { void featureQueryClient.invalidateQueries({ queryKey: ['saved-views', 'voc'] }); });
    rows = rows.filter(view => view.id !== C);
    await act(async () => { removeButton('B')!.click(); });
    await settle();
    await act(async () => { answerRead(); });
    await settle();
    expect(applyButton('A')).not.toBeNull();
    expect(applyButton('B')).toBeNull();
    expect(applyButton('C')).toBeNull();
  });

  it('a delete also shows what was deleted elsewhere since the list was read', async () => {
    rows = three();
    await mount('/flow/dashboard');
    await settle();
    rows = rows.filter(view => view.id !== C);
    await act(async () => { removeButton('B')!.click(); });
    await settle();
    expect(applyButton('A')).not.toBeNull();
    expect(applyButton('B')).toBeNull();
    expect(applyButton('C')).toBeNull();
  });

  it('a read from before the delete does not bring the view back', async () => {
    rows = three();
    await mount('/flow/dashboard');
    await settle();
    const early = json({ items: three() });
    let answerRead!: () => void;
    const held = new Promise<void>(resolve => { answerRead = resolve; });
    vi.mocked(fetch).mockImplementationOnce(async () => { await held; return early; });
    await act(async () => { void featureQueryClient.invalidateQueries({ queryKey: ['saved-views', 'voc'] }); });
    await act(async () => { removeButton('B')!.click(); });
    await settle();
    expect(applyButton('B')).toBeNull();
    await act(async () => { answerRead(); });
    await settle();
    expect(applyButton('A')).not.toBeNull();
    expect(applyButton('B')).toBeNull();
  });

  it('a delete answered after the session ended leaves the emptied cache empty', async () => {
    rows = three();
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    const { adapter } = oneHost();
    await mount('/flow/dashboard', adapter);
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    await act(async () => { retireFeatureSession(adapter); });
    await settle();
    expect(featureQueryClient.getQueryCache().getAll()).toHaveLength(0);
    await act(async () => { release(); });
    await settle();
    expect(featureQueryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it('keeps focus the user moved to another row in the same list while delete is in flight', async () => {
    rows = three();
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => { release = resolve; });
    await mount('/flow/dashboard');
    await settle();
    await act(async () => { removeButton('B')!.click(); });
    const other = applyButton('A')!;
    other.focus();
    await act(async () => { release(); });
    await settle();
    expect(applyButton('B')).toBeNull();
    expect(document.activeElement).toBe(other);
  });
});

describe('reads started after a confirmed write', () => {
  const initialRows = () => [row(A, 'A', { view: 'inbox' }), row(B, 'B', { view: 'inbox' }), row(C, 'C', { view: 'inbox' })];
  const remove = (name: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="저장된 보기 ${name} 삭제"]`)!.click();
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(answer => { resolve = answer; });
    return { promise, resolve };
  }
  const deleteAnswer = (id: string) => {
    const gate = deferred<void>();
    deleteGates.set(id, gate.promise);
    return gate.resolve;
  };

  function controlReads() {
    const requests: { signal: AbortSignal; answer: (response: Response) => void; snapshot: Response }[] = [];
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if ((init?.method ?? 'GET') !== 'GET') return original(input, init);
      const { promise, resolve } = deferred<Response>();
      requests.push({ signal: init!.signal!, answer: resolve, snapshot: json({ items: rows }) });
      return promise; // Let an aborted request answer late as well.
    });
    return requests;
  }

  it.each(['success', 'failure'])('a next-session first read is replaced after delete, with replacement %s', async outcome => {
    rows = initialRows();
    const answerDelete = deleteAnswer(B);
    const { adapter, renew } = oneHost();
    await mount('/flow/dashboard', adapter);
    await settle();
    await act(async () => { remove('B'); });
    const reads = controlReads();
    await act(async () => { renew(); });
    await settle();
    expect(reads).toHaveLength(1);
    rows = rows.filter(view => view.id !== C);

    const inserted: string[] = [];
    const observer = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) inserted.push(node.textContent ?? '');
    });
    observer.observe(host!, { childList: true, subtree: true });
    try {
      await act(async () => { answerDelete(); });
      await settle();
      expect(host!.textContent).toContain('불러오는 중…');
      expect(inserted.join('')).not.toMatch(/저장된 보기를 불러오지 못했습니다|VOC 처리함이나 분류/);
    } finally {
      observer.disconnect();
    }

    await act(async () => {
      const replacement = reads[1];
      replacement?.answer(outcome === 'success' ? replacement.snapshot : json({ code: 'internal.error', message: 'x' }, 500));
      reads[0]!.answer(reads[0]!.snapshot);
    });
    await settle();
    expect(Boolean(applyButton('B'))).toBe(false);
    expect(Boolean(applyButton('C'))).toBe(false);
    expect(host!.textContent).not.toContain('VOC 처리함이나 분류');
    if (outcome === 'success') expect(Boolean(applyButton('A'))).toBe(true);
    else {
      expect(Boolean(applyButton('A'))).toBe(false);
      expect(host!.textContent).toContain('저장된 보기를 불러오지 못했습니다.');
    }
    expect(reads[0]!.signal.aborted).toBe(true);
    expect(reads).toHaveLength(2);
  });

  it('replaces the first read after save and shows the new view', async () => {
    const reads = controlReads();
    await mount('/flow/inbox', undefined, { waitForInitialRead: false });
    await settle();
    expect(reads).toHaveLength(1);
    await type('새 보기');
    await act(async () => {
      const replacement = reads[1];
      replacement?.answer(replacement.snapshot);
      reads[0]!.answer(reads[0]!.snapshot);
    });
    await settle();
    expect(Boolean(applyButton('새 보기'))).toBe(true);
    expect(reads[0]!.signal.aborted).toBe(true);
    expect(reads).toHaveLength(2);
  });

  it('a save answered after retirement makes no list request', async () => {
    const { adapter } = oneHost();
    await mount('/flow/inbox', adapter);
    const answerSave = deferred<void>();
    const original = vi.mocked(fetch).getMockImplementation()!;
    let submitted = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method === 'POST') {
        submitted = true;
        await answerSave.promise;
      }
      return original(input, init);
    });
    await type('새 보기');
    expect(submitted).toBe(true);
    await act(async () => { retireFeatureSession(adapter); });
    expect(featureQueryClient.getQueryCache().getAll()).toHaveLength(0);
    const before = calls.filter(call => call.startsWith('GET'));
    await act(async () => { answerSave.resolve(); });
    await settle();
    expect(posted).toHaveLength(1);
    expect(calls.filter(call => call.startsWith('GET'))).toEqual(before);
    expect(featureQueryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(host!.textContent).toContain('세션이 만료되었습니다');
  });

  it('replaces the pending read for each of two delete answers in order', async () => {
    rows = initialRows();
    const answerB = deleteAnswer(B);
    const answerC = deleteAnswer(C);
    const { adapter, renew } = oneHost();
    await mount('/flow/dashboard', adapter);
    await settle();
    await act(async () => { remove('B'); remove('C'); });
    const reads = controlReads();
    await act(async () => { renew(); });
    await settle();
    await act(async () => { answerB(); });
    await settle();
    expect(reads).toHaveLength(2);
    expect(reads[0]!.signal.aborted).toBe(true);
    await act(async () => { answerC(); });
    await settle();
    expect(reads).toHaveLength(3);
    expect(reads[1]!.signal.aborted).toBe(true);
    await act(async () => {
      for (const read of [...reads].reverse()) read.answer(read.snapshot);
    });
    await settle();
    expect(Boolean(applyButton('A'))).toBe(true);
    expect(Boolean(applyButton('B'))).toBe(false);
    expect(Boolean(applyButton('C'))).toBe(false);
  });
});

// #597 migration of the retained #972 focus regressions from the old sidebar.
describe('saved-view focus and drafts across navigation (#597)', () => {
  function outside() {
    const field = document.createElement('input');
    field.setAttribute('aria-label', 'main-content-input');
    host!.append(field);
    field.value = 'draft stays';
    field.focus();
    return field;
  }
  it('a same-route delayed delete leaves outside focus and draft alone', async () => {
    rows = [row(A, 'A', {view: 'inbox'}), row(B, 'B', {view: 'inbox'})];
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => {release = resolve;});
    await mount('/flow/inbox'); await settle();
    await act(async () => {host!.querySelector<HTMLButtonElement>('button[aria-label="저장된 보기 A 삭제"]')!.click();});
    const field = outside();
    await act(async () => {release();}); await settle();
    expect(applyButton('A')).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('draft stays');
  });
  it('a rejected delete never moves focus the user placed outside', async () => {
    rows = [row(A, 'A', {view: 'inbox'})]; failDelete = true;
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => {release = resolve;});
    await mount('/flow/inbox'); await settle();
    await act(async () => {host!.querySelector<HTMLButtonElement>('button[aria-label="저장된 보기 A 삭제"]')!.click();});
    const field = outside();
    await act(async () => {release();}); await settle();
    expect(applyButton('A')).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('draft stays');
  });
  it('leaving and returning before a delete resolves never revives old focus recovery', async () => {
    rows = [row(A, 'A', {view: 'inbox'}), row(B, 'B', {view: 'inbox'})];
    let release!: () => void;
    deleteGate = new Promise<void>(resolve => {release = resolve;});
    await mount('/flow/inbox'); await settle();
    await act(async () => {host!.querySelector<HTMLButtonElement>('button[aria-label="저장된 보기 A 삭제"]')!.click();});
    await act(async () => {go('/flow/triage');}); await settle();
    await act(async () => {go('/flow/inbox');}); await settle();
    const field = outside();
    await act(async () => {release();}); await settle();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('draft stays');
  });
  it('keeps a long name discoverable through its full title and clipped label', async () => {
    const name = '가'.repeat(200);
    rows = [row(A, name, {view: 'inbox'})];
    await mount('/flow/inbox'); await settle();
    expect(applyButton(name).title).toBe(name);
    expect(applyButton(name).querySelector('span')!.classList.contains('truncate')).toBe(true);
  });
});

// Both completion orders retain the #972 concurrent-delete assertion from AppSidebar.
it.each([[C, B], [B, C]])('concurrent deletes settling %s then %s focus the surviving neighbour', async (first, second) => {
  rows = [row(A, 'A', { view: 'inbox' }), row(B, 'B', { view: 'inbox' }), row(C, 'C', { view: 'inbox' })];
  const releases = new Map<string, () => void>();
  for (const id of [B, C]) deleteGates.set(id, new Promise<void>(resolve => { releases.set(id, resolve); }));
  await mount('/flow/inbox'); await settle();
  await act(async () => {
    for (const name of ['C', 'B']) {
      const button = host!.querySelector<HTMLButtonElement>(`button[aria-label="저장된 보기 ${name} 삭제"]`)!;
      button.focus(); button.click();
    }
  });
  expect(calls.filter(call => call.startsWith('DELETE ')).map(call => call.split('/').at(-1))).toEqual([C, B]);
  // Each answer takes its own row away, so no row stays that can no longer be deleted.
  await act(async () => { releases.get(first)?.(); releases.get(second)?.(); });
  await settle();
  const removeButton = (name: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="저장된 보기 ${name} 삭제"]`);
  expect(document.activeElement).toBe(removeButton('A'));
  expect(applyButton('B')).toBeNull();
  expect(applyButton('C')).toBeNull();
  await (await holdNextRead()).answer();
  expect(document.activeElement).toBe(removeButton('A'));
  expect(applyButton('B')).toBeNull();
  expect(applyButton('C')).toBeNull();
});
