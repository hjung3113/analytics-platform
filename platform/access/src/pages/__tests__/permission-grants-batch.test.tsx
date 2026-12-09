import { cleanup, fireEvent, screen, within } from '@testing-library/react';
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
