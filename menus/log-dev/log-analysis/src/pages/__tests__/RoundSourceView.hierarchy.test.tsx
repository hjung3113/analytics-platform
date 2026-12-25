// @vitest-environment jsdom
import { Profiler } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { ScrollText } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, menuPermission, spaceId, type ApiResponse, type PlatformAdapter } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider } from '@ap/ui';
import { manifests } from '../../index';
import { RoundSourceView } from '../../view';

const roundId = '39300000-0000-4000-8000-000000000001';
const sampleSet = { sourceOwner: 'synthetic-ok', files: [{ fileRef: 'source-a', order: 1, sha256: 'a'.repeat(64) }] };
const sourceKeys = ['sourceTab', 'sourceFocus', 'sourceDrawer'];
const navTree = { label: { ko: '항목', en: 'Items' }, Source: () => null };
const group = groupId('logAnalysis');
const space = spaceId('log-dev');

/** Shows the view on a screen whose menu owns a `navTree`, answers its Source read, and returns what each later commit showed. */
async function answerOn(host: 'another menu' | 'log-explorer', response: ApiResponse<never>, title: string) {
  const menus = host === 'log-explorer'
    ? manifests.map(menu => menu.id === 'log-explorer' && menu.module === undefined ? { ...menu, navTree, pageKeys: [...(menu.pageKeys ?? []), ...sourceKeys] } : menu)
    : [...manifests, testMenu({ id: 'host', group, primary: false, path: '/host', navTree, pageKeys: sourceKeys })];
  window.history.replaceState(null, '', host === 'log-explorer' ? '/log/explorer?v=1' : '/host?v=1');
  const registry = createRegistry({
    permissions: [menuPermission('explorer:investigate'), menuPermission('explorer:handoff')],
    spaces: [{ id: space, label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }],
    groups: [{ id: group, label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space }],
    menus,
  });
  let resolve!: (reply: ApiResponse<never>) => void;
  const held = new Promise<ApiResponse<never>>(done => { resolve = done; });
  const menuQuery = vi.fn<PlatformAdapter['menuQuery']>(() => held);
  const session = testSession(['platform:view']);
  const shown: ('loading' | 'refusal')[] = [];
  const loading = () => screen.queryByRole('button', { name: '조회 취소' }) !== null;
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, menuQuery })}><DetailPanelSlotProvider>
    <Profiler id="view" onRender={() => { shown.push(screen.queryByText(title) ? 'refusal' : 'loading'); }}><RoundSourceView roundId={roundId} sampleSet={sampleSet} /></Profiler>
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(loading()).toBe(true));
  await waitFor(() => expect(menuQuery.mock.calls.map(([request]) => request.endpoint)).toEqual(['logExplorer.records']));
  await act(async () => {});
  const waiting = shown.length;
  await act(async () => resolve(response));
  return shown.slice(waiting);
}

let restore: () => void;
// The view loads its body lazily; load it once here so that a cold import does not use up a test's wait.
beforeAll(async () => { await import('../../roundSourceBody'); });
beforeEach(() => {
  restore = stubCompactTableGeometry(800);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); restore(); vi.unstubAllGlobals(); });

/*
 * The signal's subscription is host-only (ADR-0076), so these tests read its public effect: the kernel withholds a refusal for
 * the one commit in which it signals the screen's hierarchy. The `log-explorer` case shows that the effect is visible here.
 */
describe.each([
  { refusal: 'forbidden', title: '이 Scope에 접근 권한이 없습니다', response: { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'r1' } },
  { refusal: 'http_404', title: '데이터를 불러오지 못했습니다', response: { outcome: 'error', message: 'http_404', data: null, assessments: [], trust: null, correlationId: 'r2' } },
] satisfies { refusal: string; title: string; response: ApiResponse<never> }[])('a Source read answered with $refusal (#3930)', ({ title, response }) => {
  it('shows the refusal at once in another menu\'s screen, without signalling its hierarchy', async () => {
    const shown = await answerOn('another menu', response, title);
    expect(screen.getByText(title)).toBeTruthy();
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).toEqual(shown.map(() => 'refusal'));
  });

  it('signals first and then shows the refusal in a screen of the menu that owns the endpoint', async () => {
    const shown = await answerOn('log-explorer', response, title);
    expect(screen.getByText(title)).toBeTruthy();
    expect(shown[0]).toBe('loading');
    expect(shown.at(-1)).toBe('refusal');
  });
});
