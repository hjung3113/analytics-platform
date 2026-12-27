// A written Task request when the open recurring VOC leaves the list without a press on the list: a change in its own detail, or a list read late (#4801).
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { configureApiClient } from '@ap/feature-screens/global-screens/core';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT, resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { mountAt, warmPages } from '../../test-support';

const CLUSTER = 'c1821f1b-0000-4000-8000-00000000000a';
const OTHER_CLUSTER = 'c1821f1b-0000-4000-8000-00000000000b';
const SYSTEM = '33333333-3333-4333-8333-333333333333';
const OTHER_SYSTEM = '33333333-3333-4333-8333-333333333334';
const ME = '44444444-4444-4444-8444-444444444444';
const FINDING = '55555555-5555-4555-8555-555555555555';
const AT = '2026-07-20T00:00:00.000Z';
const TEXT = '보내지 않은 글';
const cluster = (id: string, display_id: string, system: string) => ({
  id, workspace_id: SYSTEM, display_id, title: `묶음 ${display_id}`, summary: '요약', status: 'draft', primary_managed_system_id: system, created_by: ME,
  created_at: AT, updated_at: AT, member_count: 0, members: [], linked_findings: [] as { id: string; display_id: string; status: string }[],
});
const finding = {
  id: FINDING, workspace_id: SYSTEM, display_id: 'FND-1', primary_managed_system_id: SYSTEM, title: '새 Finding', summary: '요약', evidence_count: 0,
  severity: 'medium', confidence: null, status: 'draft', analytics_area_id: null, linked_task_id: null, linked_milestone_id: null, owner_actor_id: null,
  owner_team_id: null, created_by: ME, created_at: AT, updated_at: AT, source_type: 'voc_cluster', source_id: CLUSTER,
};

let row: ReturnType<typeof cluster>;
/** Holds the answer of the list while set. */
let listGate: Promise<void> | null;
let listDenied: boolean;

beforeAll(warmPages, 60_000);
beforeEach(() => {
  row = cluster(CLUSTER, 'CLU-31', SYSTEM);
  listGate = null;
  listDenied = false;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname.replace('/api/features', '');
    if (path === '/me') return Response.json({ actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김검토', role_level: 'admin' }, workspace_id: SYSTEM });
    if (path === '/voc-clusters') {
      await listGate;
      if (listDenied) return Response.json({ code: 'permission.denied', message: 'synthetic' }, { status: 403 });
      const system = url.searchParams.get('managed_system_id');
      return Response.json({ items: [row, cluster(OTHER_CLUSTER, 'CLU-32', OTHER_SYSTEM)].filter(item => system === null || item.primary_managed_system_id === system) });
    }
    if (path === `/voc-clusters/${CLUSTER}/create-finding` && init?.method === 'POST') {
      row = { ...row, linked_findings: [{ id: FINDING, display_id: 'FND-1', status: 'draft' }] };
      return Response.json(finding, { status: 201 });
    }
    if (path === '/voc-cluster-suggestions') return Response.json({ available: true, items: [] });
    if (path === `/voc-clusters/${CLUSTER}`) return Response.json(row);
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
const tab = (name: RegExp) => screen.getByRole('tab', { name });
const outcome = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: /^요청 결과/ });
const write = (value: string) => fireEvent.change(outcome()!, { target: { value } });
const focusParam = () => new URLSearchParams(window.location.search).get('focus');
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
const reread = async () => { await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc-clusters'] })); await settle(); };
const linkFinding = () => { row = { ...row, linked_findings: [{ id: FINDING, display_id: 'FND-1', status: 'draft' }] }; };

/** The sidebar's Scope picker writes the same page key. */
function ScopePicker() {
  const { setPage } = usePlatform();
  return <button onClick={() => setPage({ managedSystem: OTHER_SYSTEM }, { replace: true })}>다른 시스템</button>;
}

async function openRow({ search = '', tabName, text }: { search?: string; tabName: RegExp; text: string }) {
  mountAt(`/flow/clusters?focus=${CLUSTER}${search}`, { leaveGuard: true, extra: <ScopePicker /> });
  const request = await screen.findByRole('button', { name: /Task 요청/ }, LAZY_MOUNT_WAIT);
  await userEvent.click(tab(tabName));
  await userEvent.click(request);
  if (text) write(text);
}

async function createFinding() {
  await userEvent.click(screen.getByTestId('cluster-create-finding-button'));
  await userEvent.click(await screen.findByTestId('create-finding-from-cluster-submit'));
}

it('a Finding created in the detail takes the row out of «Finding 없음»: it asks once, and «계속 작성» keeps the detail and the text', async () => {
  await openRow({ tabName: /^Finding 없음/, text: TEXT });
  await createFinding();
  await waitFor(() => expect(asking()).not.toBeNull());
  await answer('계속 작성');
  await settle();
  expect(asking()).toBeNull();
  expect(focusParam()).toBe(CLUSTER);
  expect(outcome()?.value).toBe(TEXT);

  // Writing on, reading the list again and changing the detail again bring no second question.
  write(`${TEXT} 더`);
  await reread();
  row = { ...row, title: '다른 제목' };
  await reread();
  expect(asking()).toBeNull();
  expect(focusParam()).toBe(CLUSTER);
  expect(outcome()?.value).toBe(`${TEXT} 더`);
});

it('«버리기» closes the detail and adds no history entry', async () => {
  await openRow({ tabName: /^Finding 없음/, text: TEXT });
  const entries = window.history.length;
  linkFinding();
  await reread();
  expect(asking()).not.toBeNull();
  await answer('버리기');
  await waitFor(() => expect(focusParam()).toBeNull());
  await settle();
  expect(asking()).toBeNull();
  expect(outcome()).toBeNull();
  expect(window.history.length).toBe(entries);
});

it('without written text it closes at once and adds no history entry', async () => {
  await openRow({ tabName: /^Finding 없음/, text: '' });
  const entries = window.history.length;
  linkFinding();
  await reread();
  await waitFor(() => expect(focusParam()).toBeNull());
  expect(asking()).toBeNull();
  expect(window.history.length).toBe(entries);
});

it('a row that came back to the list and leaves it again asks again', async () => {
  await openRow({ tabName: /^Finding 없음/, text: TEXT });
  linkFinding();
  await reread();
  await answer('계속 작성');
  row = { ...row, linked_findings: [] };
  await reread();
  expect(asking()).toBeNull();
  linkFinding();
  await reread();
  expect(asking()).not.toBeNull();
});

it.each([
  ['the tab', '', /^확정/],
  ['the system', `&managedSystem=${OTHER_SYSTEM}`, /^전체/],
])('a list read late that does not hold the row (%s) asks before it closes the detail', async (_name, search, tabName) => {
  let open = () => {};
  listGate = new Promise(resolve => { open = resolve; });
  await openRow({ search, tabName, text: TEXT });
  expect(asking()).toBeNull();
  open();
  await waitFor(() => expect(asking()).not.toBeNull());
  await answer('계속 작성');
  await reread();
  // A row the list does not hold is judged by the read of its detail, which runs again too.
  row = { ...row, title: '다른 제목' };
  await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc-cluster'] }));
  await settle();
  expect(asking()).toBeNull();
  expect(focusParam()).toBe(CLUSTER);
  expect(outcome()?.value).toBe(TEXT);
});

it('a refused list closes the detail without a question', async () => {
  await openRow({ tabName: /^전체/, text: TEXT });
  listDenied = true;
  await reread();
  await waitFor(() => expect(focusParam()).toBeNull());
  expect(asking()).toBeNull();
});

it('a Scope change that leaves the row out is not held', async () => {
  await openRow({ search: `&managedSystem=${SYSTEM}`, tabName: /^전체/, text: TEXT });
  await userEvent.click(screen.getByRole('button', { name: '다른 시스템' }));
  await waitFor(() => expect(focusParam()).toBeNull());
  expect(asking()).toBeNull();
});

it('while the list is not read, a tab that keeps the open row does not ask, and one that hides it does', async () => {
  listGate = new Promise(() => {});
  await openRow({ tabName: /^전체/, text: TEXT });
  await userEvent.click(tab(/^Finding 없음/));
  expect(asking()).toBeNull();
  expect(tab(/^Finding 없음/).getAttribute('aria-selected')).toBe('true');
  expect(outcome()?.value).toBe(TEXT);
  await userEvent.click(tab(/^확정/));
  expect(asking()).not.toBeNull();
});
