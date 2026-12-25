// @vitest-environment jsdom
import { act, Suspense, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { groupId, menuPermission, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useQueryDraft } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { GlobalContextBar } from '@ap/shell';
import type { PageFilterField, PageFilterSummaryItem } from '@ap/components';
import { manifests } from '@ap/menu-configuration';
import { manifests as hwTimeMenus } from '@ap/menu-hw-time';

const controls = vi.hoisted(() => ({ fields: [] as readonly PageFilterField[], summaryItems: [] as readonly PageFilterSummaryItem[] }));
vi.mock('@ap/components', async original => ({ ...await original<object>(),
  PageFilterBar: ({ fields, actions, summaryItems }: { fields: readonly PageFilterField[]; actions: ReactNode; summaryItems: readonly PageFilterSummaryItem[] }) => {
    controls.fields = fields;
    controls.summaryItems = summaryItems;
    return <div>{actions}</div>;
  },
}));
const registry = createRegistry({
  permissions: [menuPermission('analytics:view')], spaces: [testSpace({ homeMenuId: 'configuration' })],
  groups: [
    { id: groupId('configuration'), space: spaceId('mars'), label: { ko: '설정', en: 'Configuration' }, icon: Settings },
    { id: groupId('hwTime'), space: spaceId('mars'), label: { ko: 'HW Time', en: 'HW Time' }, icon: Settings },
  ],
  menus: [...manifests, ...hwTimeMenus],
});
let draft: ReturnType<typeof useQueryDraft>;
function Probe() { draft = useQueryDraft(); return null; }
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&mode=reference&ref=PHOTO0103&hideSameCols=1');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
function modeSelect() {
  const field = controls.fields.find(field => field.key === 'mode');
  if (!field || field.kind !== 'custom') throw new Error('Missing mode field');
  return field.content as ReactElement<{ value: string; onValueChange: (mode: string) => void }>;
}
it('Configuration uses one real kernel Apply, Context targets, and labelled applied summaries without a menu-owned equipment picker', async () => {
  const session = testSession(['analytics:view']);
  const Screen = manifests[0].component!;
  await act(async () => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} slots={{ contextBar: <GlobalContextBar /> }}><Suspense fallback={null}><Screen params={{}} /></Suspense><Probe /></PlatformProvider></I18nProvider>));
  await act(async () => { await vi.dynamicImportSettled(); });
  await settleQueries();
  await vi.waitFor(() => expect(controls.fields.map(field => field.key)).toEqual(['mode', 'ref', 'asOf']));
  const applies = () => screen.queryAllByRole('button', { name: '적용' });
  const line = within(await screen.findByRole('region', { name: '조회 조건' }));
  const expandQueryBar = () => line.getByRole('button', { name: '조회 조건 펼치기' });
  const queryEditor = () => within(screen.getByRole('dialog', { name: '조회 조건' }));
  // This address already has applied conditions, so the clean bar starts folded.
  expect(applies()).toHaveLength(0);
  expect(host.textContent).not.toContain('비교 실행');
  for (const name of ['비교 모드 기준 설비 비교', '기준 설비 PHOTO0103', '차이 없는 설비 숨기기 사용', '조회 시점 기간 종료 시점 · 합성']) {
    expect(line.getByRole('button', { name })).toBeVisible();
  }
  expect(line.queryByRole('button', { name: /mode reference|hideSameCols 1/ })).toBeNull();
  fireEvent.click(expandQueryBar());
  expect(applies()).toHaveLength(1);
  expect(queryEditor().getByRole('button', { name: '적용' })).toBe(applies()[0]);
  act(() => {
    modeSelect().props.onValueChange('all');
    draft.setDraftGlobal({ from: '2026-11-17T00:00:00', to: '2026-11-18T12:00:00', selection: ['PHOTO0103', 'PHOTO0105'] });
  });
  expect(new URLSearchParams(window.location.search).get('to')).toBe('2026-11-18T00:00:00');
  const apply = queryEditor().getByRole('button', { name: '적용' });
  expect(apply).toBeEnabled();
  fireEvent.click(apply);
  await settleQueries();
  expect(new URLSearchParams(window.location.search).get('mode')).toBe('all');
  expect(new URLSearchParams(window.location.search).getAll('selectedEquipmentIds')).toEqual(['PHOTO0103', 'PHOTO0105']);
  expect(new URLSearchParams(window.location.search).get('to')).toBe('2026-11-18T12:00:00');
  expect(expandQueryBar().getAttribute('aria-expanded')).toBe('false');
  expect(applies()).toHaveLength(0);
});

it('keeps the legacy-equipment notice above the auto-opened QueryBar editor on a no-target old link and retains it through the first target apply (#3485)', async () => {
  const LEGACY_NOTE = '옛 설비 선택은 옮길 수 없어 뺐습니다. 조회 조건에서 비교 대상을 고르세요';
  window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&equipment=EQ01,EQ02');
  const session = testSession(['analytics:view']);
  const Screen = manifests[0].component!;
  await act(async () => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} slots={{ contextBar: <GlobalContextBar /> }}><Suspense fallback={null}><Screen params={{}} /></Suspense><Probe /></PlatformProvider></I18nProvider>));
  await act(async () => { await vi.dynamicImportSettled(); });
  await settleQueries();
  // The conditions editor opens automatically because the link has no target.
  const editor = await vi.waitFor(() => screen.getByRole('dialog', { name: '조회 조건' }));
  expect(editor).toBeVisible();
  const queryBar = host.querySelector('[data-query-bar]')!;
  const pageContent = host.querySelector('[data-platform-page-content]')!;
  const notice = screen.getByText(LEGACY_NOTE);
  expect(notice).toBeVisible();
  expect(pageContent.contains(notice)).toBe(false);
  expect(notice.compareDocumentPosition(queryBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  act(() => draft.setDraftGlobal({ roomNames: ['PHOTO'] }));
  const apply = within(editor).getByRole('button', { name: '적용' });
  expect(apply).toBeEnabled();
  fireEvent.click(apply);
  await settleQueries();
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
  expect(screen.getByText(LEGACY_NOTE)).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: '안내 닫기' }));
  expect(screen.queryByText(LEGACY_NOTE)).toBeNull();
});
