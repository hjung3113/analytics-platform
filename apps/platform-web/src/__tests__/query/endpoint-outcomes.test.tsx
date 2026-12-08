import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { lazy, Suspense, useEffect, useState } from 'react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoadingBlock, StateMessage } from '@ap/components';
import { formatText, I18nProvider, pathFor, PlatformProvider, routeParamNames, useMenuQuery, usePlatform, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries } from '@ap/kernel/testing';
import { createMockAdapter, EQUIPMENT, getRole, jobsForEquipmentDay, setRole } from '@ap/mock-server';
import { Callout, DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { MOCK_AUDIT_EVENTS, MOCK_DIRECTORY, MOCK_ENDPOINTS } from '../../dev/mock-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { knownFailures, type KnownFailure } from './endpoint-outcomes.known-failures';
import { cutoffFailureKey, isApprovedFailureKey } from './endpoint-outcomes.release-cutoff';
import { unreachableEndpointGroups } from './endpoint-outcomes.unreachable';

const equipmentId = 'PHOTO0103';
const executionAnchor = jobsForEquipmentDay(EQUIPMENT.find(row => row.equipmentId === equipmentId)!, '2026-09-25')[0]!.anchor;
// Seed inputs for declared route parameters and drill keys. The registry still decides which screens to mount.
const routeSamples: Readonly<Record<string, string>> = {
  equipmentId,
  metricId: 'cycle_time',
  modelId: '00000003-0000-4000-8000-000000000008',
  itemId: '00000005-0000-4000-8000-000000000001',
  investigationId: '14730000-0000-4000-8000-000000000001',
  projectId: '14470000-0000-4000-8000-000000000101',
  roundId: '14470000-0000-4000-8000-000000000201',
  ruleSetKey: 'core',
  ruleKey: 'R-002',
  datasetId: '14810000-0000-4000-8000-000000000001',
  suiteRunId: '14810000-0000-4000-8000-000000000401',
};
const drillSamples: Readonly<Record<string, string>> = {
  drillRoom: 'PHOTO', drillStgroup: 'STG-PHOTO-A', drillEquipment: equipmentId,
  moduleType: 'PM', drillMotion: 'Pump', drillModule: 'PM1',
};
const pageSamples: Readonly<Record<string, string>> = {
  eqp: equipmentId, equipment: 'eqsynth01', entityType: 'job', anchor: String(executionAnchor),
};
const period = { from: '2026-09-24T09:00:00', to: '2026-09-26T09:00:00' };
const htmTable = { moduleType: 'PM', pins: 'table' };
const notices = {
  empty: /^(조건에 맞는 결과가 없습니다|결과 0건|위 안내 참고\(0건\))$/,
  too_large: /^(조회 범위가 너무 큽니다|위 안내 참고\(조회 과대\))$/,
  forbidden: /^(이 Scope에 접근 권한이 없습니다|위 안내 참고\(권한 없음\))$/,
} as const;
const outcomes = ['empty', 'too_large', 'forbidden'] as const;
type Outcome = typeof outcomes[number];
type Address = ReturnType<typeof addresses>[number];
type ScreenState = ReturnType<typeof screenState>;
type Overrides = ReadonlyMap<string, Outcome>;
type ReadPanel = NonNullable<MenuEntry['panels']>[number];
const findings: { screen: string; address: string; endpoints: readonly string[]; outcome: Outcome;
  mode: 'endpoint' | 'menu'; result: 'hard failure' | 'text only'; detail: string }[] = [];
const exercised = { endpoint: 0, menu: 0 };
const deniedMenus: { screen: string; address: string; overridden: string[]; answered: string[] }[] = [];

const endpointIds = new Set(MOCK_ENDPOINTS.map(({ spec }) => spec.id));
const scopeTargetingReads = MOCK_ENDPOINTS.filter(({ spec }) => Object.hasOwn(spec.paramKeys, 'targetScopeId'));
const menuIds = new Set(MOCK_ENDPOINTS.map(({ spec }) => spec.menuId));
const menus = registry.menus.filter(menu => menuIds.has(menu.id) || (menu.parent && menuIds.has(menu.parent)));
const covered = new Set<string>();
const answered = new Set<string>();
const surveyedMenus = new Set<string>();
// Keep the first assembled survey's reach as a floor. New endpoints can increase coverage.
const MIN_COVERED_ENDPOINTS = 95;
const originalRole = getRole();
const knownFailureKeys = new Set(knownFailures.map(failureKey));
const observedKnownFailures = new Set<string>();

function failureKey(failure: KnownFailure) {
  return JSON.stringify(failure);
}

function assertUnreachable(reached: ReadonlySet<string>, declared: readonly string[]) {
  const reachedDespiteDeclaration = declared.filter(id => reached.has(id));
  expect(reachedDespiteDeclaration, 'Declared unreachable endpoints returned a response').toEqual([]);
}

function failureLabel(failure: KnownFailure) {
  return failure.join(' / ');
}

it('keeps known failures within the v0.62.0 cutoff without duplicate rows', () => {
  expect(knownFailures).toHaveLength(knownFailureKeys.size);
  expect(knownFailures).toHaveLength(new Set(knownFailures.map(cutoffFailureKey)).size);
  const added = knownFailures.filter(failure => !isApprovedFailureKey(cutoffFailureKey(failure)));
  expect(added.map(failureLabel), 'New known failures cannot be added').toEqual([]);
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // jsdom has no matchMedia; a screen that reads a media query (the log explorer's narrow layout) gets the desktop answer.
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setRole('admin');
});
afterEach(() => {
  cleanup();
  setRole(originalRole);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function addresses(menu: MenuEntry) {
  if (!menu.component) return [];
  const routeKeys = routeParamNames(menu.path);
  if (routeKeys.some(key => !Object.hasOwn(routeSamples, key))) return [];
  const params = Object.fromEntries(routeKeys.map(key => [key, routeSamples[key]!]));
  const base = new URLSearchParams({ v: '1' });
  // A read can take the selected Scope as a targeting param on a Scope-optional screen.
  if (menu.requiresScope || scopeTargetingReads.some(({ spec }) => spec.menuId === (menu.parent ?? menu.id))) {
    base.set('scopeId', 'MEM');
  }
  if (menu.context.time === 'apply') {
    const range = menu.pageKeys?.includes('equipment')
      ? { from: '2026-01-01T10:00:00', to: '2026-01-01T10:30:00' } : period;
    for (const [key, value] of Object.entries(range)) base.set(key, value);
  }
  if (menu.context.roomNames === 'apply') base.set('roomNames', 'PHOTO');
  if (menu.id === 'improvement-item') params.itemId = '13280000-0000-4000-8000-000000000001';
  for (const [key, value] of Object.entries(pageSamples)) {
    if (menu.pageKeys?.includes(key)) base.set(key, value);
  }
  const searches = [base];
  if (routeKeys.includes('metricId') && menu.pageKeys?.includes('version')) {
    searches.push(new URLSearchParams([...base, ['version', '4']]));
  }
  if (menu.id === 'log-knowledge-search') searches.push(new URLSearchParams([...base, ['q', 'STEP_PROCESS']]));
  if (menu.id === 'configuration') searches.push(new URLSearchParams([...base, ['axis', 'equipment']]));
  for (const level of menu.drill?.levels ?? []) {
    const value = drillSamples[level.key];
    if (!value) break;
    const next = new URLSearchParams(searches.at(-1));
    next.set(level.key, value);
    searches.push(next);
  }
  if (menu.pageKeys?.includes('pins') && menu.pageKeys.includes('moduleType')) {
    const deepest = searches.at(-1)!;
    const motion = searches.find(search => search.has('drillMotion') && !search.has('drillModule'));
    searches.push(new URLSearchParams([...base, ...Object.entries(htmTable)]));
    searches.push(new URLSearchParams([...deepest, ['pins', 'table'], ['focus', equipmentId]]));
    if (motion) searches.push(new URLSearchParams([...motion, ['motionBasis', 'day']]));
    for (const panel of menu.panels ?? []) {
      // The Module step renders the automatic trend under its own dock ID.
      const drill = panel.id === 'trend' && motion ? motion : deepest;
      if (panel.endpoints.length) searches.push(new URLSearchParams([...drill, ['pins', panel.id]]));
    }
  }
  return searches.map(search => ({ params, search }));
}

function DetailHost() {
  const { ref } = useDetailPanelSlotHost();
  return <aside ref={ref} aria-label="상세 패널" />;
}

/** The SDK loading state (`LoadingBlock`): a screen showing it has not finished its first answer. */
const SDK_LOADING = '[role="status"][aria-busy="true"]';
const LOADING_WAIT_MS = 3000;
const LOADING_POLL_MS = 10;

async function mount(menu: MenuEntry, { search, params }: Address, {
  crashes, endpointOutcomes, answered, readPanel,
}: { crashes?: string[]; endpointOutcomes?: Overrides; answered?: Set<string>; readPanel?: ReadPanel } = {}) {
  const Page = menu.component;
  if (!Page) throw new Error(`No platform screen for ${menu.id}`);
  const address = `${pathFor(menu, params)}?${search}`;
  const pins = new Set(search.getAll('pins'));
  const panelsToOpen = (menu.panels ?? []).filter(panel => pins.has(panel.id) && panel.id !== readPanel?.id);
  if (readPanel) panelsToOpen.push(readPanel);
  // Opening a tab writes a layout preference. Each control and forced mount starts with the default layout.
  vi.stubGlobal('localStorage', memoryStorage());
  const adapter = createMockAdapter({
    endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, equipmentAxes: EQUIPMENT_AXES,
    auditEvents: MOCK_AUDIT_EVENTS, people: MOCK_DIRECTORY, latency: 0, endpointOutcomes,
    // A read whose seed answers empty compares a forced empty with its declared sample, not with the same empty screen.
    probeSamples: true,
  });
  const received = new Map<string, Set<string>>();
  const pending = new Set<Promise<unknown>>();
  let requestsStarted = 0;
  const track = <T,>(reply: Promise<T>) => {
    requestsStarted++;
    pending.add(reply);
    const settled = () => { pending.delete(reply); };
    void reply.then(settled, settled);
    return reply;
  };
  window.history.replaceState(null, '', address);
  render(<I18nProvider>
    <PlatformProvider registry={registry} equipmentAxes={EQUIPMENT_AXES} adapter={{
      ...adapter,
      validateScope: (...args) => track(adapter.validateScope(...args)),
      menuQuery: (request, signal) => track(adapter.menuQuery(request, signal).then(reply => {
        const replies = received.get(request.endpoint) ?? new Set<string>();
        replies.add(reply.outcome);
        received.set(request.endpoint, replies);
        if (answered && endpointIds.has(request.endpoint)) answered.add(request.endpoint);
        return reply;
      })),
    }}>
      <DetailPanelSlotProvider>
        <main id="platform-main" tabIndex={-1}>
          <Suspense fallback={null}><Page params={params} /></Suspense>
        </main>
        <DetailHost />
      </DetailPanelSlotProvider>
    </PlatformProvider>
  </I18nProvider>, crashes ? { onCaughtError: error => crashes.push(`React error boundary: ${String(error)}`) } : undefined);
  await act(async () => { await vi.dynamicImportSettled(); });
  await settleMount();
  for (const panel of panelsToOpen) {
    const name = formatText(panel.title, 'ko', { module: search.get('drillModule') ?? 'Module' });
    const target = `${menu.id} / ${panel.id} (${name}) at ${address}`;
    const tabs = screen.queryAllByRole('tab', { name });
    if (tabs.length !== 1) {
      throw new Error(`${target}: ${tabs.length === 0 ? 'no matching tab' : `${tabs.length} matching tabs`}`);
    }
    await userEvent.click(tabs[0]!);
    await waitFor(() => expect(screen.getByRole('tab', { name }), target).toHaveAttribute('aria-selected', 'true'));
    await settleMount();
    if (panelBody(panel.id)?.dataset.dockVisible !== 'true') {
      throw new Error(`${target}: selected tab did not expose [data-dock-panel="${panel.id}"][data-dock-visible="true"]`);
    }
  }
  return received;

  async function settleMount() {
    // Work that is not a read (a hash check, a timer, a chunk a render starts) can keep an SDK loading state on screen after
    // every read has answered: keep settling while one shows. The deadline keeps a screen that never leaves it from hanging.
    const loadingDeadline = Date.now() + LOADING_WAIT_MS;
    let flushedThrough: number;
    let loading: boolean;
    do {
      flushedThrough = requestsStarted;
      await act(async () => {
        await Promise.allSettled(pending);
        await vi.dynamicImportSettled();
      });
      await settleQueries();
      await act(async () => { await vi.dynamicImportSettled(); });
      // Dockview positions open overlay content on the next animation frame.
      if (document.querySelector('.dv-render-overlay[style*="visibility: hidden"] [data-dock-visible="true"]')) {
        await act(async () => { await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); }); });
      }
      loading = document.querySelector(SDK_LOADING) !== null && Date.now() < loadingDeadline;
      if (loading) await act(async () => { await new Promise<void>(resolve => { setTimeout(resolve, LOADING_POLL_MS); }); });
    } while (pending.size > 0 || flushedThrough !== requestsStarted || loading);
  }
}

function panelBody(id: string) {
  return [...document.querySelectorAll<HTMLElement>('[data-dock-panel]')]
    .find(panel => panel.dataset.dockPanel === id) ?? null;
}

function hiddenReadPanel(menu: MenuEntry, endpoint: string) {
  return menu.panels?.find(panel => {
    if (!panel.endpoints.some(read => read.id === endpoint)) return false;
    const body = panelBody(panel.id);
    if (body) return body.dataset.dockVisible === 'false';
    // The SDK tab marker distinguishes an unmounted body from an optional panel absent from this layout.
    return [...document.querySelectorAll<HTMLElement>('[data-dock-tab]')].some(tab => tab.dataset.dockTab === panel.id);
  });
}

const screenRegions = '#platform-main, aside[aria-label="상세 패널"], [data-dock-visible="true"], [role="dialog"]:not([data-state="closed"]), dialog[open]';
const hiddenText = '[hidden], [data-dock-visible="false"], .hidden, .invisible, .sr-only, script, style, svg, template';
const statusRegions = '[aria-label], [aria-labelledby], [data-dock-visible], [data-widget-state], [data-outcome-banner], section, aside';
const retryNoticeRegions = '[role="alert"], [role="status"], [data-outcome-banner], div[data-tone]';
const retryName = /^(다시 시도|Retry)$/;
const EXCERPT_LENGTH = 340;
const EXCERPT_CONTEXT = 85;

function hidesText(element: Element) {
  if (element.matches(hiddenText)) return true;
  if (element instanceof HTMLOptionElement && !element.selected) return true;
  if (!(element instanceof HTMLElement)) return false;
  return element.style.display === 'none' || element.style.visibility === 'hidden' || element.style.visibility === 'collapse';
}

function isGenericReadError(element: Element, title: string) {
  if (outcomes.some(outcome => notices[outcome].test(title))) return false;
  const widget = element.parentElement;
  if (element.matches('p.text-xs') && widget?.matches('[data-widget-state]')) {
    const banner = document.getElementById(widget.getAttribute('aria-describedby') ?? '');
    return !!banner?.hasAttribute('data-outcome-banner')
      && (banner.classList.contains('border-text-danger-label') || banner.classList.contains('border-text-danger/28'));
  }
  if (!element.matches('div.font-semibold, span.font-semibold') || !widget) return false;
  if (widget.matches('[data-outcome-banner]')) return element.classList.contains('text-text-danger-label');
  // StateMessage puts its icon wrapper in the title and uses alert for danger.
  if (widget.firstElementChild !== element || !element.firstElementChild?.matches('span')) return false;
  return widget.matches('[role="alert"]');
}

function hasRetryAction(element: HTMLElement) {
  if (!element.querySelector('button, a[href], [role="button"], [role="link"]')) return false;
  const notice = within(element);
  return notice.queryAllByRole('button', {
    name: (name, button) => retryName.test(name) || !!button?.hasAttribute('data-outcome-retry'),
  }).length > 0
    || notice.queryAllByRole('link', { name: retryName }).length > 0;
}

function errorRegion(element: Element) {
  const root = element.closest(screenRegions);
  const regions: string[] = [];
  for (let current = element.parentElement; current && current !== root; current = current.parentElement) {
    if (!current.matches(statusRegions)) continue;
    const label = current.getAttribute('data-dock-panel') ?? current.getAttribute('aria-label')
      ?? document.getElementById(current.getAttribute('aria-labelledby') ?? '')?.textContent;
    if (label) {
      regions.unshift(label);
      continue;
    }
    const siblings = Array.from(current.parentElement?.children ?? []).filter(sibling => sibling.matches(statusRegions));
    regions.unshift(`${current.tagName.toLowerCase()}[${siblings.indexOf(current)}]`);
  }
  const rootLabel = root?.getAttribute('data-dock-panel') || root?.getAttribute('aria-label') || root?.id || root?.tagName.toLowerCase();
  return [rootLabel, ...regions].filter(Boolean).join(' / ');
}

function screenState() {
  const text: string[] = [];
  const counts = outcomes.map(() => 0);
  const errors: string[] = [];
  const retryNotices: string[] = [];
  function visit(element: Element) {
    if (hidesText(element)) return;
    if (element instanceof HTMLDetailsElement && !element.open) {
      const summary = element.querySelector(':scope > summary');
      if (summary) visit(summary);
      return;
    }
    const start = text.length;
    let ownText = '';
    for (const child of element.childNodes) {
      if (child instanceof Element) visit(child);
      else if (child instanceof Text) {
        text.push(child.data);
        ownText += child.data;
      }
    }
    const label = ownText.replace(/\s+/g, ' ').trim();
    if (label) {
      for (const [index, outcome] of outcomes.entries()) {
        if (notices[outcome].test(label)) counts[index]!++;
      }
      if (isGenericReadError(element, label)) errors.push(`${errorRegion(element)}: ${label}`);
    }
    if (element instanceof HTMLElement && element.matches(retryNoticeRegions) && hasRetryAction(element)) {
      retryNotices.push(`${errorRegion(element)}: ${normalizeText(text.slice(start).join(' '))}`);
    }
  }
  for (const region of document.querySelectorAll(screenRegions)) {
    if (region.parentElement?.closest(screenRegions)) continue;
    let ancestor = region.parentElement;
    while (ancestor && !hidesText(ancestor)) ancestor = ancestor.parentElement;
    if (!ancestor) visit(region);
  }
  return {
    text: normalizeText(text.join(' ')),
    notices: counts,
    errors,
    retryNotices,
  };
}

function normalizeText(text: string) {
  // Trace tokens change on each mock response; their presence and surrounding copy still count as visible text.
  return text.replace(/\s+/g, ' ').trim()
    .replace(/(추적 번호\s*:\s*)(?:corr-[\da-f]+-[\da-f]+|client-[\da-f-]+)/g, '$1[trace]');
}

function retryErrors(state: ScreenState, outcome: Outcome) {
  return outcome === 'too_large' || outcome === 'forbidden' ? state.retryNotices : [];
}

function textChange(before: string, after: string) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  // Include enough common text to identify the row or control whose value changed.
  const context = Math.max(0, start - EXCERPT_CONTEXT);
  return `${JSON.stringify(before.slice(context, context + EXCERPT_LENGTH))} → ${JSON.stringify(after.slice(context, context + EXCERPT_LENGTH))}`;
}

async function exercise(menu: MenuEntry, address: Address, control: ScreenState, endpoints: readonly string[], outcome: Outcome, mode: 'endpoint' | 'menu', setup?: Overrides, readPanel?: ReadPanel) {
  exercised[mode]++;
  const overrides = new Map(setup);
  for (const id of mode === 'menu' ? endpointIds : endpoints) overrides.set(id, outcome);
  const crashes: string[] = [];
  const onError = (event: ErrorEvent) => { crashes.push(`Uncaught error: ${event.message}`); };
  window.addEventListener('error', onError);
  try {
    const replies = await mount(menu, address, { crashes, endpointOutcomes: overrides, answered, readPanel });
    const observed = mode === 'menu' ? [...replies.keys()].filter(endpoint => overrides.has(endpoint)) : endpoints;
    const screenAddress = `${pathFor(menu, address.params)}?${address.search}`;
    if (mode === 'menu') deniedMenus.push({ screen: menu.id, address: screenAddress, overridden: [...new Set([...endpoints, ...observed])], answered: [...observed] });
    const failures = [...crashes];
    if (observed.length === 0) failures.push('No registered read returned a response');
    for (const endpoint of observed) {
      const received = replies.get(endpoint);
      if (!received?.has(outcome) || received.size !== 1) {
        failures.push(`${endpoint} response: ${[...(received ?? [])].join(', ') || 'none'}, expected ${outcome}`);
      }
    }
    const state = screenState();
    const presentationFailures: { kind: KnownFailure[4]; detail: string; known: boolean }[] = [];
    recordNewErrors(state.errors, control.errors);
    const index = outcomes.indexOf(outcome);
    const hasNotice = state.notices[index]! > control.notices[index]!;
    if (!hasNotice && state.text === control.text) {
      recordPresentationFailure('unchanged', `Visible text unchanged: ${JSON.stringify(state.text.slice(0, EXCERPT_LENGTH))}`);
    }
    // Preserve same-notice evidence when the new retry rule also finds a failure.
    const hasOriginalPresentationFailure = presentationFailures.length > 0;
    recordNewErrors(retryErrors(state, outcome), retryErrors(control, outcome));
    const allFailures = [...failures, ...presentationFailures.map(({ detail }) => detail)];
    if (allFailures.length > 0) {
      record('hard failure', allFailures.join(' | '), mode === 'menu' && observed.length ? observed : endpoints);
    } else if (!hasNotice) {
      record('text only', textChange(control.text, state.text), observed);
    }
    const unexpected = [...failures, ...presentationFailures.filter(({ known }) => !known).map(({ detail }) => detail)];
    return { replies, overrides, text: state.text, canCompare: failures.length === 0, hasOriginalPresentationFailure, presentationFailures, unexpected };

    function recordNewErrors(errors: readonly string[], controlErrors: readonly string[]) {
      const remainingErrors = [...controlErrors];
      for (const error of errors) {
        const prior = remainingErrors.indexOf(error);
        if (prior === -1) recordPresentationFailure('generic-error', `New generic error: ${error}`);
        else remainingErrors.splice(prior, 1);
      }
    }

    function recordPresentationFailure(kind: KnownFailure[4], detail: string) {
      // A menu-wide failure belongs to its whole set of answered reads. Every participant
      // needs a matching row, so a newly answering endpoint cannot inherit the exception.
      const keys = observed.map(endpoint => failureKey([menu.id, endpoint, outcome, mode === 'menu' ? 'menu-forbidden' : mode, kind]));
      const known = keys.length > 0 && keys.every(key => knownFailureKeys.has(key));
      if (known) for (const key of keys) observedKnownFailures.add(key);
      presentationFailures.push({ kind, detail, known });
    }
  } catch (error) {
    record('hard failure', `Mount or observation threw: ${String(error)}`, endpoints);
    expect.soft(error, `${menu.id} / ${endpoints.join(', ')} / ${outcome} (${mode})`).toBeUndefined();
  } finally {
    window.removeEventListener('error', onError);
    cleanup();
  }

  function record(result: typeof findings[number]['result'], detail: string, observed: readonly string[]) {
    findings.push({ screen: menu.id, address: `${pathFor(menu, address.params)}?${address.search}`, endpoints: observed, outcome, mode, result, detail });
  }
}

async function exerciseOutcomes(menu: MenuEntry, address: Address, control: ScreenState, endpoint: string, setup?: Overrides, readPanel?: ReadPanel) {
  const attempts = [];
  for (const outcome of outcomes) {
    const attempt = await exercise(menu, address, control, [endpoint], outcome, 'endpoint', setup, readPanel);
    if (attempt) expect.soft(attempt.unexpected, `${menu.id} / ${endpoint} / ${outcome} (endpoint)`).toEqual([]);
    attempts.push(attempt);
  }
  const sameNotice: KnownFailure[] = [];
  const first = attempts[0];
  if (first && attempts.every(attempt => attempt?.canCompare && attempt.text === first.text)) {
    for (const [index, outcome] of outcomes.entries()) {
      // Keep the existing failure kind when that attempt already failed a presentation check.
      if (attempts[index]?.hasOriginalPresentationFailure) continue;
      sameNotice.push([menu.id, endpoint, outcome, 'endpoint', 'same-notice']);
      findings.push({
        screen: menu.id, address: `${pathFor(menu, address.params)}?${address.search}`, endpoints: [endpoint], outcome,
        mode: 'endpoint', result: 'hard failure', detail: `Same visible text across forced outcomes: ${JSON.stringify(first.text.slice(0, EXCERPT_LENGTH))}`,
      });
    }
  }
  return { attempts, sameNotice };
}

it.each([
  { label: 'the same plain text', plain: true, expected: outcomes },
  { label: 'distinct SDK notices', plain: false, expected: [] },
])('compares forced outcomes rendered as $label', async ({ plain, expected }) => {
  const endpoint = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'logExplorer.investigations')!.spec;
  const titles = { empty: '조건에 맞는 결과가 없습니다', too_large: '조회 범위가 너무 큽니다', forbidden: '이 Scope에 접근 권한이 없습니다' };
  function Probe() {
    const { response } = useMenuQuery(endpoint, { page: 0, pageSize: 5 });
    const outcome = response?.outcome;
    if (outcome !== 'empty' && outcome !== 'too_large' && outcome !== 'forbidden') return <p>Home notices</p>;
    return plain ? <p>Notices unavailable</p> : <StateMessage icon={null} title={titles[outcome]} tone="warning" />;
  }
  const home = registry.menuById('home');
  if (!home.component) throw new Error('The outcome fixture requires the Home screen route');
  const menu = { ...home, component: lazy(async () => ({ default: Probe })) };
  const [address] = addresses(menu);
  await mount(menu, address!);
  const control = screenState();
  cleanup();
  const firstFinding = findings.length;
  await exerciseOutcomes(menu, address!, control, endpoint.id);
  expect(findings.slice(firstFinding).filter(finding => finding.result === 'hard failure').map(finding => finding.outcome)).toEqual(expected);
});

it.each([
  { label: 'work that is not a read', lazyBody: false },
  { label: 'a lazy body the answer starts', lazyBody: true },
])('reads the screen only after $label settles behind an SDK loading state', async ({ lazyBody }) => {
  const endpoint = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'logExplorer.investigations')!.spec;
  // Outlasts the request loop's own settling, as a hash check or a chunk load does on a slow runner.
  const later = <T,>(value: T) => new Promise<T>(resolve => { setTimeout(() => resolve(value), 60); });
  const LazyBody = lazy(() => later({ default: () => <p>Replay body</p> }));
  function Probe() {
    const { response } = useMenuQuery(endpoint, { page: 0, pageSize: 5 });
    const [ready, setReady] = useState(false);
    useEffect(() => { if (response && !lazyBody) void later(true).then(setReady); }, [response]);
    if (!response) return <LoadingBlock />;
    if (lazyBody) return <Suspense fallback={<LoadingBlock />}><LazyBody /></Suspense>;
    return ready ? <p>Replay body</p> : <LoadingBlock />;
  }
  const home = registry.menuById('home');
  if (!home.component) throw new Error('The outcome fixture requires the Home screen route');
  const menu = { ...home, component: lazy(async () => ({ default: Probe })) };
  const [address] = addresses(menu);
  await mount(menu, address!);
  expect(screenState().text).toContain('Replay body');
});

const markedRetry = <button type="button" data-outcome-retry>Refresh</button>;

it.each([
  { retryOn: 'empty', action: <button type="button">다시 시도</button>, expected: [] },
  { retryOn: 'forbidden', action: markedRetry, expected: ['generic-error'] },
] as const)('classifies a forced $retryOn with a neutral SDK retry notice', async ({ retryOn, action, expected }) => {
  const endpoint = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'logExplorer.investigations')!.spec;
  const titles = { empty: 'No saved investigations yet', too_large: 'Narrow the time window', forbidden: 'This site is restricted' };
  function Probe() {
    const { response } = useMenuQuery(endpoint, { page: 0, pageSize: 5 });
    const outcome = outcomes.find(value => value === response?.outcome);
    if (!outcome) return <p>Saved investigations</p>;
    return <StateMessage icon={null} title={titles[outcome]} action={outcome === retryOn ? action : undefined} />;
  }
  const home = registry.menuById('home');
  if (!home.component) throw new Error('The outcome fixture requires the Home screen route');
  const menu = { ...home, component: lazy(async () => ({ default: Probe })) };
  const [address] = addresses(menu);
  await mount(menu, address!);
  const control = screenState();
  cleanup();
  for (const outcome of outcomes) {
    const attempt = await exercise(menu, address!, control, [endpoint.id], outcome, 'endpoint');
    expect(attempt?.canCompare).toBe(true);
    expect(attempt?.text).toContain(titles[outcome]);
    expect(attempt?.presentationFailures.map(({ kind }) => kind)).toEqual(outcome === retryOn ? expected : []);
  }
});

it.each([
  { retryOn: 'too_large', actions: [<button type="button" aria-label="Retry">Try again</button>, markedRetry], expected: ['too_large'] },
  { retryOn: 'forbidden', actions: [<a href="#retry">다시 시도</a>, markedRetry], expected: ['forbidden'] },
  { retryOn: 'empty', actions: [markedRetry], expected: [] },
] as const)('classifies notice retry for $retryOn', async ({ retryOn, actions, expected }) => {
  const endpoint = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'logExplorer.investigations')!.spec;
  const titles = { empty: 'No saved investigations yet', too_large: 'Narrow the time window', forbidden: 'This site is restricted' };
  const home = registry.menuById('home');
  if (!home.component) throw new Error('The outcome fixture requires the Home screen route');
  for (const action of actions) {
    function Probe() {
      const { response } = useMenuQuery(endpoint, { page: 0, pageSize: 5 });
      const outcome = outcomes.find(value => value === response?.outcome);
      if (!outcome) return <p>Saved investigations</p>;
      return <Callout tone="amber" action={outcome === retryOn ? action : undefined}>{titles[outcome]}</Callout>;
    }
    const menu = { ...home, component: lazy(async () => ({ default: Probe })) };
    const [address] = addresses(menu);
    const genericErrors: Outcome[] = [];
    for (const outcome of outcomes) {
      const replies = await mount(menu, address!, { endpointOutcomes: new Map([[endpoint.id, outcome]]) });
      expect(replies.get(endpoint.id)).toEqual(new Set([outcome]));
      const state = screenState();
      expect(state.text).toContain(titles[outcome]);
      if (retryErrors(state, outcome).length > 0) genericErrors.push(outcome);
      cleanup();
    }
    expect(genericErrors).toEqual(expected);
  }
});

it.each(['Could not load the investigation.', 'Could not load model items.'])('counts a consumer load error in its own region (%s)', title => {
  const notice = <StateMessage icon={null} title={title} tone="danger" />;
  const { rerender } = render(<I18nProvider><main id="platform-main">
    <section aria-label="First panel">{notice}</section>
    <section aria-label="Second panel" />
  </main></I18nProvider>);
  const first = screenState().errors;
  rerender(<I18nProvider><main id="platform-main">
    <section aria-label="First panel" />
    <section aria-label="Second panel">{notice}</section>
  </main></I18nProvider>);
  expect(first).toHaveLength(1);
  expect(screenState().errors).toHaveLength(1);
  expect(screenState().errors).not.toEqual(first);
});

it('counts an SDK alert title with unfamiliar copy and allows an outcome-specific title', () => {
  render(<I18nProvider><main id="platform-main">
    <StateMessage icon={null} title="서버가 응답을 보내지 않았습니다." tone="danger" body="다시 시도하세요." />
    <StateMessage icon={null} title="조회 범위가 너무 큽니다" tone="warning" />
  </main></I18nProvider>);
  expect(screenState().errors).toEqual(['platform-main: 서버가 응답을 보내지 않았습니다.']);
});

it('counts an SDK danger state with retry after the consumer changes its message', () => {
  const view = (title: string) => <I18nProvider><main id="platform-main">
    <section aria-label="Results">
      <StateMessage icon={null} title={title} tone="danger" action={<button type="button">다시 시도</button>} />
    </section>
  </main></I18nProvider>;
  const { rerender } = render(view('Could not retrieve the investigation.'));
  expect(screenState().errors).toEqual(['platform-main / Results: Could not retrieve the investigation.']);
  rerender(view('The investigation could not be retrieved.'));
  expect(screenState().errors).toEqual(['platform-main / Results: The investigation could not be retrieved.']);
});

it('allows an explicit permission refusal rendered as an alert', () => {
  render(<main id="platform-main">
    <section aria-label="Review history"><p role="alert">You do not have permission to read review history.</p></section>
  </main>);
  expect(screenState().errors).toEqual([]);
});

it('rejects an unreachable declaration for a registered read that only answers under a refusal', async () => {
  const leading = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'home.notices')!.spec;
  const followUp = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'logExplorer.investigations')!.spec;
  function Probe() {
    const first = useMenuQuery(leading, { targetScopeId: null });
    useMenuQuery(followUp, { page: 0, pageSize: 5 }, { enabled: first.response?.outcome === 'forbidden' });
    return null;
  }
  const home = registry.menuById('home');
  if (!home.component) throw new Error('The follow-up fixture requires the Home screen route');
  const menu = { ...home, component: lazy(async () => ({ default: Probe })) };
  const [address] = addresses(menu);
  const reached = new Set<string>();
  await mount(menu, address!, { answered: reached });
  expect(() => assertUnreachable(reached, [followUp.id])).not.toThrow();
  cleanup();
  const replies = await mount(menu, address!, { endpointOutcomes: new Map([[leading.id, 'forbidden']]), answered: reached });
  expect(replies.has(followUp.id)).toBe(true);
  expect(() => assertUnreachable(reached, [followUp.id])).toThrow('Declared unreachable endpoints returned a response');
});

it('denies a follow-up first requested after a refusal in the control mount’s query generation', async () => {
  const first = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'home.notices')!.spec;
  const followUp = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'logExplorer.investigations')!.spec;
  function Probe() {
    const initial = useMenuQuery(first, { targetScopeId: null });
    const next = useMenuQuery(followUp, { page: 0, pageSize: 5 }, { enabled: initial.response?.outcome === 'forbidden' });
    const { revision } = usePlatform();
    return <output aria-label="Read generation">{[revision, initial.response?.outcome, next.response?.outcome].join('|')}</output>;
  }
  const home = registry.menuById('home');
  if (!home.component) throw new Error('The follow-up fixture requires the Home screen route');
  const menu = { ...home, component: lazy(async () => ({ default: Probe })) };
  const [address] = addresses(menu);
  const control = await mount(menu, address!);
  expect(control.has(followUp.id)).toBe(false);
  const controlGeneration = screen.getByLabelText('Read generation').textContent!.split('|')[0];
  cleanup();
  const forced = await mount(menu, address!, {
    endpointOutcomes: new Map(Array.from(endpointIds, id => [id, 'forbidden'] as const)),
  });
  expect(forced.get(followUp.id)).toEqual(new Set(['forbidden']));
  expect(screen.getByLabelText('Read generation')).toHaveTextContent(`${controlGeneration}|forbidden|forbidden`);
});

it('opens a declared read panel through a named tab without a Dockview tab ID', async () => {
  const hwTime = registry.menuById('hw-time');
  if (!hwTime.component) throw new Error('The tab fixture requires the HW Time screen route');
  const endpoint = 'hwTime.tableRows';
  let exposePanelBody = true;
  function Probe() {
    const [selected, select] = useState(false);
    return <>
      <button type="button" role="tab" aria-selected={selected} onClick={() => select(true)}><span data-dock-tab="table">원본 표</span></button>
      {selected && exposePanelBody && <div data-dock-panel="table" data-dock-visible="true">Read panel body</div>}
    </>;
  }
  const menu = { ...hwTime, component: lazy(async () => ({ default: Probe })) };
  const [address] = addresses(menu);
  await mount(menu, address!);
  const readPanel = hiddenReadPanel(menu, endpoint);
  expect(readPanel?.id).toBe('table');

  cleanup();
  await mount(menu, address!, { readPanel });
  expect(screen.getByRole('tab', { name: '원본 표' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('Read panel body')).toBeVisible();

  cleanup();
  exposePanelBody = false;
  await expect(mount(menu, address!, { readPanel })).rejects.toThrow('selected tab did not expose [data-dock-panel="table"]');
});

it.each([
  { label: 'neither a body nor a tab exists', tabPresent: false, reason: 'no matching tab' },
  { label: 'its selected tab leaves the body hidden', tabPresent: true, reason: 'selected tab did not expose [data-dock-panel="table"]' },
])('rejects a pinned read panel when $label', async ({ tabPresent, reason }) => {
  const hwTime = registry.menuById('hw-time');
  if (!hwTime.component) throw new Error('The pinned read panel fixture requires the HW Time screen route');
  function Probe() {
    const [selected, select] = useState(false);
    if (!tabPresent) return <p>Initial screen</p>;
    return <>
      <button type="button" role="tab" aria-selected={selected} onClick={() => select(true)}><span data-dock-tab="table">원본 표</span></button>
      <div data-dock-panel="table" data-dock-visible="false">Read panel body</div>
    </>;
  }
  const menu = { ...hwTime, component: lazy(async () => ({ default: Probe })) };
  const address = addresses(menu).find(({ search }) => search.get('pins') === 'table')!;
  const url = `${pathFor(menu, address.params)}?${address.search}`;
  const readPanel = tabPresent ? menu.panels?.find(({ id }) => id === 'table') : undefined;
  await expect(mount(menu, address, { readPanel })).rejects.toThrow(`hw-time / table (원본 표) at ${url}: ${reason}`);
  if (tabPresent) expect(screen.getByRole('tab', { name: '원본 표' })).toHaveAttribute('aria-selected', 'true');
});

// Per menu, not per file: HW Time opens a hidden dock tab for each read (7 s locally); CI runs this file about 7× slower.
it.each(menus)('$id makes outcomes visible for its reachable reads', { timeout: 120_000 }, async menu => {
  surveyedMenus.add(menu.id);
  const tested = new Set<string>();
  const followUps = new Map<string, { address: Address; overrides: Overrides }>();
  let combined: { address: Address; control: ScreenState; readCount: number } | undefined;
  for (const address of addresses(menu)) {
    const baseline = await mount(menu, address, { answered });
    const control = screenState();
    const registered = [...baseline.keys()].filter(endpoint => endpointIds.has(endpoint));
    const targets = registered.filter(endpoint => !tested.has(endpoint))
      .map(endpoint => ({ endpoint, readPanel: hiddenReadPanel(menu, endpoint) }));
    cleanup();
    // An all-read refusal can replace the workspace, so compare it against an unpinned address.
    if (!address.search.has('pins') && registered.length > (combined?.readCount ?? 0)) {
      combined = { address, control, readCount: registered.length };
    }
    const panelControls = new Map<string, ScreenState>();
    for (const { endpoint, readPanel } of targets) {
      if (scopeTargetingReads.some(({ spec }) => spec.id === endpoint)) {
        expect.soft(baseline.get(endpoint), `${menu.id} / ${endpoint} should have a populated Scope control`).toEqual(new Set(['ok']));
      }
      if (readPanel && !panelControls.has(readPanel.id)) {
        panelControls.set(readPanel.id, await panelControl(address, readPanel));
      }
      await exerciseEndpoint(endpoint, address, readPanel ? panelControls.get(readPanel.id)! : control, undefined, readPanel);
    }
  }
  // One menu-wide attempt at the unpinned address that reached the most reads. A denied parent can prevent dependent requests.
  if (combined) {
    const result = await exercise(menu, combined.address, combined.control, [...tested], 'forbidden', 'menu');
    if (result) expect.soft(result.unexpected, `${menu.id} / ${[...tested].join(', ')} / forbidden (menu)`).toEqual([]);
    observeForced(combined.address, result);
  }
  // New replies can extend this map during iteration. Each registration is scheduled once per screen.
  for (const [endpoint, { address, overrides }] of followUps) {
    if (tested.has(endpoint)) continue;
    const setup = new Map(overrides);
    setup.delete(endpoint);
    const baseline = await mount(menu, address, { endpointOutcomes: setup, answered });
    const control = screenState();
    const readPanel = hiddenReadPanel(menu, endpoint);
    cleanup();
    expect.soft(baseline.has(endpoint), `${menu.id} / ${endpoint} should answer with its discovery setup`).toBe(true);
    // The dependent control can itself reveal reads when the original target override is lifted.
    observeForced(address, { replies: baseline, overrides: setup });
    const visibleControl = readPanel ? await panelControl(address, readPanel, setup) : control;
    await exerciseEndpoint(endpoint, address, visibleControl, setup, readPanel);
  }

  function observeForced(address: Address, result: { replies: ReadonlyMap<string, ReadonlySet<string>>; overrides: Overrides } | undefined) {
    if (!result) return;
    for (const id of result.replies.keys()) {
      if (endpointIds.has(id) && !tested.has(id) && !followUps.has(id)) followUps.set(id, { address, overrides: result.overrides });
    }
  }

  async function panelControl(address: Address, readPanel: ReadPanel, endpointOutcomes?: Overrides) {
    await mount(menu, address, { endpointOutcomes, readPanel, answered });
    const control = screenState();
    cleanup();
    return control;
  }

  async function exerciseEndpoint(endpoint: string, address: Address, control: ScreenState, setup?: Overrides, readPanel?: ReadPanel) {
    if (tested.has(endpoint)) return;
    tested.add(endpoint);
    const { attempts, sameNotice } = await exerciseOutcomes(menu, address, control, endpoint, setup, readPanel);
    for (const result of attempts) observeForced(address, result);
    const unexpected = sameNotice.filter(failure => {
      const key = failureKey(failure);
      if (!knownFailureKeys.has(key)) return true;
      observedKnownFailures.add(key);
      return false;
    });
    expect.soft(unexpected.map(failureLabel), 'Same visible text across forced outcomes').toEqual([]);
    covered.add(endpoint);
  }
});

it('renders the HW Time mock PM fixture’s unjudgeable marker in the source table row', async () => {
  // The SDK table virtualizes its rows. JSDOM gives every element a zero-sized layout by default.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'row' ? 32 : 420;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(960);
  const menu = registry.menuById('hw-time');
  const pin = addresses(menu).find(({ search }) => search.get('pins') === 'table' && !search.has('drillModule'));
  expect(pin).toBeDefined();
  const replies = await mount(menu, pin!);
  await waitFor(() => {
    expect([...(replies.get('hwTime.tableRows') ?? [])]).toContain('ok');
    // Dockview keeps its mounted panel overlay hidden without browser layout.
    const row = screen.getAllByRole('row', { hidden: true }).find(candidate => within(candidate).queryByText(equipmentId) !== null);
    expect(row).toBeDefined();
    expect(within(row!).getByText('Recipe 미구분 — 판정 불가', { exact: true })).toBeInTheDocument();
  });
});

afterAll(() => {
  console.info(`Endpoint outcome coverage: ${covered.size}/${endpointIds.size} registered endpoints × ${outcomes.length} outcomes`);
  console.info(`Covered: ${[...covered].sort().join(', ')}`);
  const uncovered = [...endpointIds].filter(id => !covered.has(id)).sort();
  console.info(`Uncovered: ${uncovered.join(', ')}`);
  console.info(`Outcome attempts: ${JSON.stringify(exercised)}`);
  for (const denial of deniedMenus) console.info(`Menu-wide denial: ${JSON.stringify(denial)}`);
  for (const finding of findings) console.info(`Outcome finding: ${JSON.stringify(finding)}`);
  const ranFullSurvey = surveyedMenus.size === menus.length;
  if (ranFullSurvey) {
    expect(covered.size).toBeGreaterThanOrEqual(MIN_COVERED_ENDPOINTS);
    const declared = unreachableEndpointGroups.flatMap(({ reason, ids }) => {
      expect(reason.trim(), `Unreachable endpoints need a reason: ${ids.join(', ')}`).not.toBe('');
      return [...ids];
    });
    for (const { reason, ids } of unreachableEndpointGroups) console.info(`Declared unreachable: ${ids.join(', ')} — ${reason}`);
    assertUnreachable(answered, declared);
    expect(uncovered, 'Each uncovered registration needs a declared reason; remove declarations for covered or deleted endpoints').toEqual(declared.sort());
  }
  const staleFailures = knownFailures
    .filter(failure => (ranFullSurvey || surveyedMenus.has(failure[0])) && !observedKnownFailures.has(failureKey(failure)))
    .map(failure => `${failureLabel(failure)}: no matching failure observed`);
  expect(staleFailures, staleFailures.join('\n')).toEqual([]);
});
