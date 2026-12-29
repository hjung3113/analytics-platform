// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu, Inbox } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { contextCapabilities, defineAction, defineEndpoint, groupId, NO_FEATURES, spaceId, type ApiResponse, type MenuQuery, type Permission, type PlatformAdapter } from '@ap/contracts';
import type { VfMyQueueResponse, VfMyQueueRow } from '../../endpoints';
import { manifests } from '../../index';
import { setVfItemView, type VfItemSelection, type VfItemViewProps } from '../../vf-item-slot';
import MyQueuePage from '../MyQueuePage';

vi.setConfig({ testTimeout: 30_000 });

const PROJECT_1 = '14470000-0000-4000-8000-000000000101';
const ROUND_1 = '14470000-0000-4000-8000-000000000201';
const REQUEST_1 = '14470000-0000-4000-8000-000000000301';
const ATTEMPT_1 = '14470000-0000-4000-8000-000000000401';
const ACTOR_1 = '14470000-0000-4000-8000-000000342641';

const ok = (data: VfMyQueueResponse): ApiResponse<never> => ({
  outcome: 'ok', data: data as unknown, assessments: [], trust: null, correlationId: 'fixture',
}) as ApiResponse<never>;

function makeRow(itemId: string): VfMyQueueRow {
  return {
    requestId: REQUEST_1, projectId: PROJECT_1, roundId: ROUND_1, attemptId: ATTEMPT_1,
    modelId: '14470000-0000-4000-8000-000000000001', modelCode: 'ETCH-300',
    softwareId: '14470000-0000-4000-8000-000000000031', softwareLabel: '3.2.1', roundSeq: 3,
    itemId, itemKind: 'single', checkIds: ['sample-check'], reviewKind: 'defect_candidate', reviewState: 'decidable',
    waitingSince: '2026-12-01T00:05:00Z', waitingReason: 'undecided', roundPendingCount: 3,
    validationIssueId: null, issueLink: 'none',
  };
}
const forbidden = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' } as unknown as ApiResponse<never>;
const page = (itemIds: readonly string[]) => ok({ rows: itemIds.map(makeRow), total: itemIds.length, nextCursor: null });

const modelsMenu: MenuEntry = {
  id: 'log-models', primary: true, group: groupId('logModels'), label: { ko: '모델 목록', en: 'Models' },
  description: { ko: '모델 목록', en: 'Models' }, path: '/log/models', icon: Cpu, permission: 'platform:view',
  requiresScope: false, pageType: 'management', context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
};
const roundMenu = (permission: Permission): MenuEntry => ({
  id: 'log-model-project', parent: 'log-models', navHidden: true, group: groupId('logModels'),
  label: { ko: 'Round 상세', en: 'Round detail' }, description: { ko: 'Round 상세', en: 'Round detail' },
  path: '/log/models/:projectId', icon: Cpu, permission, requiresScope: false, pageType: 'management',
  context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['round', 'stage', 'view', 'request', 'attempt', 'vfItem', 'issue', 'returnTo'],
});

/** The injected view stand-in: counts its mounts and exposes the props it was last given. */
const stub = { mounts: 0, props: null as VfItemViewProps | null };
function StubView(props: VfItemViewProps & { children?: React.ReactNode }) {
  useLayoutEffect(() => { stub.mounts++; }, []);
  useLayoutEffect(() => { stub.props = props; });
  if (!props.selection) return null;
  return (
    <div role="dialog" aria-label="stub drawer">
      <span data-testid="stub-selection">{props.selection.itemId}</span>
      <button type="button" onClick={props.onDecided}>stub decided</button>
      <button type="button" onClick={props.onClose}>stub close</button>
      {props.children}
    </div>
  );
}

const reviewRead = defineEndpoint<Record<string, never>, unknown>({
  id: 'logLifecycle.vfReviewItems', menuId: 'log-model-round', permission: 'platform:view',
  paramKeys: {}, requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
});
const decide = defineAction<Record<string, never>, unknown>({
  id: 'fixture.decide', menuId: 'log-model-round', permission: 'platform:view',
  inputKeys: {}, requiresScope: false, concurrency: 'none', invalidates: [reviewRead],
  invalidatesOnRefusal: { outcomes: ['forbidden'] },
});
function FixtureWriter(props: VfItemViewProps) {
  const action = useMenuAction(decide);
  return <StubView {...props}><button type="button" onClick={() => { void action.run({}); }}>fixture decide</button></StubView>;
}
const refusal: PlatformAdapter['menuAction'] = async () => ({
  outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'fixture',
});

let restoreGeometry: () => void;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  restoreGeometry = stubCompactTableGeometry(1200);
  Element.prototype.scrollIntoView = vi.fn();
  stub.mounts = 0;
  stub.props = null;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restoreGeometry();
  setVfItemView(null);
  vi.restoreAllMocks();
});

function mount(
  handler: (q: MenuQuery<Record<string, unknown>>) => Promise<ApiResponse<never>> | ApiResponse<never>,
  options: { includeRoundMenu?: boolean; menuAction?: PlatformAdapter['menuAction']; roundPermission?: Permission; url?: string } = {},
) {
  const { includeRoundMenu = true, roundPermission = 'platform:view', url = '/log/my-queue?v=1' } = options;
  const registry = createRegistry({
    permissions: [],
    spaces: [{ id: spaceId('log-dev'), label: { ko: '표준 로그 개발', en: 'Log dev' }, description: { ko: '표준 로그 개발', en: 'Log dev' }, homeMenuId: 'log-my-queue' }],
    groups: [
      { id: groupId('logMyWork'), label: { ko: '내 작업', en: 'My work' }, icon: Inbox, space: spaceId('log-dev') },
      ...(includeRoundMenu ? [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('log-dev') }] : []),
    ],
    menus: [...manifests, ...(includeRoundMenu ? [modelsMenu, roundMenu(roundPermission)] : [])],
  });
  const queries: MenuQuery<Record<string, unknown>>[] = [];
  const session = testSession(['platform:view'], { user: { id: ACTOR_1 } });
  const adapter = testAdapter({
    session: () => session,
    ...(options.menuAction ? { menuAction: options.menuAction } : {}),
    menuQuery: async q => {
      const typed = q as MenuQuery<Record<string, unknown>>;
      queries.push(typed);
      return handler(typed);
    },
  });
  window.history.replaceState(null, '', url);
  act(() => root.render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <MyQueuePage params={{}} />
      </PlatformProvider>
    </I18nProvider>,
  ));
  return { queries };
}

async function waitFor(assertion: () => void) {
  for (let i = 0; i < 60; i++) {
    await act(async () => { await settleQueries(); });
    try { assertion(); return; } catch (error) { if (i === 59) throw error; }
  }
}

const itemLink = (itemId: string) => document.querySelector<HTMLAnchorElement>(`a[aria-label="로그 검증 항목 ${itemId} 열기"]`);
function stubButton(name: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}
const click = (node: HTMLElement) => act(() => node.click());
function closeStub() {
  const close = stubButton('stub close');
  close.focus();
  click(close);
}
/** The queue's markup with React's per-mount generated ids masked, so two mounts compare equal. */
const queueHtml = () => (document.querySelector('[data-testid="vf-my-queue"]')?.innerHTML ?? '').replace(/_r_[0-9a-z]+_/g, '_r_');

describe('MyQueuePage with an injected VF item view (#3809)', () => {
  it('labels a UUID item with a short ID while the Round link keeps the full ID', async () => {
    const id = 'af038e23-68bd-4da9-b2f3-43cbe63a256c';
    mount(() => page([id]));
    await waitFor(() => expect(itemLink('af038e23…')).not.toBeNull());
    const item = itemLink('af038e23…')!;
    expect(item.textContent).toBe('af038e23…');
    expect(new URL(item.href).searchParams.get('vfItem')).toBe(id);
  });

  it('without a view, a plain click on an item link still navigates to the Round item', async () => {
    mount(() => page(['VF-002']));
    await waitFor(() => expect(itemLink('VF-002')).not.toBeNull());
    const target = new URL(itemLink('VF-002')!.href);

    click(itemLink('VF-002')!);

    expect(window.location.pathname).toBe(target.pathname);
    expect(new URL(window.location.href).searchParams.get('vfItem')).toBe('VF-002');
  });

  it('opens an allowed item link in place with the row ids and does not navigate; the Round link is unchanged', async () => {
    setVfItemView(StubView);
    const host = mount(() => page(['VF-002']));
    await waitFor(() => expect(itemLink('VF-002')).not.toBeNull());
    const before = window.location.href;
    const reads = host.queries.length;

    click(itemLink('VF-002')!);

    expect(stub.props?.selection).toEqual<VfItemSelection>({
      projectId: PROJECT_1, roundId: ROUND_1, requestId: REQUEST_1, attemptId: ATTEMPT_1, itemId: 'VF-002',
    });
    expect(document.querySelector('[data-testid="stub-selection"]')?.textContent).toBe('VF-002');
    expect(window.location.href).toBe(before);
    expect(host.queries).toHaveLength(reads);
    expect(stub.props?.returnFocusRef.current).toBe(itemLink('VF-002'));
    closeStub();

    // Only the VF item link opens in place: the Round link still navigates to the Round page.
    const roundAnchor = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].find(a => a.textContent?.includes('ETCH-300'));
    const roundPath = new URL(roundAnchor!.href).pathname;
    expect(roundPath).not.toBe(new URL(before).pathname);
    click(roundAnchor!);
    expect(stub.props?.selection).toBeNull();
    expect(window.location.pathname).toBe(roundPath);
  });

  it.each([
    ['missing (no Round menu)', { includeRoundMenu: false }],
    ['disallowed (no Round permission)', { roundPermission: 'console:access' as Permission }],
  ])('renders exactly today\'s queue when the Round link verdict is %s', async (_case, options) => {
    mount(() => page(['VF-002', 'VF-004']), options);
    await waitFor(() => expect(document.body.textContent).toContain('VF-004'));
    const today = queueHtml();
    act(() => root.unmount());
    root = createRoot(container);

    setVfItemView(StubView);
    mount(() => page(['VF-002', 'VF-004']), options);
    await waitFor(() => expect(document.body.textContent).toContain('VF-004'));

    expect(queueHtml()).toBe(today);
    expect(document.querySelectorAll('a[href]')).toHaveLength(0);
    expect(stub.props?.selection).toBeNull();
  });

  it('keeps one view instance for the page lifetime while the selection closes and reopens', async () => {
    setVfItemView(StubView);
    mount(() => page(['VF-002', 'VF-004']));
    // Mounted from the first render, before any selection and while the list still reads.
    expect(stub.mounts).toBe(1);
    expect(stub.props?.selection).toBeNull();
    await waitFor(() => expect(itemLink('VF-004')).not.toBeNull());

    click(itemLink('VF-002')!);
    expect(stub.props?.selection?.itemId).toBe('VF-002');
    closeStub();
    expect(stub.props?.selection).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    click(itemLink('VF-004')!);
    expect(stub.props?.selection?.itemId).toBe('VF-004');

    expect(stub.mounts).toBe(1);
  });

  // The focus order itself (same, next, previous row, heading) is the SDK host's (`useInPlaceDetail` tests); this pins the wiring.
  it.each<[string, string[], string, string[], string]>([
    ['the next row when the decided row left', ['VF-002', 'VF-004', 'VF-006'], 'VF-004', ['VF-002', 'VF-006'], 'VF-006'],
  ])('onDecided re-reads the list, keeps the selection, and close focuses %s', async (_case, first, decided, after, focused) => {
    setVfItemView(StubView);
    let reread = false;
    const host = mount(() => page(reread ? after : first));
    await waitFor(() => expect(itemLink(decided)).not.toBeNull());
    click(itemLink(decided)!);
    const reads = host.queries.length;

    reread = true;
    click(stubButton('stub decided'));
    await waitFor(() => expect(host.queries).toHaveLength(reads + 1));
    await waitFor(() => expect(itemLink(after[0]!)).not.toBeNull());
    expect(stub.props?.selection?.itemId).toBe(decided);
    expect(itemLink(decided) !== null).toBe(after.includes(decided));

    closeStub();

    expect(document.activeElement).toBe(itemLink(focused));
  });

  it('withdraws the queue rows and total when a refused decision triggers a denied read', async () => {
    setVfItemView(FixtureWriter);
    let refused = false;
    mount(() => refused ? forbidden : page(['VF-002', 'VF-004']), { menuAction: refusal });
    await waitFor(() => expect(itemLink('VF-002')).not.toBeNull());
    expect(container.textContent).toContain('2건 · 1페이지');
    click(itemLink('VF-002')!);

    refused = true;
    click(stubButton('fixture decide'));
    await waitFor(() => expect(container.textContent).toContain('로그 검증 항목 결정 권한이 없습니다.'));
    expect(itemLink('VF-002')).toBeNull();
    expect(itemLink('VF-004')).toBeNull();
    expect(container.textContent).not.toContain('2건 · 1페이지');
    expect(stub.props?.selection?.itemId).toBe('VF-002');
  });

  it('focuses the page heading on close when the re-read after a decision is denied (C3)', async () => {
    setVfItemView(StubView);
    let reread = false;
    const host = mount(() => (reread ? forbidden : page(['VF-002'])));
    await waitFor(() => expect(itemLink('VF-002')).not.toBeNull());
    click(itemLink('VF-002')!);
    const reads = host.queries.length;

    reread = true;
    click(stubButton('stub decided'));
    await waitFor(() => expect(host.queries).toHaveLength(reads + 1));
    await waitFor(() => expect(document.querySelector('[data-testid="vf-my-queue"]')).toBeNull());
    expect(document.body.textContent).toContain('로그 검증 항목 결정 권한이 없습니다.');
    closeStub();

    expect(document.activeElement).toBe(document.querySelector('[data-platform-page] h1'));
  });

  it('moves focus once the rows are back when the drawer closes while the re-read is still pending (P10)', async () => {
    setVfItemView(StubView);
    let release: ((answer: ApiResponse<never>) => void) | null = null;
    let reread = false;
    const host = mount(() => reread
      ? new Promise<ApiResponse<never>>(resolve => { release = resolve; })
      : page(['VF-002', 'VF-004']));
    await waitFor(() => expect(itemLink('VF-002')).not.toBeNull());
    click(itemLink('VF-002')!);
    const reads = host.queries.length;

    reread = true;
    click(stubButton('stub decided'));
    await waitFor(() => expect(host.queries).toHaveLength(reads + 1));
    closeStub();
    expect(itemLink('VF-004')).toBeNull();

    await act(async () => {
      release!(page(['VF-004']));
      await settleQueries();
    });
    await waitFor(() => expect(itemLink('VF-004')).not.toBeNull());

    expect(document.activeElement).toBe(itemLink('VF-004'));
  });

  it('renders the list normally when the page loads with expand=1 and no selection (P9)', async () => {
    setVfItemView(StubView);
    mount(() => page(['VF-002']), { url: '/log/my-queue?v=1&expand=1' });
    await waitFor(() => expect(itemLink('VF-002')).not.toBeNull());

    expect(document.querySelector('[data-testid="vf-my-queue-table"] [role="table"]')).not.toBeNull();
    expect(stub.props?.selection).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(new URL(window.location.href).searchParams.get('expand')).toBe('1');
  });
});

it('lets the view hold another row until the user discards the typed text (#4801)', async () => {
  setVfItemView(StubView);
  mount(() => page(['VF-001', 'VF-002']));
  await waitFor(() => expect(itemLink('VF-002')).not.toBeNull());
  let proceed: (() => void) | null = null;
  const held: string[] = [];
  click(itemLink('VF-001')!);
  stub.props!.leaveRef!.current = (next, go) => { held.push(next.itemId); proceed = go; };
  const before = window.location.href;

  click(itemLink('VF-002')!);
  expect(held).toEqual(['VF-002']);
  expect(stub.props?.selection?.itemId).toBe('VF-001');
  expect(window.location.href).toBe(before);

  stub.props!.leaveRef!.current = null;
  act(() => proceed!());
  expect(stub.props?.selection?.itemId).toBe('VF-002');
  expect(stub.props?.returnFocusRef.current).toBe(itemLink('VF-002'));
  expect(window.location.href).toBe(before);
});
