import { gzipSync } from 'node:zlib';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { lazy, Suspense, useEffect, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { LoadingBlock, StateMessage } from '@ap/components';
import { I18nProvider, pathFor, PlatformProvider, useMenuAction, useMenuQuery, usePlatform } from '@ap/kernel';
import { Callout } from '@ap/ui';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { MOCK_ACTIONS, MOCK_ENDPOINTS, MOCK_WRITE_SAMPLES } from '../../dev/mock-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { knownFailures } from './endpoint-outcomes.known-failures';
import { cutoffFailureKey, isApprovedFailureKey } from './endpoint-outcomes.release-cutoff';
import {
  addresses, assertUnreachable, endpointIds, exercise, exerciseOutcomes, failureKey, failureLabel, findings, hiddenReadPanel, knownFailureKeys,
  mount, outcomes, retryErrors, screenState, SEPARATE_SURVEY_FAMILIES, surveyMenus, type Outcome,
} from './test-support';

// The first assembled survey covered 95 endpoints; HW Time's 10 are judged in its own file.
surveyMenus({
  takes: family => !SEPARATE_SURVEY_FAMILIES.includes(family),
  minCovered: 85,
  interactiveAddresses: (menu, base) => {
    if (menu.id !== 'mcc' || !base[0]) return [];
    // The selection path needs the Timeline engine. A canvas context lets it run the keyboard path in jsdom.
    vi.stubGlobal('ImageData', class { data = new Uint8ClampedArray(); });
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => new Proxy({}, {
      get: (_, key) => key === 'measureText' ? (text: string) => ({ width: text.length * 6 }) :
        key === 'getImageData' ? () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) : () => {},
    }) as never);
    const search = new URLSearchParams(base[0].search);
    search.set('from', '2026-09-25T09:00:00');
    search.set('to', '2026-09-25T09:30:00');
    return [{
      ...base[0],
      search,
      setup: async () => {
        const timeline = document.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"][tabindex="0"]');
        if (!timeline) throw new Error('The comparison survey requires the Motion timeline plot');
        act(() => timeline.focus());
        fireEvent.keyDown(timeline, { key: 'Home', code: 'Home' });
        fireEvent.keyDown(timeline, { key: 'Enter', code: 'Enter' });
        await userEvent.click(screen.getByRole('button', { name: '패널 추가' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'wafer / Lot 비교' }));
      },
    }];
  },
});

it('keeps known failures within the v0.62.0 cutoff without duplicate rows', () => {
  expect(knownFailures).toHaveLength(knownFailureKeys.size);
  expect(knownFailures).toHaveLength(new Set(knownFailures.map(cutoffFailureKey)).size);
  const added = knownFailures.filter(failure => !isApprovedFailureKey(cutoffFailureKey(failure)));
  expect(added.map(failureLabel), 'New known failures cannot be added').toEqual([]);
});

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

it('refreshes the mounted Round workspace and entry preview after deleting the archive', async () => {
  const previousRole = getRole();
  setRole('admin');
  try {
    const roundOpen = MOCK_WRITE_SAMPLES.find(samples => samples['logLifecycle.roundOpen'])!['logLifecycle.roundOpen']!;
    const { projectId } = roundOpen();
    const adapter = createMockAdapter({
      endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, registry, permissions: registry.permissions, latency: 0,
    });
    const upload = await adapter.uploadFile!({
      file: new Blob([new Uint8Array(gzipSync('received row\n'))]),
      name: 'received.gz', profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
    });
    expect(upload.outcome).toBe('ok');
    const attachmentId = upload.data!.id;
    const opened = await adapter.menuAction({
      action: 'logLifecycle.roundOpen', input: { projectId, logUploads: { attachmentIds: [attachmentId] } },
      context: {}, idempotencyKey: crypto.randomUUID(),
    });
    expect(opened.outcome).toBe('ok');
    const { roundId } = opened.data as { roundId: string };
    const spec = (name: string) => MOCK_ENDPOINTS.find(({ spec }) => spec.id === `logLifecycle.${name}`)!.spec;
    const workspace = spec('roundWorkspace');
    const preview = spec('roundLogEntryPreview');
    const remove = MOCK_ACTIONS.find(({ spec }) => spec.id === 'logLifecycle.roundLogFileDelete')!.spec;
    const params = { roundId, fileRef: `${attachmentId}#received.gz`, line: 1, limit: 1 };

    function Consumer() {
      const work = useMenuQuery(workspace, { projectId }).response?.data;
      const entry = useMenuQuery(preview, params).response;
      const action = useMenuAction(remove);
      return <>
        <div>{JSON.stringify(work?.rounds[0].roundLogFiles.rows[0].deleted)}</div>
        <div>{entry?.data?.rows[0].cells[0] ?? entry?.message}</div>
        <button type="button" onClick={() => void action.run({ attachmentId, reason: 'Duplicate archive' })}>Delete archive</button>
      </>;
    }

    render(<I18nProvider><PlatformProvider registry={registry} equipmentAxes={EQUIPMENT_AXES} adapter={adapter}><Consumer /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('false')).toBeVisible();
    expect(await screen.findByText('received row')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Delete archive' }));
    await waitFor(() => {
      expect(screen.getByText('true')).toBeVisible();
      expect(screen.getByText('preview.not_found')).toBeVisible();
      expect(screen.queryByText('received row')).toBeNull();
    });
  } finally {
    cleanup();
    setRole(previousRole);
  }
});

it.each(['roundOpen', 'projectMaterialAttach', 'projectMaterialDelete'])('invalidates the Round workspace on %s', action => {
  const declaration = MOCK_ACTIONS.find(({ spec }) => spec.id === `logLifecycle.${action}`);
  expect(declaration?.spec.invalidates.map(endpoint => endpoint.id)).toContain('logLifecycle.roundWorkspace');
});
