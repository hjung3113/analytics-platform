// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertTriangle, Cpu } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { contextCapabilities, defineAction, defineEndpoint, groupId, NO_FEATURES, spaceId, type ApiResponse, type MenuQuery, type Permission, type PlatformAdapter } from '@ap/contracts';
import type { VfDefectRow, VfDefectsResponse, VfReconfirmRow } from '../../endpoints';
import { manifests } from '../../index';
import { setVfItemView, type VfItemSelection, type VfItemViewProps } from '../../vf-item-slot';
import DefectsPage from '../DefectsPage';

vi.setConfig({ testTimeout: 30_000 });

const PROJECT_1 = '14470000-0000-4000-8000-000000000101';
const ROUND_1 = '14470000-0000-4000-8000-000000000201';
const ACTOR_1 = '14470000-0000-4000-8000-000000342641';
const ISSUE_1 = '14470000-0000-4000-8000-000000000901';
/** Each row has its own request and attempt, so a selection proves it carries that row's ids. */
const requestOf = (itemId: string) => `14470000-0000-4000-8000-0000003${itemId.replace(/\D/g, '').padStart(5, '0')}`;
const attemptOf = (itemId: string) => `14470000-0000-4000-8000-0000004${itemId.replace(/\D/g, '').padStart(5, '0')}`;

const ok = (data: VfDefectsResponse): ApiResponse<never> => ({
  outcome: 'ok', data: data as unknown, assessments: [], trust: null, correlationId: 'fixture',
}) as ApiResponse<never>;

const base = (itemId: string) => ({
  requestId: requestOf(itemId), projectId: PROJECT_1, roundId: ROUND_1, attemptId: attemptOf(itemId),
  modelId: '14470000-0000-4000-8000-000000000001', modelCode: 'ETCH-300',
  softwareId: '14470000-0000-4000-8000-000000000031', softwareLabel: '3.2.1', roundSeq: 3,
  itemId, itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable',
  reason: '두 이벤트의 순서가 명세와 다릅니다.', validationIssueId: null, issueLink: 'none',
} as const);
const decision = { decisionId: '14470000-0000-4000-8000-000000342651', choice: 'confirm', classification: 'defect', version: 1, actor: { id: ACTOR_1, displayName: '검토자 A' }, recordedAt: '2026-12-01T00:20:00Z' } as const;
const defect = (itemId: string, overrides: Partial<VfDefectRow> = {}): VfDefectRow => ({ ...base(itemId), applyState: 'applied', confirmation: decision, ...overrides });
const reconfirm = (itemId: string): VfReconfirmRow => ({ ...base(itemId), applyState: 'changed', previousDecision: decision, roundClosed: false });
function page(defects: readonly VfDefectRow[], reconfirmRows: readonly VfReconfirmRow[] = []) {
  return ok({
    rows: [...defects], total: defects.length, nextCursor: null, modelCounts: [],
    reconfirm: { rows: [...reconfirmRows], total: reconfirmRows.length, nextCursor: null, closedTotal: 0 },
  });
}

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
  handler: () => Promise<ApiResponse<never>> | ApiResponse<never>,
  options: { includeRoundMenu?: boolean; menuAction?: PlatformAdapter['menuAction']; roundPermission?: Permission } = {},
) {
  const { includeRoundMenu = true, roundPermission = 'platform:view' } = options;
  const registry = createRegistry({
    permissions: [],
    spaces: [{ id: spaceId('log-dev'), label: { ko: '표준 로그 개발', en: 'Log dev' }, description: { ko: '표준 로그 개발', en: 'Log dev' }, homeMenuId: 'log-defects' }],
    groups: [
      { id: groupId('logCross'), label: { ko: '전체 모아 보기', en: 'Across models' }, icon: AlertTriangle, space: spaceId('log-dev') },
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
      queries.push(q as MenuQuery<Record<string, unknown>>);
      return handler();
    },
  });
  window.history.replaceState(null, '', '/log/defects?v=1');
  act(() => root.render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <DefectsPage params={{}} />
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

const AREA = { defects: '[data-testid="vf-defects-table"]', reconfirm: '[data-testid="vf-defects-reconfirm"]', summary: '[role="group"]' } as const;
const itemLink = (area: keyof typeof AREA, itemId: string) =>
  document.querySelector<HTMLAnchorElement>(`${AREA[area]} a[aria-label="로그 검증 항목 ${itemId} 열기"]`);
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
const queueHtml = () => (document.querySelector('[data-testid="vf-defects-queue"]')?.innerHTML ?? '').replace(/_r_[0-9a-z]+_/g, '_r_');
const selectionOf = (itemId: string): VfItemSelection => ({
  projectId: PROJECT_1, roundId: ROUND_1, requestId: requestOf(itemId), attemptId: attemptOf(itemId), itemId,
});

describe('DefectsPage with an injected VF item view (#3809)', () => {
  it.each(['defects', 'summary', 'reconfirm'] as const)('shortens the UUID in the %s item link', async area => {
    const id = 'af038e23-68bd-4da9-b2f3-43cbe63a256c';
    mount(() => page([defect(id)], [reconfirm(id)]));
    await waitFor(() => expect(itemLink(area, 'af038e23…')).not.toBeNull());
    const item = itemLink(area, 'af038e23…')!;
    expect(item.textContent).toBe('af038e23…');
    expect(new URL(item.href).searchParams.get('vfItem')).toBe(id);
  });

  it('without a view, a plain click on an item link still navigates to the Round item', async () => {
    mount(() => page([defect('VF-001')]));
    await waitFor(() => expect(itemLink('defects', 'VF-001')).not.toBeNull());
    const target = new URL(itemLink('defects', 'VF-001')!.href);

    click(itemLink('defects', 'VF-001')!);

    expect(window.location.pathname).toBe(target.pathname);
    expect(new URL(window.location.href).searchParams.get('vfItem')).toBe('VF-001');
  });

  it.each([
    ['defect table', 'defects', 'VF-001'],
    ['reconfirm summary', 'summary', 'VF-004'],
    ['reconfirm table', 'reconfirm', 'VF-004'],
  ] as const)('opens an allowed %s item link in place with that row\'s ids and does not navigate', async (_case, area, itemId) => {
    setVfItemView(StubView);
    const host = mount(() => page([defect('VF-001'), defect('VF-002')], [reconfirm('VF-004')]));
    await waitFor(() => expect(itemLink(area, itemId)).not.toBeNull());
    const before = window.location.href;
    const reads = host.queries.length;

    click(itemLink(area, itemId)!);

    expect(stub.props?.selection).toEqual(selectionOf(itemId));
    expect(window.location.href).toBe(before);
    expect(host.queries).toHaveLength(reads);
    expect(stub.props?.returnFocusRef.current).toBe(itemLink(area, itemId));
  });

  it.each([
    ['Round', () => [...document.querySelectorAll<HTMLAnchorElement>(`${AREA.defects} a[href]`)].find(a => a.textContent?.includes('ETCH-300'))],
    ['사람 등록 항목', () => [...document.querySelectorAll<HTMLAnchorElement>(`${AREA.defects} a[href]`)].find(a => a.textContent === '사람 등록 항목 열기')],
  ] as const)('keeps the %s link a navigation to the Round page', async (_case, find) => {
    setVfItemView(StubView);
    mount(() => page([defect('VF-001', { validationIssueId: ISSUE_1 })]));
    await waitFor(() => expect(find()).toBeDefined());
    const anchor = find()!;
    const target = new URL(anchor.href);
    expect(target.pathname).not.toBe(window.location.pathname);

    click(anchor);

    expect(stub.props?.selection).toBeNull();
    expect(window.location.pathname).toBe(target.pathname);
  });

  it.each([
    ['missing (no Round menu)', { includeRoundMenu: false }],
    ['disallowed (no Round permission)', { roundPermission: 'console:access' as Permission }],
  ])('renders exactly today\'s queue when the Round link verdict is %s', async (_case, options) => {
    const answer = () => page([defect('VF-001'), defect('VF-002')], [reconfirm('VF-004')]);
    mount(answer, options);
    await waitFor(() => expect(document.querySelector(AREA.reconfirm)?.textContent).toContain('VF-004'));
    const today = queueHtml();
    act(() => root.unmount());
    root = createRoot(container);

    setVfItemView(StubView);
    mount(answer, options);
    await waitFor(() => expect(document.querySelector(AREA.reconfirm)?.textContent).toContain('VF-004'));

    expect(queueHtml()).toBe(today);
    expect(document.querySelectorAll('a[href]')).toHaveLength(0);
    expect(stub.props?.selection).toBeNull();
  });

  it('keeps one view instance for the page lifetime while the selection closes and reopens', async () => {
    setVfItemView(StubView);
    mount(() => page([defect('VF-001'), defect('VF-002')]));
    expect(stub.mounts).toBe(1);
    await waitFor(() => expect(itemLink('defects', 'VF-002')).not.toBeNull());

    click(itemLink('defects', 'VF-001')!);
    closeStub();
    expect(stub.props?.selection).toBeNull();
    click(itemLink('defects', 'VF-002')!);
    expect(stub.props?.selection?.itemId).toBe('VF-002');

    expect(stub.mounts).toBe(1);
  });

  // The focus order itself is the SDK host's (`useInPlaceDetail` tests); these pin the list names and the re-read wiring.
  it('returns focus to the control that opened the drawer, not the same row in another list', async () => {
    setVfItemView(StubView);
    mount(() => page([defect('VF-001')], [reconfirm('VF-004')]));
    await waitFor(() => expect(itemLink('reconfirm', 'VF-004')).not.toBeNull());

    click(itemLink('summary', 'VF-004')!);
    closeStub();

    expect(document.activeElement).toBe(itemLink('summary', 'VF-004'));
  });

  it('onDecided re-reads the list and keeps the selection; close focuses the next row of the same list when the row left', async () => {
    setVfItemView(StubView);
    let reread = false;
    const host = mount(() => reread
      ? page([defect('VF-001')], [reconfirm('VF-006')])
      : page([defect('VF-001')], [reconfirm('VF-004'), reconfirm('VF-006')]));
    await waitFor(() => expect(itemLink('reconfirm', 'VF-006')).not.toBeNull());
    click(itemLink('reconfirm', 'VF-004')!);
    const reads = host.queries.length;

    reread = true;
    click(stubButton('stub decided'));
    await waitFor(() => expect(host.queries).toHaveLength(reads + 1));
    await waitFor(() => expect(itemLink('reconfirm', 'VF-006')).not.toBeNull());
    expect(itemLink('reconfirm', 'VF-004')).toBeNull();
    expect(stub.props?.selection).toEqual(selectionOf('VF-004'));

    closeStub();

    expect(document.activeElement).toBe(itemLink('reconfirm', 'VF-006'));
  });

  it('re-reads the reconfirmation rows and total after a refused decision', async () => {
    setVfItemView(FixtureWriter);
    let refused = false;
    mount(() => page([defect('VF-001')], refused
      ? [reconfirm('VF-006')]
      : [reconfirm('VF-004'), reconfirm('VF-006')]), { menuAction: refusal });
    await waitFor(() => expect(itemLink('reconfirm', 'VF-004')).not.toBeNull());
    expect(container.querySelector(AREA.reconfirm)?.textContent).toContain('2건 · 1페이지');
    click(itemLink('reconfirm', 'VF-004')!);

    refused = true;
    click(stubButton('fixture decide'));
    await waitFor(() => expect(container.querySelector(AREA.reconfirm)?.textContent).toContain('1건 · 1페이지'));
    expect(itemLink('reconfirm', 'VF-004')).toBeNull();
    expect(itemLink('reconfirm', 'VF-006')).not.toBeNull();
    expect(itemLink('defects', 'VF-001')).not.toBeNull();
    expect(stub.props?.selection?.itemId).toBe('VF-004');
  });

  it('clears the highlight when the open row leaves its table', async () => {
    setVfItemView(StubView);
    let decided = false;
    mount(() => decided
      ? page([defect('VF-004')], [reconfirm('VF-006')])
      : page([defect('VF-001')], [reconfirm('VF-004'), reconfirm('VF-006')]));
    await waitFor(() => expect(itemLink('reconfirm', 'VF-004')).not.toBeNull());
    click(itemLink('reconfirm', 'VF-004')!);
    expect(itemLink('reconfirm', 'VF-004')?.closest('[role="row"]')?.getAttribute('aria-current')).toBe('true');

    decided = true;
    click(stubButton('stub decided'));
    await waitFor(() => expect(itemLink('defects', 'VF-004')).not.toBeNull());
    expect(itemLink('reconfirm', 'VF-004')).toBeNull();
    expect(container.querySelector('[role="row"][aria-current="true"]')).toBeNull();
    expect(stub.props?.selection?.itemId).toBe('VF-004');
  });
});

it('lets the view hold another row until the user discards the typed text (#4801)', async () => {
  setVfItemView(StubView);
  mount(() => page([defect('VF-001'), defect('VF-002')]));
  await waitFor(() => expect(itemLink('defects', 'VF-002')).not.toBeNull());
  let proceed: (() => void) | null = null;
  const held: string[] = [];
  click(itemLink('defects', 'VF-001')!);
  stub.props!.leaveRef!.current = (next, go) => { held.push(next.itemId); proceed = go; };
  const before = window.location.href;

  click(itemLink('defects', 'VF-002')!);
  expect(held).toEqual(['VF-002']);
  expect(stub.props?.selection?.itemId).toBe('VF-001');
  expect(window.location.href).toBe(before);

  stub.props!.leaveRef!.current = null;
  act(() => proceed!());
  expect(stub.props?.selection?.itemId).toBe('VF-002');
  expect(stub.props?.returnFocusRef.current).toBe(itemLink('defects', 'VF-002'));
  expect(window.location.href).toBe(before);
});
