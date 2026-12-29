// A written Task request when the open Finding leaves the list through a change in its own detail (#4801).
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { configureApiClient } from '@ap/feature-screens/global-screens/core';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT, resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { FINDING_DETAIL_IDS as IDS, populatedFinding } from '@/test/fixtures/finding-detail';
import { mountAt, warmPages } from '../../test-support';

const ME = '44444444-4444-4444-8444-444444444444';
const OTHER_SYSTEM = '33333333-3333-4333-8333-333333333334';
const TEXT = '보내지 않은 글';

let finding: Record<string, unknown>;
let gone: boolean;

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
beforeAll(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterAll(() => {
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});
beforeAll(warmPages, 60_000);
beforeEach(() => {
  finding = { ...populatedFinding, linked_task_id: null };
  gone = false;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname.replace('/api/features', '');
    if (path === '/me') return Response.json({ actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김검토', role_level: 'admin' }, workspace_id: IDS.workspace });
    if (path === `/findings/${IDS.finding}`) {
      if (gone) return Response.json({ code: 'not_found.record', message: 'synthetic' }, { status: 404 });
      if (init?.method === 'PATCH') finding = { ...finding, ...JSON.parse(String(init.body)) as object };
      return Response.json(finding);
    }
    if (path === `/findings/${IDS.finding}/owner-candidates`) return Response.json({ actors: [{ id: ME, display_name: '김검토' }] });
    // The list has other rows, so the open one is judged by its own detail.
    if (path === '/findings') return Response.json({ items: [{ ...populatedFinding, id: 'd1000000-0000-4000-8000-0000000000ff', display_id: 'FND-9' }], page: { has_more: false, total: 1 } });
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
  configureApiClient({ basePath: '' });
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const asking = () => screen.queryByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
const answer = (name: '계속 작성' | '버리기') => userEvent.click(within(asking()!).getByRole('button', { name }));
const outcome = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: /^요청 결과/ });
const param = (key: string) => new URLSearchParams(window.location.search).get(key);
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
const reread = async () => { await act(() => featureQueryClient.invalidateQueries({ queryKey: ['findings'] })); await settle(); };

/** The sidebar's Scope picker writes the same page key. */
function ScopePicker() {
  const { setPage } = usePlatform();
  return <button onClick={() => setPage({ managedSystem: OTHER_SYSTEM }, { replace: true })}>다른 시스템</button>;
}

async function openDraft(search: string, text = TEXT) {
  mountAt(`/flow/findings?focus=${IDS.finding}${search}`, { leaveGuard: true, extra: <ScopePicker /> });
  await userEvent.click(await screen.findByRole('button', { name: 'Task 요청' }, LAZY_MOUNT_WAIT));
  if (text) fireEvent.change(outcome()!, { target: { value: text } });
}

async function changeOwner() {
  await userEvent.click(screen.getByRole('button', { name: '담당자 변경' }));
  const owner = screen.getByRole('combobox', { name: '담당자' });
  await waitFor(() => expect(screen.queryByText('담당자 후보를 불러오는 중…')).toBeNull());
  fireEvent.keyDown(owner, { key: 'ArrowDown' });
  await userEvent.click(await screen.findByRole('option', { name: '김검토' }));
  await userEvent.click(screen.getByRole('button', { name: '저장' }));
}
const markNotActionable = () => userEvent.click(screen.getByRole('button', { name: '조치 불필요 표시' }));

const cases = [
  ['owner', '&assignment=unassigned', changeOwner],
  ['status', '&status=active', markNotActionable],
  ['status under «실행 연결 없음»', '&execution=none', markNotActionable],
] as const;

it.each(cases)('a changed %s asks once; «계속 작성» keeps the detail and the text', async (_name, search, change) => {
  await openDraft(search);
  await change();
  await waitFor(() => expect(asking()).not.toBeNull());
  await answer('계속 작성');
  await settle();
  fireEvent.change(outcome()!, { target: { value: `${TEXT} 더` } });
  await reread();
  await reread();
  expect(asking()).toBeNull();
  expect(param('focus')).toBe(IDS.finding);
  expect(outcome()?.value).toBe(`${TEXT} 더`);
});

it.each(cases)('a changed %s: «버리기» closes the detail and adds no history entry', async (_name, search, change) => {
  await openDraft(search);
  const entries = window.history.length;
  await change();
  await waitFor(() => expect(asking()).not.toBeNull());
  await answer('버리기');
  await waitFor(() => expect(param('focus')).toBeNull());
  await settle();
  expect(asking()).toBeNull();
  expect(window.history.length).toBe(entries);
});

it.each(cases)('a changed %s without written text closes at once and adds no history entry', async (_name, search, change) => {
  await openDraft(search, '');
  const entries = window.history.length;
  await change();
  await waitFor(() => expect(param('focus')).toBeNull());
  expect(asking()).toBeNull();
  expect(window.history.length).toBe(entries);
});

it('a search after «계속 작성» keeps the detail and the text', async () => {
  await openDraft('&status=active');
  await markNotActionable();
  await waitFor(() => expect(asking()).not.toBeNull());
  await answer('계속 작성');
  await userEvent.type(screen.getByPlaceholderText('제목 또는 ID'), '토큰{Enter}');
  await waitFor(() => expect(param('q')).toBe('토큰'));
  await settle();
  expect(param('focus')).toBe(IDS.finding);
  expect(outcome()?.value).toBe(TEXT);
});

it('a Finding that can no longer be read closes without a question', async () => {
  await openDraft('');
  gone = true;
  await act(() => featureQueryClient.invalidateQueries({ queryKey: ['finding', IDS.finding] }));
  await waitFor(() => expect(param('focus')).toBeNull());
  expect(asking()).toBeNull();
});

it('a Scope change that leaves the Finding out is not held', async () => {
  await openDraft(`&managedSystem=${IDS.managedSystem}`);
  await userEvent.click(screen.getByRole('button', { name: '다른 시스템' }));
  await waitFor(() => expect(param('focus')).toBeNull());
  expect(asking()).toBeNull();
});
