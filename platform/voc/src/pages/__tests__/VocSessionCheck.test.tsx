// A 401 behind an open VOC form only starts the host's session check (CPBR-24, #4757): the form stays until the host confirms the end.
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import type { TipTapDoc } from '@ap/ui';
import { ReporterVocDetail } from '@ap/feature-screens/global-screens';
import { configureApiClient } from '@ap/feature-screens/global-screens/core';
import { TriageScreen } from '@ap/feature-screens/operator-screens/voc-triage';
import { FeatureBridge, featureQueryClient, retireFeatureSession } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { resetFeatureSessionForTests } from '@ap/feature-bridge/testing';

// TipTap does not run in jsdom: a textarea holds the text of the document the composer controls.
vi.mock('@ap/ui', async importActual => ({
  ...(await importActual<typeof import('@ap/ui')>()),
  RichEditor: ({ value, onChange }: { value?: TipTapDoc | null; onChange?: (doc: TipTapDoc) => void }) => (
    <textarea data-testid="editor" value={(value as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? ''}
      onChange={event => onChange?.({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }] } as TipTapDoc)} />
  ),
}));

const VOC = '11111111-1111-4111-8111-111111111111';
const SYSTEM = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const AT = '2026-07-20T00:00:00.000Z';
const ROW = {
  id: VOC, display_id: 'VOC-0042', title: '로그인이 안 됩니다', reporter_facing_status: 'received', severity: null, owner_user_id: null, owner_team_id: null,
  analytics_area_id: null, primary_managed_system_id: SYSTEM, reporter_id: ME, triage_state: 'untriaged', source_context: 'direct_use',
  created_at: AT, updated_at: AT, similar_count: 0, review_postponed_at: null, attachment_count: 0,
};
const DETAIL = {
  ...ROW, description_rich_content: { type: 'doc', content: [] }, attachments: [], next_actions: [], similar: { items: [] },
  next_reporter_states: { allowed: ['reviewing'], forbidden: {} }, linked_execution: { findingRef: null, taskRef: null, trails: [] },
  conversation_timeline: [], conversation_page: { has_more: false }, permission_decisions: {},
};
const SESSION = { actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김제출', role_level: 'admin' }, workspace_id: SYSTEM };

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: House, label: { ko: '개요', en: 'Overview' } }],
  menus: [testMenu()],
});
const SEARCH = { view: 'triage', tab: 'untriaged', selected: VOC };
const useSearch = () => SEARCH;

let refused: string | null;
beforeEach(() => {
  refused = null;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/features', '');
    if (path === refused) return Response.json({ code: 'auth.session_invalid', message: 'Synthetic session expired' }, { status: 401 });
    if (init?.method === 'PATCH') return Response.json({ id: VOC, triage_state: 'triaged', updated_at: AT });
    if (path === '/me') return Response.json(SESSION);
    if (path === `/vocs/${VOC}`) return Response.json(DETAIL);
    if (path.startsWith('/vocs?')) return Response.json({ items: [ROW], page: { has_more: false } });
    if (path.startsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
    if (path.startsWith('/actors')) return Response.json({ actors: [] });
    if (path.startsWith(`/analytics-areas?managed_system_id=${SYSTEM}&`)) return Response.json({ items: [], total: 0 });
    if (path.includes('/conversation')) return Response.json({ items: [], page: { has_more: false } });
    return Response.json({ code: 'internal.unexpected', message: 'not mocked' }, { status: 500 });
  }));
});
afterEach(() => {
  cleanup();
  setFeatureApi(null);
  resetFeatureSessionForTests();
  featureQueryClient.clear();
  configureApiClient({ basePath: '' });
  vi.unstubAllGlobals();
});

/** As the server assembly does it: the host owns the end of the session, and a feature 401 only asks it to check. */
function mount(children: ReactNode) {
  const session = testSession(['platform:view'], { user: { id: ME } });
  const adapter = testAdapter({ session: () => session });
  const askHost = vi.fn();
  setFeatureApi({ basePath: '/api/features', onSessionLost: Object.assign(askHost, { retiresFeatureSession: true } as const) });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><FeatureBridge useSearch={useSearch}>{children}</FeatureBridge></PlatformProvider></I18nProvider>);
  return { askHost, confirmEnd: () => act(() => retireFeatureSession(adapter)) };
}

const SCREENS = {
  'the Public Update dialog of triage': { element: <TriageScreen />, open: async () => { fireEvent.click(await screen.findByRole('button', { name: /분류 확정/ }, { timeout: 5000 })); } },
  'the reply of the reporter detail': { element: <ReporterVocDetail vocId={VOC} />, open: async () => undefined },
};
const cases = Object.entries(SCREENS).flatMap(([name, value]) => [
  { name, ...value, read: '/me', queryKey: ['me'] },
  { name, ...value, read: `/vocs/${VOC}`, queryKey: ['voc', VOC] },
]);

it.each(cases)('$name keeps its text through a 401 on $read, until the host confirms the end', async ({ element, open, read, queryKey }) => {
  const { askHost, confirmEnd } = mount(element);
  await open();
  const editor = await screen.findByTestId<HTMLTextAreaElement>('editor', undefined, { timeout: 5000 });
  fireEvent.change(editor, { target: { value: '쓰던 글' } });
  await waitFor(() => expect(featureQueryClient.isFetching()).toBe(0), { timeout: 5000 });
  expect(askHost).not.toHaveBeenCalled();

  refused = read;
  await act(async () => {
    await featureQueryClient.refetchQueries({ queryKey, exact: true });
    // The query client tells its observers in a later task.
    await new Promise(resolve => { setTimeout(resolve, 5); });
  });
  expect(askHost).toHaveBeenCalledOnce();
  expect(screen.getByTestId('editor')).toBe(editor);
  expect(editor.value).toBe('쓰던 글');

  confirmEnd();
  expect(screen.queryByTestId('editor')).toBeNull();
  expect(document.body.textContent).not.toContain(ROW.title);
  expect(screen.getByText('세션이 만료되었습니다')).toBeTruthy();
  expect(featureQueryClient.getQueryCache().getAll()).toEqual([]);
});
