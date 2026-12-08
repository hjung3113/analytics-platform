import { createHash } from 'node:crypto';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, pathFor, PlatformProvider, routeParamNames, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries } from '@ap/kernel/testing';
import { createMockAdapter, EQUIPMENT, getRole, jobsForEquipmentDay, setEndpointOutcome, setRole } from '@ap/mock-server';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { MOCK_AUDIT_EVENTS, MOCK_DIRECTORY, MOCK_ENDPOINTS } from '../../dev/mock-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { knownFailures, type KnownFailure } from './endpoint-outcomes.known-failures';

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
const genericError = /^(?:데이터를 불러오지 못했습니다|불러오지 못했습니다|불러오지 못함(?:\(.+\))?)[.!]?$/;
const outcomes = ['empty', 'too_large', 'forbidden'] as const;
type Outcome = typeof outcomes[number];
type Address = ReturnType<typeof addresses>[number];
type ScreenState = ReturnType<typeof screenState>;
const findings: { screen: string; address: string; endpoints: readonly string[]; outcome: Outcome;
  mode: 'endpoint' | 'menu'; result: 'hard failure' | 'text only'; detail: string }[] = [];
const exercised = { endpoint: 0, menu: 0 };
const deniedMenus: { screen: string; address: string; overridden: string[]; answered: string[] }[] = [];

const endpointIds = new Set(MOCK_ENDPOINTS.map(({ spec }) => spec.id));
const menuIds = new Set(MOCK_ENDPOINTS.map(({ spec }) => spec.menuId));
const menus = registry.menus.filter(menu => menuIds.has(menu.id) || (menu.parent && menuIds.has(menu.parent)));
const covered = new Set<string>();
const surveyedMenus = new Set<string>();
// Keep the first assembled survey's reach as a floor. New endpoints can increase coverage.
const MIN_COVERED_ENDPOINTS = 95;
const originalRole = getRole();
const knownFailureKeys = new Set(knownFailures.map(failureKey));
const observedKnownFailures = new Set<string>();

function failureKey(failure: KnownFailure) {
  return JSON.stringify(failure);
}

function failureLabel(failure: KnownFailure) {
  return failure.join(' / ');
}

// The v0.62.0 cutoff fingerprints the original tuples, so deleting a row never frees
// a slot for a new exception. Keep this cutoff fixed while removing knownFailures rows.
const FINGERPRINT_HEX_LENGTH = 16;
const releaseFailureFingerprints = new Set(`
00d7e844e6429c1a 012cc9c2c5f2dba1 01bec11d78fb6337 06467ce856d9d273 0723523e172b5e22
09f86d368030df56 0a55c67a80c04de4 0edaba575ab53823 0f859d880d78c5d0 10b050d32a9ac7b2
11131a51478928b3 115a884477056b54 16fe032f102490a9 1ace23109f379af4 1d219e020a7690ca
1edfdecc73b27b3e 20b990e37bd66781 23578a0cd671f868 32f3feacd9e620f7 35fdf95a2c1f7ed4
3767537f6e59419a 3d19112de077bd9c 3d4c04e20bed4b62 42f85bac3f86d485 47fc6818267d24e6
49d23f711c0de1dd 4e94459633a47c36 56dc6dda68a565ac 5a83f16ed4ad331b 5b547908e93cf4b3
5d349c150da6f889 64d01505e51390a1 698e826549599dc4 6b6dc593665be02e 6c3a10c74343908a
6dd0b1532efaac79 6e3c10309ec4d051 6e48896675f8d53f 715723d4a6e0cb86 71872012e6b9b2da
7572a1a440c2d389 77f2117f1b4dcf4d 7907bfb52231d066 7ed6b0b67ed5fbad 8246925627385594
827e98c087481a96 85ab6b54eac75b2b 882d924136ab56b3 8964620db6c09ad7 8f7d69f1065478bc
918a67e146d2ef7e 92724c25ffe8b2e4 9a348053ac97f0fd 9ab6b6d4edc3df70 9dd6f112c03152f7
9e63cf42a0587fc0 9e9f207159607fb9 a1a82e25209a8820 a48f064d0cfd0c4d a63655158c170f8d
a71e82b59b7a72d6 ae426bb99b42a758 af91bd1b907a85eb b1ec250bb8c3d736 b4035c29f0db8288
b557b1bf992ad1d9 b5d87fa351ba6216 b9dd7d839901cbd5 b9dfc220904bc875 bbda9b298cf5dd28
c09093d977fd833f c13510f642b12383 c27f3645211ec5e5 c2950be22ac82766 c843e1ac674c93e8
cbe2e0b2f73dd25a cdd21ab0d03857d6 d0c157443aae9487 d23638fa13cc3368 d26c438317dceb03
d32a5fcced32b763 d50d84d70111bddb d59030587cbe18c7 dc0f5c39495aef73 dce1e8c9a56c30c6
dcefe2b5eccaec2e dddad44991883045 e413a143bc308f26 e647e456932f4a27 e680cb187758d4e7
e947dd45a1a79034 ea2affc198651e73 ed91f66f1349a6e2 ee79848c89319dbd f62d5a09b3601da2
f7d2386b33e8578e f91e277c315f2e45 fea40dafcf9bac48 fef12043dc23c5c9
`.trim().split(/\s+/));

it('keeps known failures within the v0.62.0 cutoff without duplicate rows', () => {
  expect(knownFailures).toHaveLength(knownFailureKeys.size);
  const added = knownFailures.filter(failure => {
    const fingerprint = createHash('sha256').update(failureKey(failure)).digest('hex').slice(0, FINGERPRINT_HEX_LENGTH);
    return !releaseFailureFingerprints.has(fingerprint);
  });
  expect(added.map(failureLabel), 'New known failures cannot be added').toEqual([]);
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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
  if (menu.requiresScope) base.set('scopeId', 'MEM');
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
      if (panel.endpoints.length) searches.push(new URLSearchParams([...deepest, ['pins', panel.id]]));
    }
  }
  return searches.map(search => ({ params, search }));
}

function DetailHost() {
  const { ref } = useDetailPanelSlotHost();
  return <aside ref={ref} aria-label="상세 패널" />;
}

async function mount(menu: MenuEntry, { search, params }: Address, {
  crashes, denyReads,
}: { crashes?: string[]; denyReads?: Set<string> } = {}) {
  const Page = menu.component;
  if (!Page) throw new Error(`No platform screen for ${menu.id}`);
  const adapter = createMockAdapter({
    endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, equipmentAxes: EQUIPMENT_AXES,
    auditEvents: MOCK_AUDIT_EVENTS, people: MOCK_DIRECTORY, latency: 0,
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
  window.history.replaceState(null, '', `${pathFor(menu, params)}?${search}`);
  render(<I18nProvider>
    <PlatformProvider registry={registry} equipmentAxes={EQUIPMENT_AXES} adapter={{
      ...adapter,
      validateScope: (...args) => track(adapter.validateScope(...args)),
      menuQuery: (request, signal) => {
        if (denyReads && endpointIds.has(request.endpoint) && !denyReads.has(request.endpoint)) {
          denyReads.add(request.endpoint);
          setEndpointOutcome(request.endpoint, 'forbidden');
        }
        return track(adapter.menuQuery(request, signal).then(reply => {
          const replies = received.get(request.endpoint) ?? new Set<string>();
          replies.add(reply.outcome);
          received.set(request.endpoint, replies);
          return reply;
        }));
      },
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
  let flushedThrough: number;
  do {
    flushedThrough = requestsStarted;
    await act(async () => {
      await Promise.allSettled(pending);
      await vi.dynamicImportSettled();
    });
    await settleQueries();
    // Dockview positions open overlay content on the next animation frame.
    if (document.querySelector('.dv-render-overlay[style*="visibility: hidden"] [data-dock-visible="true"]')) {
      await act(async () => { await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); }); });
    }
  } while (pending.size > 0 || flushedThrough !== requestsStarted);
  return received;
}

const screenRegions = '#platform-main, aside[aria-label="상세 패널"], [data-dock-visible="true"], [role="dialog"]:not([data-state="closed"]), dialog[open]';
const hiddenText = '[hidden], [data-dock-visible="false"], .hidden, .invisible, .sr-only, script, style, svg, template';
const EXCERPT_LENGTH = 340;
const EXCERPT_CONTEXT = 85;

function hidesText(element: Element) {
  if (element.matches(hiddenText)) return true;
  if (element instanceof HTMLOptionElement && !element.selected) return true;
  if (!(element instanceof HTMLElement)) return false;
  return element.style.display === 'none' || element.style.visibility === 'hidden' || element.style.visibility === 'collapse';
}

function screenState() {
  const text: string[] = [];
  const counts = outcomes.map(() => 0);
  const errors: string[] = [];
  function visit(element: Element) {
    if (hidesText(element)) return;
    if (element instanceof HTMLDetailsElement && !element.open) {
      const summary = element.querySelector(':scope > summary');
      if (summary) visit(summary);
      return;
    }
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
      if (genericError.test(label)) errors.push(label);
    }
  }
  for (const region of document.querySelectorAll(screenRegions)) {
    if (region.parentElement?.closest(screenRegions)) continue;
    let ancestor = region.parentElement;
    while (ancestor && !hidesText(ancestor)) ancestor = ancestor.parentElement;
    if (!ancestor) visit(region);
  }
  // Trace tokens change on each mock response; their presence and surrounding copy still count as visible text.
  const visibleText = text.join(' ').replace(/\s+/g, ' ').trim()
    .replace(/(추적 번호\s*:\s*)(?:corr-[\da-f]+-[\da-f]+|client-[\da-f-]+)/g, '$1[trace]');
  return {
    text: visibleText,
    notices: counts,
    errors,
  };
}

function textChange(before: string, after: string) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  // Include enough common text to identify the row or control whose value changed.
  const context = Math.max(0, start - EXCERPT_CONTEXT);
  return `${JSON.stringify(before.slice(context, context + EXCERPT_LENGTH))} → ${JSON.stringify(after.slice(context, context + EXCERPT_LENGTH))}`;
}

async function exercise(menu: MenuEntry, address: Address, control: ScreenState, endpoints: readonly string[], outcome: Outcome, mode: 'endpoint' | 'menu') {
  exercised[mode]++;
  const overrides = new Set(endpoints);
  const crashes: string[] = [];
  const onError = (event: ErrorEvent) => { crashes.push(`Uncaught error: ${event.message}`); };
  window.addEventListener('error', onError);
  try {
    for (const endpoint of overrides) setEndpointOutcome(endpoint, outcome);
    const replies = await mount(menu, address, { crashes, ...(mode === 'menu' && { denyReads: overrides }) });
    const observed = mode === 'menu' ? [...replies.keys()].filter(endpoint => overrides.has(endpoint)) : endpoints;
    const screenAddress = `${pathFor(menu, address.params)}?${address.search}`;
    if (mode === 'menu') deniedMenus.push({ screen: menu.id, address: screenAddress, overridden: [...overrides], answered: [...observed] });
    const failures = [...crashes];
    if (observed.length === 0) failures.push('No registered read returned a response');
    for (const endpoint of observed) {
      const received = replies.get(endpoint);
      if (!received?.has(outcome) || received.size !== 1) {
        failures.push(`${endpoint} response: ${[...(received ?? [])].join(', ') || 'none'}, expected ${outcome}`);
      }
    }
    const state = screenState();
    const presentationFailures: { detail: string; known: boolean }[] = [];
    const remainingErrors = [...control.errors];
    for (const error of state.errors) {
      const prior = remainingErrors.indexOf(error);
      if (prior === -1) recordPresentationFailure('generic-error', `New generic error: ${error}`);
      else remainingErrors.splice(prior, 1);
    }
    const index = outcomes.indexOf(outcome);
    const hasNotice = state.notices[index]! > control.notices[index]!;
    if (!hasNotice && state.text === control.text) {
      recordPresentationFailure('unchanged', `Visible text unchanged: ${JSON.stringify(state.text.slice(0, EXCERPT_LENGTH))}`);
    }
    const allFailures = [...failures, ...presentationFailures.map(({ detail }) => detail)];
    if (allFailures.length > 0) {
      record('hard failure', allFailures.join(' | '), mode === 'menu' && observed.length ? observed : endpoints);
    } else if (!hasNotice) {
      record('text only', textChange(control.text, state.text), observed);
    }
    const unexpected = [...failures, ...presentationFailures.filter(({ known }) => !known).map(({ detail }) => detail)];
    expect.soft(unexpected, `${menu.id} / ${endpoints.join(', ')} / ${outcome} (${mode})`).toEqual([]);

    function recordPresentationFailure(kind: KnownFailure[4], detail: string) {
      // Only a single answered read identifies the endpoint for a presentation failure.
      const [endpoint] = observed;
      let known = false;
      if (observed.length === 1 && endpoint !== undefined) {
        const key = failureKey([menu.id, endpoint, outcome, mode === 'menu' ? 'menu-forbidden' : mode, kind]);
        known = knownFailureKeys.has(key);
        if (known) observedKnownFailures.add(key);
      }
      presentationFailures.push({ detail, known });
    }
  } catch (error) {
    record('hard failure', `Mount or observation threw: ${String(error)}`, endpoints);
    expect.soft(error, `${menu.id} / ${endpoints.join(', ')} / ${outcome} (${mode})`).toBeUndefined();
  } finally {
    window.removeEventListener('error', onError);
    for (const endpoint of overrides) setEndpointOutcome(endpoint, null);
    cleanup();
  }

  function record(result: typeof findings[number]['result'], detail: string, observed: readonly string[]) {
    findings.push({ screen: menu.id, address: `${pathFor(menu, address.params)}?${address.search}`, endpoints: observed, outcome, mode, result, detail });
  }
}

it.each(menus)('$id makes outcomes visible for its reachable reads', { timeout: 45_000 }, async menu => {
  surveyedMenus.add(menu.id);
  const tested = new Set<string>();
  let combined: { address: Address; control: ScreenState; readCount: number } | undefined;
  for (const address of addresses(menu)) {
    const baseline = await mount(menu, address);
    const control = screenState();
    cleanup();
    const registered = [...baseline.keys()].filter(endpoint => endpointIds.has(endpoint));
    if (registered.length > (combined?.readCount ?? 0)) combined = { address, control, readCount: registered.length };
    for (const endpoint of registered) {
      if (tested.has(endpoint)) continue;
      tested.add(endpoint);
      for (const outcome of outcomes) await exercise(menu, address, control, [endpoint], outcome, 'endpoint');
      covered.add(endpoint);
    }
  }
  // One menu-wide attempt at the address that reached the most reads. A denied parent can prevent dependent requests.
  if (combined) await exercise(menu, combined.address, combined.control, [...tested], 'forbidden', 'menu');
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
  console.info(`Uncovered: ${[...endpointIds].filter(id => !covered.has(id)).sort().join(', ')}`);
  console.info(`Outcome attempts: ${JSON.stringify(exercised)}`);
  for (const denial of deniedMenus) console.info(`Menu-wide denial: ${JSON.stringify(denial)}`);
  for (const finding of findings) console.info(`Outcome finding: ${JSON.stringify(finding)}`);
  const ranFullSurvey = surveyedMenus.size === menus.length;
  if (ranFullSurvey) expect(covered.size).toBeGreaterThanOrEqual(MIN_COVERED_ENDPOINTS);
  const staleFailures = knownFailures
    .filter(failure => (ranFullSurvey || surveyedMenus.has(failure[0])) && !observedKnownFailures.has(failureKey(failure)))
    .map(failure => `${failureLabel(failure)}: fixed — delete this line`);
  expect(staleFailures, staleFailures.join('\n')).toEqual([]);
});
