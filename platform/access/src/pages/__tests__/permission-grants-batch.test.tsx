import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT, resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { memoryStorage } from '@ap/kernel/testing';
import { mountAt, warmPages } from '../../test-support';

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
  const revoke = list.getByRole('button', { name: '3개 권한 회수' });
  expect(revoke.textContent).toBe('3개 권한 회수');
  expect(revoke.classList.contains('bg-accent-danger')).toBe(true);
  await user.type(list.getByRole('textbox', { name: /사유/ }), '업무 변경');
  await user.click(revoke);
  expect(await list.findByText('3개 완료 · 0개 실패')).toBeTruthy();
  expect(writes).toHaveLength(3);
  expect(new Set(writes.map(write => write.id)).size).toBe(3);
  expect(writes.every(write => write.reason === '업무 변경')).toBe(true);
  expect(list.getAllByRole('checkbox')).toHaveLength(1);
});

it('keeps the action bar in the header and the failed grant ready to retry', async () => {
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
  const header = list.getByRole('columnheader', { name: '대상 · 권한' }).closest('tr');
  const row = first.closest('tr');
  await user.click(first);
  fireEvent.click(third, { shiftKey: true });
  const reason = list.getByRole<HTMLInputElement>('textbox', { name: /사유/ });
  const revoke = list.getByRole<HTMLButtonElement>('button', { name: '3개 권한 회수' });
  expect(list.queryByRole('columnheader', { name: '대상 · 권한' })).toBeNull();
  expect(first.closest('tr')).toBe(row);
  expect(table.classList.contains('table-fixed')).toBe(true);
  expect(checkboxColumn?.classList.contains('w-12')).toBe(true);
  expect(table.querySelector('colgroup > col')).toBe(checkboxColumn);
  expect(header?.className).toBe('h-20');
  expect(revoke.closest('tr')?.className).toBe(header?.className);
  expect(revoke.disabled).toBe(false);
  await user.click(revoke);
  expect(document.activeElement).toBe(reason);
  expect(list.getByText('사유를 입력해 주세요.').getAttribute('aria-live')).toBe('polite');
  expect(writes).toEqual([]);
  await user.type(reason, '분기 점검');
  await user.click(revoke);

  expect(await list.findByText('2개 완료 · 1개 실패')).toBeTruthy();
  expect(list.getAllByRole('checkbox', { checked: true })).toHaveLength(1);
  expect(list.getByRole('listitem').textContent).toMatch(/VOC 분류.*일시적 오류/);
  expect(reason.value).toBe('분기 점검');
  expect(list.getByRole<HTMLButtonElement>('button', { name: '1개 권한 회수' }).disabled).toBe(false);
  await user.click(list.getByRole('button', { name: '실패한 행만 다시 시도' }));
  expect(await list.findByText('3개 완료 · 0개 실패')).toBeTruthy();
  expect(writes.slice(3)).toEqual([{ id: failedId, reason: '분기 점검' }]);
});

type GrantFixture = Omit<(typeof grants)[number], 'expires_at'> & {
  expires_at: string | null;
  scope_kind?: 'site';
  scope_site?: string;
  in_declarations?: boolean;
};

async function mountBatch(
  rows: readonly GrantFixture[],
  revoke: (id: string, key: string | null) => Response | Promise<Response>,
  denies: readonly object[] = [],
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

  const mounted = mountAt('/operations/permission-grants');
  const list = within(await screen.findByTestId('permission-grants-list', undefined, LAZY_MOUNT_WAIT));
  const boxes = await list.findAllByRole('checkbox', undefined, LAZY_MOUNT_WAIT);
  function start(...indices: number[]) {
    for (const index of indices) fireEvent.click(boxes[index]!);
    fireEvent.change(list.getByRole('textbox', { name: /사유/ }), { target: { value: '접근 검토' } });
    fireEvent.click(list.getByRole('button', { name: `${indices.length}개 권한 회수` }));
  }
  return { ...mounted, start, boxes, writes, list, remaining };
}

const revokeSuccess = (id: string) => Response.json({ id, revoked_at: createdAt });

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
    expect(list.getByText('처리 중')).toBeTruthy();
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
  await list.findByText('1개 완료 · 0개 실패');
  expect(writes.map(write => write.id)).toEqual([first!.id]);
  expect(list.queryByText('1개 선택')).toBeNull();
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
  fireEvent.click(screen.getByRole('tab', { name: /차단/ }));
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
    expect(list.getByText('3초 뒤 이어서 처리합니다')).toBeTruthy();
    expect(writes.map(write => write.id)).toEqual([grants[0]!.id, limited]);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(writes.map(write => write.id)).toEqual([grants[0]!.id, limited, limited, grants[2]!.id]);
    expect(writes[2]?.key).toBe(writes[1]?.key);
  } finally {
    vi.useRealTimers();
  }
});
