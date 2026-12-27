// A written Task request while the recurring VOC list is not read (#4801): the tab cannot know whether it hides the detail, so it asks.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { configureApiClient } from '@ap/feature-screens/global-screens/core';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT, resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { mountAt, warmPages } from '../../test-support';

const CLUSTER = 'c1821f1b-0000-4000-8000-00000000000a';
const SYSTEM = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const AT = '2026-07-20T00:00:00.000Z';
const TEXT = '보내지 않은 글';
const CLUSTER_ROW = {
  id: CLUSTER, workspace_id: SYSTEM, display_id: 'CLU-31', title: '묶음 CLU-31', summary: '요약', status: 'draft', primary_managed_system_id: SYSTEM, created_by: ME,
  created_at: AT, updated_at: AT, member_count: 0, members: [], linked_findings: [],
};

/** How the recurring VOC list answers. */
let clusterList: () => Response | Promise<Response>;
const readable = () => Response.json({ items: [CLUSTER_ROW] });
const failing = () => Response.json({ code: 'internal.unexpected', message: 'synthetic' }, { status: 500 });
const unanswered = () => new Promise<Response>(() => undefined);

beforeAll(warmPages, 60_000);
beforeEach(() => {
  clusterList = readable;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname.replace('/api/features', '');
    if (path === '/me') return Response.json({ actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김검토', role_level: 'admin' }, workspace_id: SYSTEM });
    if (path === '/voc-clusters') return clusterList();
    if (path === '/voc-cluster-suggestions') return Response.json({ available: true, items: [] });
    if (path === `/voc-clusters/${CLUSTER}`) return Response.json(CLUSTER_ROW);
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
const param = (key: string) => new URLSearchParams(window.location.search).get(key);
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));

async function openDraft(text: string) {
  mountAt(`/flow/clusters?focus=${CLUSTER}`);
  await userEvent.click(await screen.findByRole('button', { name: /Task 요청/ }, LAZY_MOUNT_WAIT));
  if (text) fireEvent.change(outcome()!, { target: { value: text } });
}

describe('a recurring VOC list that is not read', () => {
  it.each([['failed', failing], ['is not answered yet', unanswered]])('a tab asks when the read %s, because it may hide the detail', async (_name, answerList) => {
    clusterList = answerList;
    await openDraft(TEXT);
    await userEvent.click(tab(/^확정/));
    expect(asking()).not.toBeNull();
    await answer('계속 작성');
    await settle();
    expect(asking()).toBeNull();
    expect(selected(/^전체/)).toBe(true);
    expect(outcome()?.value).toBe(TEXT);

    await userEvent.click(tab(/^확정/));
    await answer('버리기');
    await settle();
    expect(selected(/^확정/)).toBe(true);
    // The detail stays until the list is read. Its discarded text does not, so the next tab has nothing to ask about.
    expect(outcome()?.value ?? '').toBe('');
    await userEvent.click(tab(/^Finding 없음/));
    expect(asking()).toBeNull();
    expect(selected(/^Finding 없음/)).toBe(true);
  });

  it('the text kept on «계속 작성» survives the retry that reads the list', async () => {
    clusterList = failing;
    await openDraft(TEXT);
    const retry = await screen.findByRole('button', { name: '다시 시도' }, LAZY_MOUNT_WAIT);
    await userEvent.click(tab(/^확정/));
    await answer('계속 작성');
    clusterList = readable;
    await userEvent.click(retry);
    await screen.findByTestId('cluster-list');
    await settle();
    expect(outcome()?.value).toBe(TEXT);
    expect(param('focus')).toBe(CLUSTER);
  });

  it.each([['failed', failing], ['is not answered yet', unanswered]])('an untouched draft asks nothing when the read %s', async (_name, answerList) => {
    clusterList = answerList;
    await openDraft('');
    await userEvent.click(tab(/^확정/));
    expect(asking()).toBeNull();
    expect(selected(/^확정/)).toBe(true);
  });
});
