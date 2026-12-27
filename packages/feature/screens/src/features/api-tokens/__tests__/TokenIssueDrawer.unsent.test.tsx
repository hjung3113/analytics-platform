// @vitest-environment jsdom
import type { ApiTokenItem } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureApiClient } from '../../../lib/api/client';
import { HostSeamProvider } from '../../../lib/host/host-seam';
import { resetSessionDraftsForTests } from '../../../lib/session-draft/registry';
import { ApiTokensScreen, type ApiTokenDrawerParts, type ApiTokenTableParts } from '../ApiTokensScreen';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ISSUED_VALUE = `ap_12345678_${'x'.repeat(43)}`;
const row: ApiTokenItem = {
  id: ID, kind: 'personal', name: '기존 토큰', prefix: '12345678', scopes: ['workspace.read'], expiresAt: null, lastUsedAt: null, lastUsedIp: null,
  revokedAt: null, createdAt: '2026-10-01T00:00:00Z', createdBy: ACTOR, actorId: ACTOR, unusedWarning: false,
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const QUESTION = { name: '작성 중인 내용을 버릴까요?' };
const asking = () => screen.queryByRole('alertdialog', QUESTION);
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

function Table(parts: ApiTokenTableParts) {
  return <table aria-label="토큰 목록"><tbody>{parts.rows.map(r => <tr key={r.id}>{parts.columns.map(c => <td key={c.id}>{c.cell(r)}</td>)}</tr>)}</tbody></table>;
}
function Drawer(parts: ApiTokenDrawerParts) {
  return <section role="dialog" aria-label={String(parts.title)}><button type="button" onClick={parts.requestClose}>닫기</button>{parts.body}{parts.footer}</section>;
}

let postStatus = 201;
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={{ canLink: () => false, Link: ({ children }) => <span>{children}</span>, notifyError: vi.fn(), notifySuccess: vi.fn(), useSearch: () => ({}), useNavigate: () => () => undefined }}>
        <ApiTokensScreen service={false} canManageService renderTable={Table} renderDrawer={Drawer} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
}

async function openIssue() {
  const user = userEvent.setup();
  await screen.findByRole('table');
  await user.click(screen.getByRole('button', { name: '토큰 발급' }));
  return user;
}

beforeEach(() => {
  postStatus = 201;
  sessionStorage.clear();
  resetSessionDraftsForTests();
  configureApiClient({ basePath: '/api/features' });
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return postStatus === 201
        ? json({ token: ISSUED_VALUE, item: row }, 201)
        : json({ error: { code: 'internal.unexpected', message: 'failed' } }, postStatus);
    }
    return json({ items: [row], nextCursor: null });
  }));
});

afterEach(() => {
  cleanup();
  configureApiClient({ basePath: '' });
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('TokenIssueDrawer unsent text (#4801)', () => {
  it('asks on cancel, close and reload when name or expiry was changed, keeps on 계속 작성, discards once on 버리기', async () => {
    mount();
    const user = await openIssue();
    await user.type(screen.getByLabelText('토큰 이름'), '배치 토큰');

    expect(reloadAsks()).toBe(true);

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    expect(asking()).toBeVisible();
    await user.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(asking()).toBeNull());
    expect(screen.getByLabelText('토큰 이름')).toHaveValue('배치 토큰');

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '닫기' }));
    expect(asking()).toBeVisible();
    await user.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it('asks when only expiry choice changed', async () => {
    mount();
    const user = await openIssue();
    await user.click(screen.getByRole('radio', { name: '30일' }));
    expect(reloadAsks()).toBe(true);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    expect(asking()).toBeVisible();
  });

  it('does not ask when nothing was typed or changed', async () => {
    mount();
    const user = await openIssue();
    expect(reloadAsks()).toBe(false);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    expect(asking()).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not ask the unsent-text question after issue succeeds and one-time value is shown', async () => {
    mount();
    const user = await openIssue();
    await user.type(screen.getByLabelText('토큰 이름'), '발급 완료 토큰');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    await screen.findByRole('button', { name: '완료 · 토큰 값 닫기' });
    expect(reloadAsks()).toBe(false);
    expect(asking()).toBeNull();
  });

  it('keeps typed values and still asks after a passing failure', async () => {
    postStatus = 500;
    mount();
    const user = await openIssue();
    await user.type(screen.getByLabelText('토큰 이름'), '실패한 토큰');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('토큰 이름')).toHaveValue('실패한 토큰');
    expect(reloadAsks()).toBe(true);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    expect(asking()).toBeVisible();
  });
});
