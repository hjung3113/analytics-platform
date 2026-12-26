// A Task request written in the VOC inbox (#4801): its tabs move the address, so the Kernel holds the move and the shell asks.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { featureQueryClient, setFeatureApi } from '@ap/feature-bridge';
import { resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { AppShell, RouteOutlet } from '@ap/shell';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

const VOC = 'a1821f1b-0000-4000-8000-00000000000a';
const SYSTEM = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const AT = '2026-07-20T00:00:00.000Z';
const TEXT = '보내지 않은 글';
const VOC_ROW = {
  id: VOC, display_id: 'VOC-0042', title: '로그인이 안 됩니다', reporter_facing_status: 'received', severity: null, owner_user_id: null, owner_team_id: null,
  analytics_area_id: null, primary_managed_system_id: SYSTEM, reporter_id: '55555555-5555-4555-8555-555555555555', triage_state: 'triaged', source_context: 'direct_use',
  created_at: AT, updated_at: AT, similar_count: 0, review_postponed_at: null, attachment_count: 0,
};
const VOC_DETAIL = {
  ...VOC_ROW, description_rich_content: { type: 'doc', content: [] }, attachments: [], next_actions: [], similar: { items: [] },
  next_reporter_states: { allowed: ['reviewing'], forbidden: {} }, linked_execution: { findingRef: null, taskRef: null, trails: [] },
  conversation_timeline: [], conversation_page: { has_more: false }, permission_decisions: {},
};

// jsdom has no element scrolling, which the shell resets after a move.
const scrollTo = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo');

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname.replace('/api/features', '');
    if (path === '/me') return Response.json({ actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김검토', role_level: 'admin' }, workspace_id: SYSTEM });
    if (path === '/vocs') return Response.json({ items: [VOC_ROW], page: { has_more: false } });
    if (path === `/vocs/${VOC}`) return Response.json(VOC_DETAIL);
    if (path === '/actors') return Response.json({ actors: [] });
    if (path === '/me/permissions/check') return Response.json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
    return Response.json({ items: [], total: 0, page: { has_more: false } });
  }));
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
});
afterEach(() => {
  cleanup();
  setFeatureApi(null);
  resetFeatureSessionForTests();
  featureQueryClient.clear();
  vi.unstubAllGlobals();
  if (scrollTo) Object.defineProperty(Element.prototype, 'scrollTo', scrollTo);
  else Reflect.deleteProperty(Element.prototype, 'scrollTo');
  window.history.replaceState(null, '', '/');
});

const asking = () => screen.queryByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
const answer = (name: '계속 작성' | '버리기') => userEvent.click(within(asking()!).getByRole('button', { name }));
const tab = (name: RegExp) => screen.getByRole('tab', { name });
const outcome = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: /^요청 결과/ });
const param = (key: string) => new URLSearchParams(window.location.search).get(key);
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));

it('ArrowRight asks once: «계속 작성» keeps the tab, the detail and the text, «버리기» moves once', async () => {
  const session = testSession(['platform:view', 'features:access'], { user: { id: ME } });
  window.history.replaceState(null, '', `/flow/inbox?focus=${VOC}&tab=mine`);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  // The first mount loads the lazy page and its feature screens.
  await userEvent.click(await screen.findByRole('button', { name: /Task 요청/ }, { timeout: 30_000 }));
  const field = outcome()!;
  fireEvent.change(field, { target: { value: TEXT } });
  const entries = window.history.length;

  act(() => tab(/^내 담당/).focus());
  await userEvent.keyboard('{ArrowRight}');
  await settle();
  expect(asking()).not.toBeNull();
  await answer('계속 작성');
  await settle();
  expect(asking()).toBeNull();
  expect(tab(/^내 담당/).getAttribute('aria-selected')).toBe('true');
  expect(param('tab')).toBe('mine');
  expect(param('focus')).toBe(VOC);
  expect(outcome()).toBe(field);
  expect(field.value).toBe(TEXT);

  // The focus came back to the tab that was tried; Enter tries it again.
  expect(document.activeElement).toBe(tab(/^미분류/));
  await userEvent.keyboard('{Enter}');
  await settle();
  expect(asking()).not.toBeNull();
  expect(window.history.length).toBe(entries);
  await answer('버리기');
  await waitFor(() => expect(param('tab')).toBe('untriaged'));
  await settle();
  expect(asking()).toBeNull();
  expect(tab(/^미분류/).getAttribute('aria-selected')).toBe('true');
  expect(outcome()).toBeNull();
  // One step: the move that was confirmed.
  expect(window.history.length).toBe(entries + 1);
}, 60_000);

async function mountInboxAndOpenVoc() {
  const session = testSession(['platform:view', 'features:access'], { user: { id: ME } });
  window.history.replaceState(null, '', '/flow/inbox?tab=mine');
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  const row = await screen.findByText('로그인이 안 됩니다', {}, { timeout: 30_000 });
  await userEvent.click(row);
  await screen.findByRole('button', { name: /Task 요청/ }, { timeout: 30_000 });
}

async function writeInternalComment(text: string) {
  await userEvent.click(await screen.findByRole('tab', { name: '내부 코멘트' }));
  await waitFor(() => expect(screen.getByTestId('internal-comment-composer').querySelector('.ProseMirror')).not.toBeNull());
  const dom = screen.getByTestId('internal-comment-composer').querySelector('.ProseMirror') as HTMLElement & {
    editor?: { commands: { setContent: (v: string) => void }; getText: () => string };
  };
  act(() => { dom.editor!.commands.setContent(text); });
  return dom;
}

async function writeTaskDraft(text: string) {
  await userEvent.click(screen.getByRole('button', { name: /Task 요청/ }));
  const field = outcome()!;
  fireEvent.change(field, { target: { value: text } });
  return field;
}

const anyAlertDialog = () => screen.queryByRole('alertdialog');
const answerAlert = (kind: 'keep' | 'discard') => {
  const dlg = anyAlertDialog()!;
  const btn = kind === 'keep'
    ? within(dlg).getByRole('button', { name: '계속 작성' })
    : within(dlg).getByRole('button', { name: /^(버리기|이동)$/ });
  return userEvent.click(btn);
};

it.each(['X', 'Escape', 'Back'] as const)('closing VOC detail with both an unsent comment and a Task request draft asks ONCE for %s', async (gesture) => {
  await mountInboxAndOpenVoc();
  const commentDom = await writeInternalComment('작성 중인 내부 댓글');
  const draftField = await writeTaskDraft(TEXT);

  const trigger = async () => {
    if (gesture === 'X') {
      await userEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
    } else if (gesture === 'Escape') {
      act(() => screen.getByRole('button', { name: '상세 닫기' }).focus());
      await userEvent.keyboard('{Escape}');
    } else {
      await act(async () => { window.history.back(); });
    }
  };

  // Cancel («계속 작성») keeps both texts and leaves the detail open.
  await trigger();
  await waitFor(() => expect(anyAlertDialog()).not.toBeNull());
  await answerAlert('keep');
  await settle();
  expect(anyAlertDialog()).toBeNull();
  expect(param('focus')).toBe(VOC);
  expect(outcome()).toBe(draftField);
  expect(draftField.value).toBe(TEXT);
  expect(commentDom.editor?.getText()).toContain('작성 중인 내부 댓글');

  // Confirm closes both and changes the address ONCE (no second prompt).
  const entries = window.history.length;
  await trigger();
  await waitFor(() => expect(anyAlertDialog()).not.toBeNull());
  await answerAlert('discard');
  await waitFor(() => expect(param('focus')).toBeNull());
  await settle();
  expect(anyAlertDialog()).toBeNull();
  expect(outcome()).toBeNull();
  expect(window.history.length).toBe(gesture === 'Back' ? entries : entries + 1);
}, 60_000);

it('closing VOC detail with only an unsent comment or only a Task request draft still asks once', async () => {
  // Comment alone: Back and X each ask once.
  await mountInboxAndOpenVoc();
  await writeInternalComment('댓글만 작성');

  await act(async () => { window.history.back(); });
  await waitFor(() => expect(anyAlertDialog()).not.toBeNull());
  await answerAlert('keep');
  await settle();
  expect(anyAlertDialog()).toBeNull();
  expect(param('focus')).toBe(VOC);

  const entries = window.history.length;
  await userEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
  await waitFor(() => expect(anyAlertDialog()).not.toBeNull());
  await answerAlert('discard');
  await waitFor(() => expect(param('focus')).toBeNull());
  await settle();
  expect(anyAlertDialog()).toBeNull();
  expect(window.history.length).toBe(entries + 1);

  // Reopen and test Task request draft alone: X asks once.
  await userEvent.click(await screen.findByText('로그인이 안 됩니다'));
  await screen.findByRole('button', { name: /Task 요청/ });
  await writeTaskDraft(TEXT);

  const entries2 = window.history.length;
  await userEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
  await waitFor(() => expect(anyAlertDialog()).not.toBeNull());
  await answerAlert('discard');
  await waitFor(() => expect(param('focus')).toBeNull());
  await settle();
  expect(anyAlertDialog()).toBeNull();
  expect(window.history.length).toBe(entries2 + 1);
}, 60_000);

function isBeforeUnloadGuarded(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

it.each(['comment', 'comment + task'] as const)(
  'tab change keeping the same VOC open clears %s on «버리기», frees beforeunload, and guards text typed afterwards',
  async (mode) => {
    await mountInboxAndOpenVoc();
    const commentDom = await writeInternalComment('검토 중인 댓글');
    if (mode === 'comment + task') await writeTaskDraft(TEXT);

    await waitFor(() => expect(isBeforeUnloadGuarded()).toBe(true));

    // Cancel («계속 작성») keeps the tab, the detail, and the draft(s).
    await userEvent.click(tab(/^미분류/));
    await waitFor(() => expect(anyAlertDialog()).not.toBeNull());
    await answerAlert('keep');
    await settle();
    expect(anyAlertDialog()).toBeNull();
    expect(param('tab')).toBe('mine');
    expect(param('focus')).toBe(VOC);
    expect(commentDom.editor?.getText()).toContain('검토 중인 댓글');
    if (mode === 'comment + task') expect(outcome()?.value).toBe(TEXT);

    // Confirm («버리기») asks once, moves to the tab with the same VOC open, clears drafts, and frees beforeunload.
    const entries = window.history.length;
    await userEvent.click(tab(/^미분류/));
    await waitFor(() => expect(anyAlertDialog()).not.toBeNull());
    await answerAlert('discard');
    await waitFor(() => expect(param('tab')).toBe('untriaged'));
    await settle();
    expect(anyAlertDialog()).toBeNull();
    expect(window.history.length).toBe(entries + 1);
    expect(param('focus')).toBe(VOC);
    expect(commentDom.editor?.getText().trim()).toBe('');
    expect(outcome()).toBeNull();
    expect(isBeforeUnloadGuarded()).toBe(false);

    // Text typed afterwards is guarded again.
    act(() => { commentDom.editor!.commands.setContent('다시 쓴 댓글'); });
    await waitFor(() => expect(isBeforeUnloadGuarded()).toBe(true));
    await userEvent.click(tab(/^내 담당/));
    await waitFor(() => expect(anyAlertDialog()).not.toBeNull());
    await answerAlert('keep');
    await settle();
    expect(param('tab')).toBe('untriaged');
    expect(commentDom.editor?.getText()).toContain('다시 쓴 댓글');
  },
  60_000,
);
