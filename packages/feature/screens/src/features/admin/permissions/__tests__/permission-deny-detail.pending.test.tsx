import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionDenyAdminItem } from '@ap/feature-shared';

const actorsState = vi.hoisted(() => ({
  isPending: false,
  isError: false,
  actors: [] as Array<{
    id: string;
    display_name: string;
    email: string;
    role_level: 'admin' | 'developer' | 'user';
    actor_type: 'internal_member' | 'system';
  }>,
}));

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({
    isPending: actorsState.isPending,
    isError: actorsState.isError,
    actors: actorsState.actors,
  }),
}));
vi.mock('../permission-grant-action-form.js', () => ({
  PermissionGrantActionForm: () => null,
}));

import { PermissionGrantDetail } from '../permission-grant-detail.js';

const TARGET_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DENIER_ID = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BARE_UUID = '99999999-9999-4999-8999-999999999999';

const DENY: PermissionDenyAdminItem = {
  id: '99999999-2222-4222-8222-222222222222',
  actor_id: TARGET_ID,
  capability: 'finding.manage',
  managed_system_id: null,
  reason: '차단 사유',
  created_by_actor_id: DENIER_ID,
  created_at: '2026-07-17T00:00:00.000Z',
};

function rowValue(label: string) {
  const dt = screen.getByText(label, { selector: 'dt' });
  const dd = dt.nextElementSibling;
  if (!(dd instanceof HTMLElement)) throw new Error(`Missing dd for ${label}`);
  return dd;
}

describe('PermissionGrantDetail (denies) pending «…» state (#4085)', () => {
  beforeEach(() => {
    actorsState.isPending = false;
    actorsState.isError = false;
    actorsState.actors = [];
  });

  it('shows «…» for unresolved target and denier while pending and updates on late response', () => {
    actorsState.isPending = true;
    actorsState.actors = [];

    const view = render(
      <PermissionGrantDetail
        permission={{ kind: 'denies', item: DENY }}
        actorNames={{}}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="Finding 관리"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    expect(rowValue('대상자').textContent).toBe('…');
    expect(rowValue('차단자').textContent).toBe('…');
    expect(screen.getByText('… · Finding 관리')).toBeInTheDocument();
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('aaaaaaaa');
    expect(document.body.textContent).not.toContain('22222222');

    // Late directory response populates readable name + login ID for target and login ID fallback for denier.
    actorsState.isPending = false;
    actorsState.actors = [
      { id: TARGET_ID, display_name: '김대상', email: 'target.kim@example.test', role_level: 'user', actor_type: 'internal_member' },
      { id: DENIER_ID, display_name: '   ', email: 'denier.lee@example.test', role_level: 'admin', actor_type: 'internal_member' },
    ];

    view.rerender(
      <PermissionGrantDetail
        permission={{ kind: 'denies', item: DENY }}
        actorNames={{}}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="Finding 관리"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    expect(within(rowValue('대상자')).getByText('김대상')).toBeInTheDocument();
    expect(within(rowValue('대상자')).getByText('target.kim')).toBeInTheDocument();
    expect(rowValue('대상자')).not.toHaveTextContent('target.kim@example.test');
    expect(rowValue('차단자').textContent).toBe('denier.lee');
    expect(screen.getByText('김대상 · Finding 관리')).toBeInTheDocument();
  });

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['bare UUID', BARE_UUID],
  ] as const)(
    'ignores %s carried actorNames while denies detail is pending and settles to «이름 확인 불가» when unreadable',
    (_kind, invalidCarried) => {
      actorsState.isPending = true;
      actorsState.actors = [];

      const view = render(
        <PermissionGrantDetail
          permission={{ kind: 'denies', item: DENY }}
          actorNames={{ [TARGET_ID]: invalidCarried, [DENIER_ID]: invalidCarried }}
          managedSystemNames={{}}
          scopeTarget={null}
          permissionName="Finding 관리"
          onClose={() => undefined}
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />,
      );

      expect(rowValue('대상자').textContent).toBe('…');
      expect(rowValue('차단자').textContent).toBe('…');
      expect(document.body.textContent).not.toContain(BARE_UUID);

      actorsState.isPending = false;
      actorsState.actors = [
        { id: TARGET_ID, display_name: invalidCarried, email: '', role_level: 'user', actor_type: 'internal_member' },
        { id: DENIER_ID, display_name: invalidCarried, email: '', role_level: 'admin', actor_type: 'internal_member' },
      ];

      view.rerender(
        <PermissionGrantDetail
          permission={{ kind: 'denies', item: DENY }}
          actorNames={{ [TARGET_ID]: invalidCarried, [DENIER_ID]: invalidCarried }}
          managedSystemNames={{}}
          scopeTarget={null}
          permissionName="Finding 관리"
          onClose={() => undefined}
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />,
      );

      expect(rowValue('대상자').textContent).toBe('이름 확인 불가');
      expect(rowValue('차단자').textContent).toBe('이름 확인 불가');
      expect(document.body.textContent).not.toContain(BARE_UUID);
    },
  );

  it('drops carried names and cached login IDs when the workspace actors read fails for denies detail', () => {
    actorsState.isPending = true;
    actorsState.actors = [];

    const view = render(
      <PermissionGrantDetail
        permission={{ kind: 'denies', item: DENY }}
        actorNames={{ [DENIER_ID]: '이미 아는 차단자' }}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="Finding 관리"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    expect(rowValue('대상자').textContent).toBe('…');
    expect(rowValue('차단자').textContent).toBe('이미 아는 차단자');

    actorsState.isPending = false;
    actorsState.isError = true;
    actorsState.actors = [
      { id: TARGET_ID, display_name: '김대상', email: 'stale.target@example.test', role_level: 'user', actor_type: 'internal_member' },
      { id: DENIER_ID, display_name: '이차단', email: 'stale.denier@example.test', role_level: 'admin', actor_type: 'internal_member' },
    ];

    view.rerender(
      <PermissionGrantDetail
        permission={{ kind: 'denies', item: DENY }}
        actorNames={{ [TARGET_ID]: '김대상', [DENIER_ID]: '이차단' }}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="Finding 관리"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    expect(rowValue('대상자').textContent).toBe('이름 확인 불가');
    expect(rowValue('차단자').textContent).toBe('이름 확인 불가');
    expect(screen.queryByText('stale.target')).not.toBeInTheDocument();
    expect(screen.queryByText('stale.denier')).not.toBeInTheDocument();
  });
});
