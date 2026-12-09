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

it.each(['a', 'b'])('revokes three checked grants with one reason in variant %s', async variant => {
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
  mountAt(`/operations/permission-grants?variant=${variant}`);
  const list = within(await screen.findByTestId('permission-grants-list', undefined, LAZY_MOUNT_WAIT));
  const boxes = await list.findAllByRole('checkbox', undefined, LAZY_MOUNT_WAIT);
  const [first, , third] = boxes;
  if (!first || !third) throw new Error('Three grants are required for this test.');
  await user.click(first);
  fireEvent.click(third, { shiftKey: true });
  await user.type(list.getByRole('textbox', { name: /사유/ }), '업무 변경');
  await user.click(list.getByRole('button', { name: '권한 회수' }));
  expect(await list.findByText('3개 완료 · 0개 실패')).toBeTruthy();
  expect(writes).toHaveLength(3);
  expect(new Set(writes.map(write => write.id)).size).toBe(3);
  expect(writes.every(write => write.reason === '업무 변경')).toBe(true);
  expect(list.getAllByRole('checkbox')).toHaveLength(1);
});
