import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT, resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { memoryStorage } from '@ap/kernel/testing';
import { mountAt, warmPages } from '../../test-support';

const ACTOR = '22222222-2222-4222-8222-222222222222';
const SYSTEM = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const GRANT_ID = '11111111-1111-4111-8111-111111111111';
const CREATED = '2026-11-27T00:00:00.000Z';

function grantKeysInLocation(): string[] {
  return Array.from(new URLSearchParams(window.location.search).keys()).filter((key) =>
    key.startsWith('grant'),
  );
}

beforeAll(() => warmPages(), 60_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  resetFeatureSessionForTests();
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
});
afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('does not replay a dismissed prefill on Back through the real bridge and Kernel', async () => {
  let failOptions = true;
  let optionsCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) {
      return Response.json({ state: 'approved', decision: { allow: true } });
    }
    if (pathname.endsWith('/me')) {
      return Response.json({
        actor: {
          id: ACTOR,
          external_id: 'admin-one',
          email: 'admin@example.com',
          display_name: 'Admin One',
          role_level: 'admin',
        },
        workspace_id: 'ws-1',
      });
    }
    if (pathname.endsWith('/permissions/grant-options')) {
      optionsCalls += 1;
      if (failOptions) {
        return Response.json({ code: 'service.unavailable', message: 'unavailable' }, { status: 503 });
      }
      return Response.json({
        actor: { id: ACTOR, display_name: 'Admin One', role_level: 'admin', actor_type: 'internal_member' },
        self_approval_policy: 'allowed',
        workspace_admin_governance: 'direct',
        candidates: [
          {
            capability: 'finding.manage',
            scope_kind: 'managed_system',
            managed_system_id: SYSTEM,
            managed_system_name: 'Payments',
            state: 'available',
          },
        ],
      });
    }
    if (pathname.endsWith('/permissions/grants')) {
      return Response.json({
        items: [
          {
            id: GRANT_ID,
            actor_id: ACTOR,
            capability: 'workspace.read',
            managed_system_id: null,
            granted_by_actor_id: ACTOR,
            granted_at: CREATED,
            expires_at: null,
          },
        ],
      });
    }
    if (pathname.endsWith('/permissions/denies')) return Response.json({ items: [] });
    if (pathname.endsWith('/actors')) return Response.json({ actors: [] });
    if (pathname.endsWith('/managed-systems')) {
      return Response.json({ items: [{ id: SYSTEM, name: 'Payments', status: 'active' }] });
    }
    return Response.json({ items: [] });
  }));

  mountAt(`/operations/permission-grants?grantCapability=finding.manage&grantSystem=${SYSTEM}`, {
    extra: <main id="platform-main" tabIndex={-1} />,
  });
  Object.assign(screen.getByRole('main'), { scrollTo: vi.fn() });

  await screen.findByText(/부여할 수 있는 권한을 확인하지 못해/, undefined, LAZY_MOUNT_WAIT);
  expect(optionsCalls).toBe(1);

  fireEvent.mouseDown(screen.getByRole('tab', { name: /^차단/ }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('tab')).toBe('denies'));

  failOptions = false;
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  await waitFor(() => expect(screen.queryByText(/부여할 수 있는 권한을 확인하지 못해/)).toBeNull());

  act(() => {
    window.history.back();
  });
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('tab')).toBeNull());

  expect(grantKeysInLocation()).toEqual([]);
  expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
  expect(screen.queryByText(/부여할 수 있는 권한을 확인하지 못해/)).toBeNull();
  expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
  expect(screen.queryByRole('button', { name: '닫기' })).toBeNull();
  expect(optionsCalls).toBe(1);
});
