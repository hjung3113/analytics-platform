// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, spaceId, type ApiResponse, type EndpointSpec } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuFetch } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../../index';
import { GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE } from '../../endpoints';
import LifecyclePage from '../LifecyclePage';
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
