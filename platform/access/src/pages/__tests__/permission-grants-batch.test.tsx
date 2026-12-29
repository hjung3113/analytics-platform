import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT, resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useToastsForTest } from '@ap/kernel/testing';
import { mountAt, registry, warmPages } from '../../test-support';
import FeaturePermissionGrants from '../FeaturePermissionGrants';

const actor = '22222222-2222-4222-8222-222222222222';
const createdAt = '2026-11-27T00:00:00.000Z';
const grants = ['voc.read', 'voc.triage', 'finding.manage', 'workspace.read'].map((capability, index) => ({
  id: `11111111-1111-4111-8111-11111111111${index}`, actor_id: actor, capability,
  managed_system_id: null, granted_by_actor_id: actor, granted_at: createdAt, expires_at: null,
}));

beforeAll(warmPages, 60_000);
afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('revokes three checked grants with one reason on the normal route', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  resetFeatureSessionForTests();
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const remaining = new Set(grants.map(row => row.id));
  const writes: { id: string; reason: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
    if (pathname.endsWith('/permissions/grants')) return Response.json({ items: grants.filter(row => remaining.has(row.id)) });
    const revoke = pathname.match(/\/permissions\/grants\/([^/]+)\/revoke$/);
    if (init?.method === 'POST' && revoke?.[1]) {
      const id = revoke[1];
      writes.push({ id, reason: JSON.parse(String(init.body)).reason });
      remaining.delete(id);
      return Response.json({ id, revoked_at: createdAt });
    }
    return Response.json({ items: [] });
  }));

  const user = userEvent.setup();
  mountAt('/operations/permission-grants');
  const list = within(await screen.findByTestId('permission-grants-list', undefined, LAZY_MOUNT_WAIT));
  const boxes = await list.findAllByRole('checkbox', undefined, LAZY_MOUNT_WAIT);
  const [first, , third] = boxes;
  if (!first || !third) throw new Error('Three grants are required for this test.');
  await user.click(first);
  fireEvent.click(third, { shiftKey: true });
  const revoke = screen.getByRole('button', { name: '3개 권한 회수' });
  expect(revoke.textContent).toBe('3개 권한 회수');
  expect(revoke.classList.contains('bg-accent-danger')).toBe(true);
  await user.type(screen.getByRole('textbox', { name: '사유' }), '업무 변경');
  await user.click(revoke);
  expect(await list.findByText('3개 완료 · 0개 실패')).toBeTruthy();
  expect(writes).toHaveLength(3);
  expect(new Set(writes.map(write => write.id)).size).toBe(3);
  expect(writes.every(write => write.reason === '업무 변경')).toBe(true);
  expect(list.getAllByRole('checkbox')).toHaveLength(1);
});

it('puts results before the grant table and keeps the failed grant ready to retry', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  resetFeatureSessionForTests();
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const remaining = new Set(grants.map(row => row.id));
  const failedId = grants[1]!.id;
  const writes: { id: string; reason: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
    if (pathname.endsWith('/permissions/grants')) return Response.json({ items: grants.filter(row => remaining.has(row.id)) });
    const id = pathname.match(/\/permissions\/grants\/([^/]+)\/revoke$/)?.[1];
    if (init?.method === 'POST' && id) {
      const refuseOnce = id === failedId && !writes.some(write => write.id === id);
      writes.push({ id, reason: JSON.parse(String(init.body)).reason });
      if (refuseOnce) return Response.json({}, { status: 503 });
      remaining.delete(id);
      return Response.json({ id, revoked_at: createdAt });
    }
    return Response.json({ items: [] });
  }));

  const user = userEvent.setup();
  mountAt('/operations/permission-grants?variant=a');
  const list = within(await screen.findByTestId('permission-grants-list', undefined, LAZY_MOUNT_WAIT));
  const [first, , third] = await list.findAllByRole('checkbox', undefined, LAZY_MOUNT_WAIT);
  if (!first || !third) throw new Error('Three grants are required for this test.');
  const table = list.getByRole('table');
  const checkboxColumn = table.querySelector('colgroup > col');
  const header = list.getByRole('columnheader', { name: '대상 · 권한' });
  const row = first.closest('tr');
  await user.click(first);
  fireEvent.click(third, { shiftKey: true });
  const reason = screen.getByRole<HTMLInputElement>('textbox', { name: '사유' });
  const revoke = screen.getByRole<HTMLButtonElement>('button', { name: '3개 권한 회수' });
  expect(list.getByRole('columnheader', { name: '대상 · 권한' })).toBe(header);
  expect(within(header).getByText('대상 · 권한').classList.contains('sr-only')).toBe(true);
  const selectionHeader = list.getByRole('columnheader', { name: '행 선택' });
  expect(within(selectionHeader).getByText('행 선택').classList.contains('sr-only')).toBe(true);
  expect(first.closest('tr')).toBe(row);
  expect(table.classList.contains('table-fixed')).toBe(true);
  expect(checkboxColumn?.classList.contains('w-12')).toBe(true);
  expect(table.querySelector('colgroup > col')).toBe(checkboxColumn);
  expect(table.contains(revoke)).toBe(false);
  expect(revoke.disabled).toBe(false);
  await user.click(revoke);
  expect(document.activeElement).toBe(reason);
  expect(screen.getByText('사유를 입력해 주세요.').getAttribute('aria-live')).toBe('polite');
  expect(writes).toEqual([]);
  await user.type(reason, '분기 점검');
  await user.click(revoke);

  const results = await list.findByText('2개 완료 · 1개 실패');
  expect(table.contains(results)).toBe(false);
  expect(results.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(list.getAllByRole('checkbox', { checked: true })).toHaveLength(1);
  expect(list.getByRole('listitem').textContent).toMatch(/VOC 분류.*저장됐는지 확인하지 못했습니다\. 결과를 확인해 주세요\./);
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: '사유' }).value).toBe('분기 점검');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '1개 권한 회수' }).disabled).toBe(false);
  await user.click(list.getByRole('button', { name: '실패한 행만 다시 시도' }));
  expect(await list.findByText('3개 완료 · 0개 실패')).toBeTruthy();
  expect(writes.slice(3)).toEqual([{ id: failedId, reason: '분기 점검' }]);
});

type GrantFixture = Omit<(typeof grants)[number], 'expires_at' | 'managed_system_id'> & {
  expires_at: string | null;
  managed_system_id: string | null;
  scope_kind?: 'site' | 'space';
  scope_site?: string;
  scope_space?: string;
  in_declarations?: boolean;
};

async function mountBatch(
  rows: readonly GrantFixture[],
  revoke: (id: string, key: string | null) => Response | Promise<Response>,
  denies: readonly object[] = [],
  mount: (url: string) => ReturnType<typeof mountAt> = mountAt,
) {
  vi.stubGlobal('localStorage', memoryStorage());
  resetFeatureSessionForTests();
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const remaining = new Set(rows.map(row => row.id));
  const writes: { id: string; key: string | null; reason: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
    if (pathname.endsWith('/permissions/grants')) return Response.json({ items: rows.filter(row => remaining.has(row.id)) });
    if (pathname.endsWith('/permissions/denies')) return Response.json({ items: denies });
    const id = pathname.match(/\/permissions\/grants\/([^/]+)\/revoke$/)?.[1];
    if (init?.method === 'POST' && id) {
      const key = new Headers(init.headers).get('Idempotency-Key');
      writes.push({ id, key, reason: JSON.parse(String(init.body)).reason });
      const response = await revoke(id, key);
      if (response.ok) remaining.delete(id);
      return response;
    }
    return Response.json({ items: [] });
  }));

  const mounted = mount('/operations/permission-grants');
  const list = within(await screen.findByTestId('permission-grants-list', undefined, LAZY_MOUNT_WAIT));
  const boxes = await list.findAllByRole('checkbox', undefined, LAZY_MOUNT_WAIT);
  function start(...indices: number[]) {
    for (const index of indices) fireEvent.click(boxes[index]!);
    fireEvent.change(screen.getByRole('textbox', { name: '사유' }), { target: { value: '접근 검토' } });
    fireEvent.click(screen.getByRole('button', { name: `${indices.length}개 권한 회수` }));
  }
  return { ...mounted, start, boxes, writes, list, remaining };
}

const revokeSuccess = (id: string) => Response.json({ id, revoked_at: createdAt });

function openDenies() {
  act(() => {
    // Browser history can change the tab while selection has replaced the triggers.
    window.history.pushState(null, '', '/operations/permission-grants?tab=denies');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

it('replaces the tabs only while selected and keeps the same list row', async () => {
  const { boxes, list } = await mountBatch(grants, revokeSuccess);
  const user = userEvent.setup();
  const first = boxes[0]!;
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  await user.click(first);
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.getByRole('button', { name: '1개 권한 회수' })).toBeTruthy();
  expect(list.getAllByRole('checkbox')[0]).toBe(first);
  await user.click(first);
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: '1개 권한 회수' })).toBeNull();
});

it('keeps the selectable grants and the denies on one card (#4694)', async () => {
  // A card has no role, so its own shadow marks it.
  const card = (element: HTMLElement) => element.closest('.elevation-panel');
  const { boxes, list } = await mountBatch(grants, revokeSuccess, [{
    id: '33333333-3333-4333-8333-333333333333', actor_id: actor, capability: 'voc.read', managed_system_id: null,
    reason: '검토', created_by_actor_id: actor, created_at: createdAt,
  }]);
  const shared = card(list.getByRole('table'));
  expect(shared).not.toBeNull();
  await userEvent.click(boxes[0]!);
  fireEvent.click(boxes[2]!, { shiftKey: true });
  expect(within(shared as HTMLElement).getAllByRole('checkbox', { checked: true })).toHaveLength(3);
  openDenies();
  await waitFor(() => expect(list.queryByRole('checkbox')).toBeNull());
  expect(card(await list.findByRole('button', { name: /VOC 조회/ }))).toBe(shared);
});

it('uses the English revoke label with a long reason and the detail open', async () => {
  const { boxes, list } = await mountBatch(grants, revokeSuccess, [], url => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    return mountAt(url);
  });
  fireEvent.click(list.getByRole('button', { name: /View VOC/ }));
  await screen.findByRole('dialog', { name: /View VOC/ });
  fireEvent.click(boxes[0]!);
  fireEvent.click(boxes[1]!);
  const value = 'Review access. '.repeat(120);
  const reason = screen.getByRole<HTMLInputElement>('textbox', { name: 'Reason' });
  fireEvent.change(reason, { target: { value } });
  expect(reason.value).toBe(value);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Revoke 2 grants' }).disabled).toBe(false);
  expect(screen.getByRole('columnheader', { name: 'Select row' })).toBeTruthy();
  expect(screen.getByRole('columnheader', { name: 'Recipient · Permission' })).toBeTruthy();
  expect(boxes[0]!.getAttribute('aria-label')).toMatch(/^Select /);
  for (const el of document.body.querySelectorAll('*')) {
    const text = [...el.childNodes].filter(node => node instanceof Text).map(node => node.textContent).join('');
    expect(text).not.toMatch(/[\uAC00-\uD7A3\u3131-\u318E]/);
    for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) {
      // FeatureBridgeTestHost (`@ap/feature-bridge/testing`) mounts a test slot aside with `aria-label="상세 패널"`;
      // the real shell localizes it via `@ap/sdk/shell` `detailPanel`.
      if (attr === 'aria-label' && el.tagName === 'ASIDE' && el.getAttribute(attr) === '상세 패널') continue;
      expect(el.getAttribute(attr) ?? '').not.toMatch(/[\uAC00-\uD7A3\u3131-\u318E]/);
    }
  }
});

it('returns focus to a previously selected row when clearing selection', async () => {
  const { boxes } = await mountBatch(grants, revokeSuccess);
  const user = userEvent.setup();
  const selected = boxes[1]!;
  await user.click(selected);
  await user.click(screen.getByRole('button', { name: '선택 해제' }));
  expect(document.activeElement).toBe(selected);
  expect(selected.getAttribute('aria-checked')).toBe('false');
});

it('moves focus to retry when a revoke fails', async () => {
  const { boxes, list } = await mountBatch(grants, () => Response.json({}, { status: 503 }));
  const user = userEvent.setup();
  await user.click(boxes[0]!);
  await user.type(screen.getByRole('textbox', { name: '사유' }), '접근 검토');
  await user.click(screen.getByRole('button', { name: '1개 권한 회수' }));
  const retry = await list.findByRole('button', { name: '실패한 행만 다시 시도' });
  expect(document.activeElement).toBe(retry);
});

it('clears the selection bar on a history-driven tab change', async () => {
  const { start, list } = await mountBatch(grants, () => { throw new TypeError('connection closed'); });
  start(0);
  await list.findByText('0개 완료 · 1개 실패');
  expect(screen.getByRole('button', { name: '1개 권한 회수' })).toBeTruthy();
  expect(screen.queryByRole('tab')).toBeNull();
  openDenies();
  await screen.findByRole('tab', { name: /차단/, selected: true });
  expect(screen.queryByRole('button', { name: '1개 권한 회수' })).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(list.queryByText('0개 완료 · 1개 실패')).toBeNull();
  fireEvent.keyDown(screen.getByRole('tab', { selected: false }), { key: 'Enter' });
  await screen.findAllByRole('checkbox');
  expect(screen.queryByRole('checkbox', { checked: true })).toBeNull();
});


function RevokeNotices() {
  const toasts = useToastsForTest();
  return <ul aria-label="회수 알림">{toasts.map(toast => <li key={toast.id}>{toast.text} {toast.detail}</li>)}</ul>;
}

it('locks both row checkbox gestures during a delayed revoke and sends only the pressed selection', async () => {
  const [first, second, third] = grants;
  let release!: (response: Response) => void;
  const held = new Promise<Response>(resolve => { release = resolve; });
  const { start, boxes, writes, list } = await mountBatch(grants, id => id === first!.id ? held : revokeSuccess(id));

  start(0, 1);
  await waitFor(() => expect(writes.map(write => write.id)).toEqual([first!.id]));
  try {
    fireEvent.click(boxes[1]!);
    fireEvent.click(boxes[2]!, { shiftKey: true });
    expect(screen.getByText('처리 중')).toBeTruthy();
    expect(boxes.map(box => box.getAttribute('aria-checked'))).toEqual(['true', 'true', 'false', 'false']);
    expect(boxes.every(box => box.hasAttribute('disabled'))).toBe(true);
  } finally {
    release(revokeSuccess(first!.id));
  }
  await list.findByText('2개 완료 · 0개 실패');
  expect(writes.map(write => write.id)).toEqual([first!.id, second!.id]);
  expect(writes.some(write => write.id === third!.id)).toBe(false);
});

it('confirms a sent grant by the original key after a lost response and a list refresh', async () => {
  const [first, second] = grants;
  let recordedKey: string | null = null;
  const { start, writes, list, remaining } = await mountBatch(grants, (id, key) => {
    if (id === first!.id && recordedKey === null) {
      recordedKey = key;
      remaining.delete(id);
      throw new TypeError('connection closed after commit');
    }
    if (id === first!.id && key !== recordedKey) return Response.json({}, { status: 409 });
    return revokeSuccess(id);
  });

  start(0, 1);
  await list.findByText('1개 완료 · 1개 실패');
  expect(list.queryByRole('checkbox', { name: /VOC 조회/ })).toBeNull();
  expect(list.getByRole('listitem').textContent).toMatch(/VOC 조회/);
  const retry = list.getByRole<HTMLButtonElement>('button', { name: '실패한 행만 다시 시도' });
  expect(retry.disabled).toBe(false);
  fireEvent.click(retry);
  await list.findByText('2개 완료 · 0개 실패');
  expect(recordedKey).toEqual(expect.any(String));
  expect(writes).toEqual([
    { id: first!.id, key: recordedKey, reason: '접근 검토' },
    { id: second!.id, key: expect.any(String), reason: '접근 검토' },
    { id: first!.id, key: recordedKey, reason: '접근 검토' },
  ]);
});

it('drops a selected grant that disappears before its first request', async () => {
  const [first, second] = grants;
  const { start, writes, list, remaining } = await mountBatch(grants, id => {
    remaining.delete(second!.id);
    return revokeSuccess(id);
  });
  start(0, 1);
  expect(screen.getByRole('group', { name: '2개 선택' })).toBeTruthy();
  await list.findByText('1개 완료 · 0개 실패');
  expect(writes.map(write => write.id)).toEqual([first!.id]);
  expect(screen.queryByRole('group', { name: /개 선택/ })).toBeNull();
  expect(list.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();
});

it('rechecks a displayed grant that expires before its turn', async () => {
  const deadline = new Date(Date.now() + 60_000);
  const rows = grants.map((row, index) => index === 1 ? { ...row, expires_at: deadline.toISOString() } : row);
  const { start, writes, list } = await mountBatch(rows, id => {
    vi.spyOn(Date, 'now').mockReturnValue(deadline.getTime() + 1);
    return revokeSuccess(id);
  });
  try {
    start(0, 1);
    await list.findByText('1개 완료 · 1개 실패');
    expect(list.getByRole('listitem').textContent).toMatch(/활성 상태/);
    expect(writes.map(write => write.id)).toEqual([rows[0]!.id]);
  } finally {
    vi.restoreAllMocks();
  }
});

it('names selection, details and failures by the displayed Scope', async () => {
  const rows = [
    { ...grants[0]!, scope_kind: 'site', scope_site: 'FAB-A' },
    { ...grants[1]!, capability: 'voc.read', scope_kind: 'site', scope_site: 'FAB-B' },
  ] satisfies GrantFixture[];
  const { start, list } = await mountBatch(rows, () => Response.json({}, { status: 503 }));
  for (const site of ['FAB-A', 'FAB-B']) {
    const label = new RegExp(`VOC 조회.*Site ${site} 전체`);
    expect(list.getByRole('checkbox', { name: label })).toBeTruthy();
    expect(list.getByRole('button', { name: label })).toBeTruthy();
  }
  expect(list.queryByRole('button', { name: /voc\.read/ })).toBeNull();
  start(0, 1);
  await list.findByText('0개 완료 · 2개 실패');
  expect(list.getAllByRole('listitem').map(item => item.textContent)).toEqual([
    expect.stringMatching(/VOC 조회.*FAB-A/), expect.stringMatching(/VOC 조회.*FAB-B/),
  ]);
});

it('keeps undeclared capability IDs out of grant and deny control names', async () => {
  const hidden = 'ext.stale.capability';
  const undeclared = { capability: hidden, in_declarations: false };
  const rows = [{ ...grants[2]!, ...undeclared }];
  const denies = [{
    id: grants[3]!.id, actor_id: actor, ...undeclared, managed_system_id: null,
    reason: '계정 검토', created_by_actor_id: actor, created_at: createdAt,
  }];
  const { start, list } = await mountBatch(rows, () => Response.json({}, { status: 503 }), denies);
  expect(list.getByRole('checkbox', { name: /권한.*선택/ })).toBeTruthy();
  expect(list.getByRole('button', { name: /권한.*선언에 없음/ })).toBeTruthy();
  expect(list.queryByRole('checkbox', { name: /ext\.stale\.capability/ })).toBeNull();
  expect(list.queryByRole('button', { name: /ext\.stale\.capability/ })).toBeNull();
  start(0);
  await list.findByText('0개 완료 · 1개 실패');
  expect(list.getByRole('listitem').textContent).toMatch(/권한/);
  expect(list.getByRole('listitem').textContent).not.toContain(hidden);
  openDenies();
  await list.findByRole('button', { name: /선언에 없음/ });
  expect(list.queryByRole('button', { name: /ext\.stale\.capability/ })).toBeNull();
});

it('honors revoke Retry-After and uses the same key for the resumed request', async () => {
  const limited = grants[1]!.id;
  let limitedOnce = false;
  const { start, writes, list } = await mountBatch(grants, id => {
    if (id === limited && !limitedOnce) {
      limitedOnce = true;
      return Response.json({ code: 'rate_limited.actor' }, { status: 429, headers: { 'Retry-After': '3' } });
    }
    return revokeSuccess(id);
  });
  vi.useFakeTimers();
  try {
    start(0, 1, 2);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText('3초 뒤 이어서 처리합니다')).toBeTruthy();
    expect(writes.map(write => write.id)).toEqual([grants[0]!.id, limited]);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(writes.map(write => write.id)).toEqual([grants[0]!.id, limited, limited, grants[2]!.id]);
    expect(writes[2]?.key).toBe(writes[1]?.key);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['removed', 'expired'] as const)('skips a revoke when its first response was 429 and the grant is %s during the wait', async unavailable => {
  const expiresAt = new Date(Date.now() + 60_000);
  const rows = grants.map((row, index) => index === 0 && unavailable === 'expired' ? { ...row, expires_at: expiresAt.toISOString() } : row);
  const limited = rows[0]!.id;
  const next = rows[1]!.id;
  const { start, writes, list, remaining } = await mountBatch(rows, id => {
    if (id === limited && writes.length === 1) {
      return Response.json({}, { status: 429, headers: { 'Retry-After': '3' } });
    }
    return revokeSuccess(id);
  });
  vi.useFakeTimers();
  try {
    start(0, 1);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText('남은 행 2개')).toBeTruthy();
    const cache = featureQueryClient.getMutationCache();
    const previousMutations = new Set(cache.getAll());
    if (unavailable === 'removed') {
      remaining.delete(limited);
      await act(() => featureQueryClient.refetchQueries({ queryKey: ['permission-grants', 'admin'] }));
      await act(() => vi.advanceTimersByTimeAsync(1));
    } else {
      vi.setSystemTime(expiresAt);
    }
    const waiting = list.getAllByRole('listitem').map(item => item.textContent);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(writes.map(write => write.id)).toEqual([limited, next]);
    expect(cache.getAll().filter(mutation => !previousMutations.has(mutation))).toHaveLength(1);
    if (unavailable === 'removed') {
      expect(waiting).toEqual([expect.stringMatching(/VOC 분류.*대기 중/)]);
      expect(list.getByText('1개 완료 · 0개 실패')).toBeTruthy();
      expect(list.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();
    } else {
      expect(list.getByText('1개 완료 · 1개 실패')).toBeTruthy();
      expect(list.getByRole('listitem').textContent).toMatch(/활성 상태/);
    }
  } finally {
    vi.useRealTimers();
  }
});

it('replays the original key after a lost revoke response and a 429 even if the grant leaves the list', async () => {
  const lost = grants[0]!.id;
  let calls = 0;
  const { start, writes, remaining, list } = await mountBatch(grants, id => {
    calls++;
    if (calls === 1) throw new TypeError('connection closed after commit');
    if (calls === 2) return Response.json({}, { status: 429, headers: { 'Retry-After': '3' } });
    return revokeSuccess(id);
  });
  start(0);
  await list.findByText('0개 완료 · 1개 실패');
  vi.useFakeTimers();
  try {
    fireEvent.click(list.getByRole('button', { name: '실패한 행만 다시 시도' }));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText('남은 행 1개')).toBeTruthy();
    remaining.delete(lost);
    await act(() => featureQueryClient.refetchQueries({ queryKey: ['permission-grants', 'admin'] }));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText('0개 선택')).toBeTruthy();
    expect(screen.getByText('남은 행 1개')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(writes[0]?.key).toEqual(expect.any(String));
    expect(writes).toEqual([writes[0], writes[0], writes[0]]);
    expect(list.getByText('1개 완료 · 0개 실패')).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { visibility: 'vanished', stillListed: false, remainingCount: '남은 행 1개' },
  { visibility: 'still listed', stillListed: true, remainingCount: '남은 행 2개' },
])('resumes a new revoke with the right waiting rows when a lost-response grant is $visibility', async ({ stillListed, remainingCount }) => {
  const [lost, limited, completed] = grants;
  let lostKey: string | null = null;
  let limitedAttempts = 0;
  const { start, writes, list, remaining } = await mountBatch(grants, (id, key) => {
    if (id === limited!.id) {
      limitedAttempts++;
      if (limitedAttempts === 1) return Response.json({}, { status: 409 });
      if (limitedAttempts === 2) return Response.json({}, { status: 429, headers: { 'Retry-After': '3' } });
    }
    if (id === lost!.id) {
      if (lostKey === null) {
        lostKey = key;
        if (!stillListed) remaining.delete(id);
        throw new TypeError('connection closed after commit');
      }
      if (key !== lostKey) return Response.json({}, { status: 409 });
    }
    return revokeSuccess(id);
  });

  start(1, 0, 2);
  await list.findByText('1개 완료 · 2개 실패');
  expect(writes.map(write => write.id)).toEqual([limited!.id, lost!.id, completed!.id]);
  expect(lostKey).toEqual(expect.any(String));
  const revoke = screen.getByRole('button', { name: `${stillListed ? 2 : 1}개 권한 회수` });
  vi.useFakeTimers();
  try {
    fireEvent.click(revoke);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText('3초 뒤 이어서 처리합니다')).toBeTruthy();
    const waiting = list.getAllByRole('listitem').filter(item => item.textContent?.endsWith(' · 대기 중'));
    expect(waiting.map(item => item.textContent)).toEqual([
      expect.stringMatching(/VOC 분류.*대기 중/),
      ...(stillListed ? [expect.stringMatching(/VOC 조회.*대기 중/)] : []),
    ]);
    expect(screen.getByText(remainingCount)).toBeTruthy();
    expect(writes.slice(3)).toEqual([{ id: limited!.id, key: expect.any(String), reason: '접근 검토' }]);

    await act(() => vi.advanceTimersByTimeAsync(3000));
    const confirmation = { id: lost!.id, key: lostKey, reason: '접근 검토' };
    expect(writes.slice(4)).toEqual([writes[3], ...(stillListed ? [confirmation] : [])]);
    if (!stillListed) {
      fireEvent.click(list.getByRole('button', { name: '실패한 행만 다시 시도' }));
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(writes.slice(5)).toEqual([confirmation]);
    }
  } finally {
    vi.useRealTimers();
  }
});

it('confirms a listed grant with its original request after editing the batch reason', async () => {
  const [lost, fresh] = grants;
  let originalKey: string | null | undefined;
  const { start, boxes, writes, list } = await mountBatch(grants, (id, key) => {
    if (id === lost!.id && originalKey === undefined) {
      originalKey = key;
      throw new TypeError('connection closed after commit');
    }
    if (id === lost!.id && key !== originalKey) return Response.json({}, { status: 409 });
    return revokeSuccess(id);
  });

  start(0);
  await list.findByText('0개 완료 · 1개 실패');
  expect(originalKey).toEqual(expect.any(String));
  fireEvent.click(boxes[1]!);
  fireEvent.change(screen.getByRole('textbox', { name: '사유' }), { target: { value: '새 접근 검토' } });
  fireEvent.click(screen.getByRole('button', { name: '2개 권한 회수' }));

  await waitFor(() => expect(writes).toHaveLength(3));
  expect(writes.slice(1)).toEqual([
    { id: lost!.id, key: originalKey, reason: '접근 검토' },
    { id: fresh!.id, key: expect.any(String), reason: '새 접근 검토' },
  ]);
  expect(writes[2]?.key).not.toBe(originalKey);
  expect(await list.findByText('2개 완료 · 0개 실패')).toBeTruthy();
});

it('drops a grant removed while its revoke is paused before HTTP, without offering confirmation', async () => {
  const { start, writes, list, remaining } = await mountBatch(grants, revokeSuccess);
  const dropped = grants[0]!;
  window.dispatchEvent(new Event('offline'));
  try {
    start(0);
    await act(async () => {});
    expect(screen.getByText('처리 중')).toBeTruthy();
    expect(writes).toEqual([]);
    remaining.delete(dropped.id);
    act(() => {
      featureQueryClient.setQueryData<GrantFixture[]>(['permission-grants', 'admin'],
        current => current?.filter(row => row.id !== dropped.id));
    });
    await waitFor(() => expect(list.queryByRole('checkbox', { name: /VOC 조회/ })).toBeNull());
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(screen.queryByText('처리 중')).toBeNull());
    const retry = list.queryByRole('button', { name: '실패한 행만 다시 시도' });
    if (retry) {
      fireEvent.click(retry);
      await act(async () => {});
    }
    expect(writes).toEqual([]);
    expect(list.getByText('0개 완료 · 0개 실패')).toBeTruthy();
    expect(list.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();
    expect(list.queryByRole('listitem')).toBeNull();
    expect(screen.queryByRole('button', { name: '선택 해제' })).toBeNull();
  } finally {
    window.dispatchEvent(new Event('online'));
  }
});

it('counts the selected grants still listed and shows the pending count during a revoke wait', async () => {
  const { start, writes, list, remaining } = await mountBatch(grants, id => id === grants[1]!.id
    ? Response.json({}, { status: 429, headers: { 'Retry-After': '3' } })
    : revokeSuccess(id));
  vi.useFakeTimers();
  try {
    start(0, 1, 2);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(list.getAllByRole('checkbox', { checked: true })).toHaveLength(2);
    expect(screen.getByText('2개 선택')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '2개 권한 회수' }).disabled).toBe(true);
    expect(screen.getByText('남은 행 2개')).toBeTruthy();
    expect(list.getByText('1개 완료 · 0개 실패')).toBeTruthy();

    remaining.delete(grants[2]!.id);
    await act(() => featureQueryClient.refetchQueries({ queryKey: ['permission-grants', 'admin'] }));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText('1개 선택')).toBeTruthy();
    expect(screen.getByText('남은 행 1개')).toBeTruthy();
    expect(list.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      expect.stringMatching(/VOC 분류.*대기 중/),
    ]);
    expect(writes.map(write => write.id)).toEqual([grants[0]!.id, grants[1]!.id]);
  } finally {
    vi.useRealTimers();
  }
});

it('preserves confirmed successes and failures when clearing selection during a revoke wait', async () => {
  const { start, writes, list } = await mountBatch(grants, id => {
    if (id === grants[1]!.id) return Response.json({}, { status: 409 });
    if (id === grants[2]!.id) return Response.json({}, { status: 429, headers: { 'Retry-After': '3' } });
    return revokeSuccess(id);
  });
  vi.useFakeTimers();
  try {
    start(0, 1, 2, 3);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText('3초 뒤 이어서 처리합니다')).toBeTruthy();
    expect(screen.getByText('3개 선택')).toBeTruthy();
    expect(screen.getByText('남은 행 2개')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
    expect(list.getByText('1개 완료 · 1개 실패')).toBeTruthy();
    expect(list.getByRole('listitem').textContent).toMatch(/VOC 분류/);
    expect(list.queryByRole('checkbox', { checked: true })).toBeNull();
    expect(screen.queryByText('3초 뒤 이어서 처리합니다')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(writes.map(write => write.id)).toEqual(grants.slice(0, 3).map(row => row.id));
  } finally {
    vi.useRealTimers();
  }
});

it('reports finalized results when leaving the grants tab during a revoke wait', async () => {
  const { start, writes, list } = await mountBatch(grants, id => {
    if (id === grants[1]!.id) return Response.json({}, { status: 409 });
    if (id === grants[2]!.id) return Response.json({}, { status: 429, headers: { 'Retry-After': '3' } });
    return revokeSuccess(id);
  }, [], url => mountAt(url, { extra: <RevokeNotices /> }));
  vi.useFakeTimers();
  try {
    start(0, 1, 2, 3);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText('3초 뒤 이어서 처리합니다')).toBeTruthy();
    openDenies();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByRole('tab', { name: /차단/, selected: true })).toBeTruthy();
    expect(screen.queryByText('3초 뒤 이어서 처리합니다')).toBeNull();
    const notice = within(screen.getByRole('list', { name: '회수 알림' })).getByRole('listitem');
    expect(notice.textContent).toMatch(/1개 완료 · 1개 실패.*VOC 분류/);
    expect(writes.map(write => write.id)).toEqual(grants.slice(0, 3).map(row => row.id));
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { slug: 'operations', displayName: '운영 콘솔' },
  { slug: 'removed-space', displayName: '알 수 없는 업무 시스템' },
])('uses a readable Space name for $slug across the grants list, detail, and batch', async ({ slug, displayName }) => {
  const rows = [{ ...grants[0]!, scope_kind: 'space', scope_space: slug }] satisfies GrantFixture[];
  let limited = false;
  const { start, list } = await mountBatch(rows, () => {
    if (limited) return Response.json({}, { status: 503 });
    limited = true;
    return Response.json({}, { status: 429, headers: { 'Retry-After': '3' } });
  });
  const label = new RegExp(displayName);
  const rawSlug = new RegExp(slug);
  expect(list.getByRole('checkbox', { name: label })).toBeTruthy();
  expect(list.queryByRole('checkbox', { name: rawSlug })).toBeNull();
  expect(list.queryByRole('button', { name: rawSlug })).toBeNull();
  fireEvent.click(list.getByRole('button', { name: label }));
  const detail = await screen.findByRole('dialog', { name: /VOC 조회/ });
  expect(screen.queryByRole('dialog', { name: rawSlug })).toBeNull();
  expect(within(detail).getByText(displayName)).toBeTruthy();
  expect(detail.textContent).not.toContain(slug);
  fireEvent.change(within(detail).getByRole('textbox', { name: /사유/ }), { target: { value: '접근 검토' } });
  fireEvent.click(within(detail).getByRole('button', { name: '권한 취소' }));
  const confirmation = await screen.findByRole('alertdialog', { name: '권한 취소 확인', description: label });
  expect(confirmation.textContent).toContain(displayName);
  expect(confirmation.textContent).not.toContain(slug);
  expect(screen.queryByRole('alertdialog', { name: rawSlug })).toBeNull();
  expect(screen.queryByRole('alertdialog', { description: rawSlug })).toBeNull();
  fireEvent.click(within(confirmation).getByRole('button', { name: '취소' }));

  vi.useFakeTimers();
  try {
    start(0);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(list.getByRole('listitem').textContent).toMatch(new RegExp(`${displayName}.*대기 중`));
    expect(list.getByRole('listitem').textContent).not.toContain(slug);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(list.getByText('0개 완료 · 1개 실패')).toBeTruthy();
    expect(list.getByRole('listitem').textContent).toContain(displayName);
    expect(list.getByRole('listitem').textContent).not.toContain(slug);
  } finally {
    vi.useRealTimers();
  }
});

it('uses the listed system label in the revoke confirmation when its name cannot be resolved', async () => {
  const systemId = '76543210-0000-4000-8000-000000000001';
  const { list } = await mountBatch([{ ...grants[0]!, managed_system_id: systemId }], revokeSuccess);
  expect(list.getByRole('checkbox', { name: /VOC 조회.*시스템.*선택/ })).toBeTruthy();
  fireEvent.click(list.getByRole('button', { name: /VOC 조회.*시스템/ }));
  const detail = within(await screen.findByRole('dialog', { name: /VOC 조회/ }));
  fireEvent.change(detail.getByRole('textbox', { name: /사유/ }), { target: { value: '접근 검토' } });
  fireEvent.click(detail.getByRole('button', { name: '권한 취소' }));
  const confirmation = await screen.findByRole('alertdialog', { name: '권한 취소 확인', description: / · 시스템/ });
  expect(screen.queryByRole('alertdialog', { description: /76543210/ })).toBeNull();
  expect(confirmation.textContent).not.toContain('76543210');
});

it('clears the revoke wait and selection when a new session replaces the administrator', async () => {
  let session = testSession(['platform:view', 'features:access', 'console:access']);
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const mount: typeof mountAt = url => {
    window.history.replaceState(null, '', url);
    return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <FeaturePermissionGrants />
      <RevokeNotices />
    </PlatformProvider></I18nProvider>);
  };
  const { start, writes, list } = await mountBatch(grants, id => id === grants[0]!.id
    ? revokeSuccess(id)
    : Response.json({}, { status: 429, headers: { 'Retry-After': '3' } }), [], mount);
  vi.useFakeTimers();
  try {
    start(0, 1);
    await act(() => vi.advanceTimersByTimeAsync(500));
    const toolbar = screen.getByRole('group', { name: /개 선택/ });
    expect(within(toolbar).getByText('3초 뒤 이어서 처리합니다')).toBeTruthy();
    act(() => {
      session = { ...session, user: { ...session.user, id: 'next-admin' } };
      for (const notify of listeners) notify();
    });
    await act(() => vi.advanceTimersByTimeAsync(3500));
    expect(writes.map(write => write.id)).toEqual(grants.slice(0, 2).map(row => row.id));
    const replacement = within(screen.getByTestId('permission-grants-list'));
    expect(replacement.getAllByRole('checkbox')).toHaveLength(grants.length - 1);
    expect(replacement.queryByRole('checkbox', { checked: true })).toBeNull();
    expect(toolbar.isConnected).toBe(false);
    expect(screen.queryByRole('group', { name: /개 선택/ })).toBeNull();
    expect(replacement.queryByRole('listitem')).toBeNull();
    expect(replacement.queryByText(/완료.*실패/)).toBeNull();
    expect(within(screen.getByRole('list', { name: '회수 알림' })).queryByRole('listitem')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('#4801 4 & 5: separates unknown rows in the leave-during-wait notice (실패 0, 미확정 1) and uses unconfirmed wording only for unknown rows', async () => {
  const { start } = await mountBatch(grants, id => {
    if (id === grants[0]!.id) return Response.json({ code: 'internal.unexpected', message: 'boom' }, { status: 503 });
    if (id === grants[1]!.id) return Response.json({}, { status: 429, headers: { 'Retry-After': '3' } });
    return revokeSuccess(id);
  }, [], url => mountAt(url, { extra: <RevokeNotices /> }));
  vi.useFakeTimers();
  try {
    start(0, 1);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText('3초 뒤 이어서 처리합니다')).toBeTruthy();
    openDenies();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    const notice = within(screen.getByRole('list', { name: '회수 알림' })).getByRole('listitem');
    expect(notice.textContent).toContain('권한 회수 · 0개 완료 · 0개 실패 · 1개 미확정');
    expect(notice.textContent).toContain('저장됐는지 확인하지 못했습니다. 결과를 확인해 주세요.');
    expect(notice.textContent).not.toContain('일시적 오류가 발생했습니다.');
  } finally {
    vi.useRealTimers();
  }
});

it('#4801 5: keeps mapped error for confirmed 4xx refusal and unconfirmed wording for 5xx in grants batch', async () => {
  const { start, list } = await mountBatch(grants, id => {
    if (id === grants[0]!.id) return Response.json({ code: 'conflict.permission_not_active', message: 'not active' }, { status: 409 });
    return Response.json({ code: 'internal.unexpected', message: 'boom' }, { status: 500 });
  });
  start(0, 1);
  await waitFor(() => expect(list.getByText('0개 완료 · 2개 실패')).toBeTruthy());
  const items = list.getAllByRole('listitem').map(item => item.textContent ?? '');
  expect(items[0]).not.toContain('저장됐는지 확인하지 못했습니다. 결과를 확인해 주세요.');
  expect(items[1]).toContain('저장됐는지 확인하지 못했습니다. 결과를 확인해 주세요.');
});

it('C4: asks before switching to the denies tab or Back/Forward over it when a kept reason survives unticking the last box, but never asks on filters', async () => {
  const { list } = await mountBatch(
    grants,
    revokeSuccess,
    [],
    url => mountAt(url, { leaveGuard: true }),
  );
  const user = userEvent.setup();

  // Visit denies then return to grants so browser history has a Kernel-stamped tab entry behind us.
  await user.click(screen.getByRole('tab', { name: /차단/ }));
  await screen.findByRole('tab', { name: /차단/, selected: true });
  await user.click(screen.getByRole('tab', { selected: false }));
  await screen.findByRole('tab', { name: /차단/, selected: false });

  // Select a grant, type a revoke reason, then untick the last checkbox so tabs return while reason is kept.
  const boxes = await list.findAllByRole('checkbox');
  await user.click(boxes[0]!);
  await user.type(screen.getByRole('textbox', { name: '사유' }), '보관된 회수 사유');
  await user.click(boxes[0]!);
  expect(screen.getAllByRole('tab')).toHaveLength(2);

  // Clicking the denies tab must ask before dropping the kept reason.
  await user.click(screen.getByRole('tab', { name: /차단/ }));
  const dialog = await screen.findByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: '계속 작성' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(screen.getByRole('tab', { name: /차단/, selected: false })).toBeTruthy();

  // Filters/searches on the grants tab that keep the bar must never ask.
  const searchBox = screen.queryByRole('searchbox');
  if (searchBox) {
    await user.type(searchBox, 'voc');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.clear(searchBox);
  }

  // Re-ticking restores the kept reason.
  await user.click(list.getAllByRole('checkbox')[0]!);
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: '사유' }).value).toBe('보관된 회수 사유');
  await user.click(list.getAllByRole('checkbox')[0]!);

  // Back/Forward over the tab change must also ask; confirming discard moves to denies.
  act(() => { window.history.back(); });
  const historyDialog = await screen.findByRole('alertdialog');
  await user.click(within(historyDialog).getByRole('button', { name: '버리기' }));
  await screen.findByRole('tab', { name: /차단/, selected: true });
});
