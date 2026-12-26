// A Task request written in the recurring VOC detail (#4801): a list tab that takes the detail away asks first, and nothing else does.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { configureApiClient } from '@ap/feature-screens/global-screens/core';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT, resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { mountAt, warmPages } from '../../test-support';

const DRAFT = 'c1821f1b-0000-4000-8000-00000000000a';
const CONFIRMED = 'c1821f1b-0000-4000-8000-00000000000f';
const SYSTEM = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const AT = '2026-07-20T00:00:00.000Z';
const TEXT = '보내지 않은 글';
const cluster = (id: string, display_id: string, status: string) => ({
  id, workspace_id: SYSTEM, display_id, title: `묶음 ${display_id}`, summary: '요약', status, primary_managed_system_id: SYSTEM, created_by: ME,
  created_at: AT, updated_at: AT, member_count: 0, members: [], linked_findings: [],
});
const CLUSTERS = [cluster(DRAFT, 'CLU-31', 'draft'), cluster(CONFIRMED, 'CLU-32', 'confirmed')];

beforeAll(warmPages, 60_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname.replace('/api/features', '');
    if (path === '/me') return Response.json({ actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김검토', role_level: 'admin' }, workspace_id: SYSTEM });
    if (path === '/voc-clusters') return Response.json({ items: CLUSTERS });
    if (path === '/voc-cluster-suggestions') return Response.json({ available: true, items: [] });
    const one = CLUSTERS.find(item => path === `/voc-clusters/${item.id}`);
    if (one) return Response.json(one);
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
const selected = (name: RegExp) => tab(name).getAttribute('aria-selected') === 'true';
const outcome = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: /^요청 결과/ });
const textOf = (field: HTMLTextAreaElement | null) => field?.value;
const focusParam = () => new URLSearchParams(window.location.search).get('focus');
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));

async function openDraft(text = TEXT) {
  mountAt(`/flow/clusters?focus=${DRAFT}`);
  await userEvent.click(await screen.findByRole('button', { name: /Task 요청/ }, LAZY_MOUNT_WAIT));
  await screen.findByRole('tab', { name: /제안/ });
  if (text) fireEvent.change(outcome()!, { target: { value: text } });
}

it.each([['확정', /^확정/], ['제안', /제안/]])('the «%s» tab hides the detail: it asks, keeps everything on «계속 작성» and moves once on «버리기»', async (_name, name) => {
  await openDraft();
  const field = outcome();
  await userEvent.click(tab(name));
  expect(asking()).not.toBeNull();
  await answer('계속 작성');
  await settle();
  expect(asking()).toBeNull();
  expect(selected(/^전체/)).toBe(true);
  expect(outcome()).toBe(field);
  expect(textOf(field)).toBe(TEXT);
  expect(focusParam()).toBe(DRAFT);

  await userEvent.click(tab(name));
  const entries = window.history.length;
  await answer('버리기');
  await waitFor(() => expect(selected(name)).toBe(true));
  await waitFor(() => expect(outcome()).toBeNull());
  await settle();
  expect(asking()).toBeNull();
  expect(reloadAsks()).toBe(false);
  // A selection the tab dropped is replaced, never pushed: Back does not return to it.
  expect(window.history.length).toBe(entries);
});

it('an arrow key to the tab asks once: «계속 작성» stays and does not ask again, «버리기» moves and stays there', async () => {
  await openDraft();
  // The roving order wraps, so «제안», the last tab, is next to «전체» and no other tab is passed on the way.
  act(() => tab(/^전체/).focus());
  await userEvent.keyboard('{ArrowLeft}');
  await settle();
  expect(asking()).not.toBeNull();
  await answer('계속 작성');
  await settle();
  expect(asking()).toBeNull();
  expect(selected(/^전체/)).toBe(true);
  expect(textOf(outcome())).toBe(TEXT);

  // The focus came back to the tab that was tried; Enter tries it again.
  expect(document.activeElement).toBe(tab(/제안/));
  await userEvent.keyboard('{Enter}');
  expect(asking()).not.toBeNull();
  await answer('버리기');
  await settle();
  expect(asking()).toBeNull();
  expect(selected(/제안/)).toBe(true);
  expect(outcome()).toBeNull();
});

it('a tab that keeps the row asks nothing and keeps the text', async () => {
  await openDraft();
  await userEvent.click(tab(/^Finding 없음/));
  expect(asking()).toBeNull();
  expect(selected(/^Finding 없음/)).toBe(true);
  expect(textOf(outcome())).toBe(TEXT);
});

it('an untouched draft asks nothing', async () => {
  await openDraft('');
  await userEvent.click(tab(/^확정/));
  expect(asking()).toBeNull();
  await waitFor(() => expect(focusParam()).toBeNull());
  expect(selected(/^확정/)).toBe(true);
});
