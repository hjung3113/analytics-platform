// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, spaceId, type ApiResponse, type EndpointSpec } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuFetch, usePlatform, useProtectedRead, type ProtectedReadOptions } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../../index';
import { GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE } from '../../endpoints';
import LifecyclePage from '../LifecyclePage';
import { protectedLifecycleApi } from '../lifecycleApi';
// eslint-disable-next-line ap/no-menu-mock-import -- Test-only: reuses the menu fixture and handlers without altering product code.
import { logLifecycleMock } from '../../mock/index';

/** The screen's read gate (contract §19), closed from the test: the real gate closes with Scope revalidation, a drill gap or a period change. */
const gate = vi.hoisted(() => ({ closed: false }));
vi.mock('@ap/kernel', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/kernel')>();
  return {
    ...actual,
    useMenuFetch: <P, T>(spec: EndpointSpec<P, T>) => {
      const fetcher = actual.useMenuFetch(spec);
      return { ...fetcher, ready: fetcher.ready && !gate.closed };
    },
    useProtectedRead: vi.fn(<P, T>(spec: EndpointSpec<P, T>, params: NoInfer<P>, options: ProtectedReadOptions = {}) => {
      const read = actual.useProtectedRead(spec, params, { ...options, enabled: (options.enabled ?? true) && !gate.closed });
      return { ...read, requestReady: read.requestReady && !gate.closed };
    }),
  };
});

vi.setConfig({ testTimeout: 30_000 });

const PROJECT = '14470000-0000-4000-8000-000000000101';
const ROUND = '14470000-0000-4000-8000-000000000201';
const REQUEST = '14470000-0000-4000-8000-000000000301';
const ATTEMPT = '14470000-0000-4000-8000-000000000401';
const EXCERPT = 'SYNTHETIC FIXTURE · 이벤트 형식 해석 실패';
/** While set, the excerpt read waits for it: the test decides when the re-read's answer arrives (an immediate answer raced the assertion before it). */
let heldExcerpt: Promise<void> | null = null;
const registry = createRegistry({ permissions: [GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE], spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-models' }], groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }], menus: manifests });
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
function Slot() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
let restore: () => void;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  gate.closed = false;
  heldExcerpt = null;
  restore = stubCompactTableGeometry();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); restore(); });

/** One adapter per mount: a new adapter would be a new session generation and remount everything. */
function treeOf() {
  const session = testSession(['platform:view', GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE], { user: { id: 'admin' } });
  const adapter = testAdapter({ session: () => session, menuQuery: async q => {
    if (q.endpoint === 'logLifecycle.excerpt') await heldExcerpt;
    const endpoint = logLifecycleMock.find(e => e.spec.id === q.endpoint);
    return ok(endpoint ? await endpoint.handle({ params: q.params, actor: 'admin' } as never) : null);
  } });
  return () => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider><LifecyclePage params={{ projectId: PROJECT, roundId: ROUND }} /><Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>;
}
// IM-05 (#3733): rule openers are named «<id> · <description> <open detail>».
function buttonMatching(pattern: RegExp) {
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => pattern.test(b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''));
  if (!node) throw new Error(`Missing button ${pattern}`);
  return node;
}
function button(name: string) {
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name || b.getAttribute('aria-label') === name);
  if (!node) throw new Error(`Missing button ${name}`);
  return node;
}
async function waitFor(assertion: () => void) {
  for (let i = 0; i < 50; i++) {
    await act(async () => { await settleQueries(); });
    try { assertion(); return; } catch (error) { if (i === 49) throw error; }
  }
}

it('resolves ownerActorId in the project history snapshot, shows «…» while pending, and keeps the full ID only in title without a copy button (#4085 row 25)', async () => {
  window.history.replaceState(null, '', `/log/models/${PROJECT}?v=1&tab=history`);
  const actorId = 'fa000000-0000-4000-8000-000000000001';
  const unnamedId = 'fb000000-0000-4000-8000-000000000002';
  let resolveLookup!: (members: readonly { userId: string; displayName: string; affiliation: string }[]) => void;
  const lookupPeople = vi.fn(
    () => new Promise<readonly { userId: string; displayName: string; affiliation: string }[]>(resolve => { resolveLookup = resolve; }),
  );
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'admin' } });
  const adapter = testAdapter({ session: () => session, lookupPeople, menuQuery: async q => {
    if (q.endpoint === 'logLifecycle.projectEvents') {
      return ok({
        rows: [
          { id: 'event-1', kind: 'updated', at: '2026-12-01T00:20:00Z', actor: { id: 'admin', displayName: 'Admin' }, before: { ownerActorId: unnamedId }, after: { ownerActorId: actorId }, reason: null },
        ],
        total: 1,
      });
    }
    const endpoint = logLifecycleMock.find(e => e.spec.id === q.endpoint);
    return ok(endpoint ? await endpoint.handle({ params: q.params, actor: 'admin' } as never) : null);
  } });
  act(() => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><LifecyclePage params={{ projectId: PROJECT }} /></PlatformProvider></I18nProvider>));

  // Pending lookup shows «…» with the full raw ID preserved in title only (no short UUID prefix, no copy button).
  await waitFor(() => expect(container.textContent).toContain('담당: …'));
  expect(container.textContent).not.toContain('fa000000');
  expect(container.textContent).not.toContain('fb000000');
  const beforeSpan = container.querySelector<HTMLElement>(`[title="${unnamedId}"]`);
  const afterSpan = container.querySelector<HTMLElement>(`[title="${actorId}"]`);
  expect(beforeSpan?.textContent).toBe('담당: …');
  expect(afterSpan?.textContent).toBe('담당: …');
  expect(container.querySelector('[aria-label*="복사"]')).toBeNull();

  // Late lookup resolves actorId to readable name and unnamedId (bare UUID) to «이름 확인 불가».
  await act(async () => {
    resolveLookup([
      { userId: actorId, displayName: '김담당', affiliation: '' },
      { userId: unnamedId, displayName: '99999999-9999-4999-8999-999999999999', affiliation: '' },
    ]);
    await settleQueries();
  });

  await waitFor(() => expect(container.textContent).toContain('담당: 김담당'));
  expect(container.querySelector<HTMLElement>(`[title="${actorId}"]`)?.textContent).toBe('담당: 김담당');
  expect(container.querySelector<HTMLElement>(`[title="${unnamedId}"]`)?.textContent).toBe('담당: 이름 확인 불가');
  expect(container.textContent).not.toContain('fa000000');
  expect(container.textContent).not.toContain('fb000000');
  expect(container.textContent).not.toContain('99999999-9999-4999-8999-999999999999');
});

describe('protected reads follow the screen read gate (#3565)', () => {
  it('hides a received excerpt once the gate closes and shows no cached body when it reopens', async () => {
    window.history.replaceState(null, '', `/log/models/${PROJECT}/rounds/${ROUND}?v=1&request=${REQUEST}&attempt=${ATTEMPT}&result=ERROR`);
    const tree = treeOf();
    act(() => root.render(tree()));
    await waitFor(() => expect(buttonMatching(/^TIME-001 · .+ 상세 열기$/)).toBeTruthy());
    act(() => buttonMatching(/^TIME-001 · .+ 상세 열기$/).click());
    await waitFor(() => expect(button('발췌 보기')).toBeTruthy());
    act(() => button('발췌 보기').click());
    await waitFor(() => expect(document.body.textContent).toContain(EXCERPT));

    gate.closed = true;
    await act(async () => { root.render(tree()); await settleQueries(); });
    expect(document.body.textContent).not.toContain(EXCERPT);

    // The reopened gate reads again; the answer is held back, so until it is released nothing from the earlier answer shows.
    let release!: () => void;
    heldExcerpt = new Promise<void>(resolve => { release = resolve; });
    gate.closed = false;
    await act(async () => { root.render(tree()); await settleQueries(); });
    expect(document.body.textContent).not.toContain(EXCERPT);
    release();
    await waitFor(() => expect(document.body.textContent).toContain(EXCERPT));
  });
});

describe('the lifecycle adapter reports the read gate apart from the caller (#3702)', () => {
  /** The adapter alone: on a screen the kernel's own withholding hides a wrong flag. */
  function mountRead() {
    window.history.replaceState(null, '', '/log/models?v=1');
    const answers: ((answer: ApiResponse<never>) => void)[] = [];
    const session = testSession(['platform:view'], { user: { id: 'admin' } });
    const adapter = testAdapter({ session: () => session, menuQuery: () => new Promise(resolve => answers.push(resolve)) });
    const { result, rerender, unmount } = renderHook(
      ({ enabled }) => protectedLifecycleApi.useRead<{ id: string }>('projectDetail', { projectId: PROJECT }, enabled),
      { initialProps: { enabled: true }, wrapper: ({ children }) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>{children}</PlatformProvider></I18nProvider> },
    );
    onTestFinished(unmount);
    return { answers, read: () => result.current, show: (enabled: boolean) => rerender({ enabled }) };
  }

  it('says closed only for a wanted read, and withholds the received answer', async () => {
    const f = mountRead();
    await waitFor(() => expect(f.answers).toHaveLength(1));
    expect(f.read()).toMatchObject({ refreshing: true, data: null, protection: { gateClosed: false, outcome: 'pending' } });
    await act(async () => f.answers[0]!(ok({ id: PROJECT })));
    await waitFor(() => expect(f.read()).toMatchObject({ refreshing: false, data: { id: PROJECT }, protection: { gateClosed: false, outcome: 'answered' } }));

    gate.closed = true;
    f.show(true);
    expect(f.read()).toMatchObject({ refreshing: false, data: null, response: null, protection: { gateClosed: true, outcome: 'pending' } });
    f.show(false);
    expect(f.read()).toMatchObject({ refreshing: false, data: null, response: null, protection: { gateClosed: false } });
    gate.closed = false;
    f.show(false);
    expect(f.read()).toMatchObject({ refreshing: false, data: null, response: null, protection: { gateClosed: false } });
    expect(f.answers).toHaveLength(1);
  });

  it('reports a cancelled pending read as blocked', async () => {
    const f = mountRead();
    await waitFor(() => expect(f.answers).toHaveLength(1));
    // The adapter does not pass `cancel` on, so take it from the kernel read it holds.
    const held = vi.mocked(useProtectedRead).mock.results.at(-1)?.value as ReturnType<typeof useProtectedRead>;
    act(() => held.cancel!());
    expect(f.read()).toMatchObject({ status: 'error', refreshing: false, data: null, response: null, protection: { gateClosed: false, outcome: 'blocked' } });
  });
});

it('models filters stay usable while results are withheld', async () => {
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'admin' } });
  const code = 'B4164M-PROTECTED';
  const adapter = testAdapter({ session: () => session, menuQuery: async q => {
    if (q.endpoint !== 'logLifecycle.models') return ok(null);
    return ok({ rows: [{ id: PROJECT, code, name: code, vendorName: 'Synthetic maker', processes: [], updatedAt: '', validation: 'none', pendingRequests: 0, gateDecision: null, project: null }], total: 1 });
  } });
  const tree = () => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}><LifecyclePage params={{}} /></PlatformProvider></I18nProvider>;
  act(() => root.render(tree()));
  await waitFor(() => expect(container.textContent).toContain(code));
  const search = container.querySelector<HTMLInputElement>('input[type="search"]');
  expect(search).toBeTruthy();
  search?.focus();

  gate.closed = true;
  await act(async () => { root.render(tree()); await settleQueries(); });
  expect(container.textContent).not.toContain(code);
  expect(document.activeElement).toBe(search);
  expect(search?.disabled).toBe(false);

  gate.closed = false;
  await act(async () => { root.render(tree()); await settleQueries(); });
  await waitFor(() => expect(container.textContent).toContain(code));
  expect(document.activeElement).toBe(search);
});

it.each([false, true])('protected lifecycle activation and Retry preserve focus (move away: %s)', async moveAway => {
  window.history.replaceState(null, '', '/log/models?v=1&q=A');
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'admin' } });
  const calls: { q: unknown; resolve: (response: ApiResponse<never>) => void }[] = [];
  const adapter = testAdapter({ session: () => session, menuQuery: async request => {
    if (request.endpoint !== 'logLifecycle.models') return ok(null);
    return new Promise(resolve => calls.push({ q: (request.params as { q?: string }).q, resolve }));
  } });
  function Page() {
    const { setPage } = usePlatform();
    return <><button onClick={() => setPage({ q: 'A' })}>Read A</button><button onClick={() => setPage({ q: 'B' })}>Read B</button>
      <LifecyclePage params={{}} /></>;
  }
  const result = (code: string) => ok({ rows: [{ id: PROJECT, code, name: code, vendorName: 'Synthetic maker', processes: [],
    updatedAt: '', validation: 'none', pendingRequests: 0, gateDecision: null, project: null }], total: 1 });
  act(() => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Page /></PlatformProvider></I18nProvider>));
  await waitFor(() => expect(calls.map(call => call.q)).toEqual(['A']));
  expect(container.textContent).not.toContain('CURRENT-ANSWER');
  act(() => button('Read B').click());
  await waitFor(() => expect(calls.map(call => call.q)).toEqual(['A', 'B']));
  await act(async () => calls[1]!.resolve(result('B-ANSWER')));
  await waitFor(() => expect(container.textContent).toContain('B-ANSWER'));
  try {
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
      button('Read A').click();
      await settleQueries();
    });
    expect(calls.map(call => call.q)).toEqual(['A', 'B']);
    expect(container.textContent).not.toContain('B-ANSWER');
  } finally {
    act(() => window.dispatchEvent(new Event('online')));
  }
  await waitFor(() => expect(calls.map(call => call.q)).toEqual(['A', 'B', 'A']));
  await act(async () => calls[0]!.resolve(result('RETIRED-ANSWER')));
  expect(container.textContent).not.toContain('RETIRED-ANSWER');
  await act(async () => calls[2]!.resolve({ ...ok(null), outcome: 'error', recovery: { retryable: true } }));
  await waitFor(() => expect(button('다시 시도')).toBeTruthy());
  act(() => { button('다시 시도').focus(); button('다시 시도').click(); });
  await waitFor(() => expect(calls.map(call => call.q)).toEqual(['A', 'B', 'A', 'A']));
  const results = container.querySelector('[data-testid="log-models"] > section[tabindex="-1"]');
  expect(results).not.toBeNull();
  expect(document.activeElement).toBe(results);
  if (moveAway) button('Read B').focus();
  await act(async () => calls[3]!.resolve(result('CURRENT-ANSWER')));
  await waitFor(() => expect(container.textContent).toContain('CURRENT-ANSWER'));
  expect(document.activeElement).toBe(moveAway ? button('Read B') : results);
});

it('Requests withholds the current list and disables row selection when the read gate closes', async () => {
  window.history.replaceState(null, '', '/log/validation-requests?v=1');
  const code = 'B4164M-REQUEST-READ-GATE';
  const calls: ((answer: ApiResponse<never>) => void)[] = [];
  const request = {
    id: REQUEST, projectId: PROJECT, roundId: ROUND, modelCode: code, softwareLabel: null,
    roundSeq: 1, priority: 1, immediate: false, state: 'queued', createdAt: '2026-12-01T00:00:00Z',
    attemptCount: 0, maxAttempts: 1, requestedBy: { id: 'admin', displayName: 'Admin' },
  };
  const session = testSession(['platform:view', ROUND_MANAGE], { user: { id: 'admin' } });
  const adapter = testAdapter({ session: () => session, menuQuery: async query => {
    if (query.endpoint !== 'logLifecycle.requests') return ok(null);
    return new Promise(resolve => calls.push(resolve));
  } });
  const render = () => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><LifecyclePage params={{}} /></PlatformProvider></I18nProvider>);

  act(render);
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]!(ok({ rows: [request], total: 1 })));
  await waitFor(() => expect(container.textContent).toContain(code));
  const filter = button('전체');
  filter.focus();

  gate.closed = true;
  await act(async () => { render(); await settleQueries(); });
  expect(container.textContent).not.toContain(code);
  expect(container.querySelector(`button[title="${REQUEST}"]`)).toBeNull();
  expect(document.activeElement).toBe(filter);
  expect(calls).toHaveLength(1);

  gate.closed = false;
  await act(async () => { render(); await settleQueries(); });
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(container.textContent).not.toContain(code);
  await act(async () => calls[1]!(ok({ rows: [request], total: 1 })));
  await waitFor(() => expect(container.textContent).toContain(code));
});

it('Requests detail rejects an answered row for a different request', async () => {
  window.history.replaceState(null, '', `/log/validation-requests?v=1&request=${REQUEST}`);
  const code = 'B4164M-WRONG-REQUEST';
  const answer = {
    id: PROJECT, roundId: ROUND, projectId: PROJECT, modelCode: code, roundSeq: 1, state: 'queued',
    softwareLabel: null, priority: 1, immediate: false, attempts: [], version: '1',
  };
  const session = testSession(['platform:view', ROUND_MANAGE], { user: { id: 'admin' } });
  const query = vi.fn(async (input: { endpoint: string }) => {
    if (input.endpoint === 'logLifecycle.requestDetail') return ok(answer);
    return ok(input.endpoint === 'logLifecycle.requests' ? { rows: [], total: 0 } : null);
  });
  const adapter = testAdapter({ session: () => session, menuQuery: query });
  act(() => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider><LifecyclePage params={{}} /><Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>));

  await waitFor(() => expect(query.mock.calls.some(([input]) => input.endpoint === 'logLifecycle.requestDetail')).toBe(true));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain(code);
  expect(query.mock.calls.some(([input]) => input.endpoint === 'logLifecycle.roundDetail')).toBe(false);
});

it.each([false, true])('protected A entry withholds Models data without read proof (registration: %s)', async registration => {
  window.history.replaceState(null, '', `/logDev/log-models?v=1${registration ? `&register=${PROJECT}` : ''}`);
  const code = 'B4164M-UNPROVEN';
  const row = { id: PROJECT, code, name: code, vendorName: 'Synthetic maker', processes: [], updatedAt: '',
    validation: 'none', pendingRequests: 0, gateDecision: null, project: null };
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'admin' } });
  const adapter = testAdapter({ session: () => session, menuQuery: async q =>
    ok(q.endpoint === 'logLifecycle.models' ? { rows: [row], total: 1 } : null) });
  const read = protectedLifecycleApi.useRead;
  const stripProof = vi.spyOn(protectedLifecycleApi, 'useRead').mockImplementation((...args) =>
    ({ ...read(...args), protection: undefined }) as unknown as ReturnType<typeof read>);
  try {
    act(() => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><LifecyclePage params={{}} /></PlatformProvider></I18nProvider>));
    await waitFor(() => expect(stripProof.mock.results.some(result =>
      (result.value?.data as { rows?: typeof row[] } | null)?.rows?.[0]?.code === code)).toBe(true));
    expect(container.textContent).not.toContain(code);
    expect(container.querySelector('input[type="date"]')).toBeNull();
  } finally {
    stripProof.mockRestore();
  }
});


it.each([true, false])('Models uses a canonical URL target and admits only the same UUID (%s)', async sameTarget => {
  const modelId = 'abcdef00-0000-4000-8000-000000000101';
  const code = 'B4164M-EXACT-UUID';
  window.history.replaceState(null, '', `/logDev/log-models?v=1&modelId=${modelId.toUpperCase()}`);
  const query = vi.fn(async (q: { endpoint: string }) => ok(q.endpoint === 'logLifecycle.models' ? {
    rows: [{ id: sameTarget ? modelId : PROJECT, code, name: code, vendorName: 'Synthetic maker', processes: [],
      updatedAt: '', validation: 'none', pendingRequests: 0, gateDecision: null, project: null }], total: 1,
  } : null));
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'admin' } });
  const adapter = testAdapter({ session: () => session, menuQuery: query });
  act(() => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><LifecyclePage params={{}} /></PlatformProvider></I18nProvider>));
  await waitFor(() => expect(query).toHaveBeenCalledWith(expect.objectContaining({
    endpoint: 'logLifecycle.models', params: expect.objectContaining({ filters: [{ id: 'id', op: 'in', value: [modelId] }] }),
  }), expect.anything()));
  await waitFor(() => sameTarget
    ? expect(button(code)).toBeTruthy()
    : expect(container.textContent).toContain('불러오지 못했습니다'));
  if (!sameTarget) expect(container.textContent).not.toContain(code);
});
