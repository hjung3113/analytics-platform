import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionDenyAdminItem, PermissionGrantAdminItem } from '@ap/feature-shared';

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
const GRANTOR_ID = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DENIER_ID = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const GRANT: PermissionGrantAdminItem = {
  id: '99999999-1111-4111-8111-111111111111',
  actor_id: TARGET_ID,
  capability: 'voc.triage',
  managed_system_id: null,
  granted_by_actor_id: GRANTOR_ID,
  granted_at: '2026-07-17T00:00:00.000Z',
  expires_at: null,
};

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

describe('PermissionGrantDetail identity', () => {
  beforeEach(() => {
    actorsState.isPending = false;
    actorsState.isError = false;
    actorsState.actors = [];
  });

  it('shows login ID under resolved target name and never prints UUID fragments', () => {
    actorsState.actors = [
      { id: TARGET_ID, display_name: '김대상', email: 'target.kim@example.com', role_level: 'user', actor_type: 'internal_member' },
      { id: GRANTOR_ID, display_name: '이부여', email: 'grantor.lee@example.com', role_level: 'admin', actor_type: 'internal_member' },
    ];

    render(
      <PermissionGrantDetail
        permission={{ kind: 'grants', item: GRANT }}
        actorNames={{ [TARGET_ID]: '김대상', [GRANTOR_ID]: '이부여' }}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="VOC 분류"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    const target = rowValue('대상자');
    expect(within(target).getByText('김대상')).toBeInTheDocument();
    expect(within(target).getByText('target.kim')).toBeInTheDocument();
    expect(target).not.toHaveTextContent('aaaaaaaa');
    expect(rowValue('부여자')).toHaveTextContent('이부여');
  });

  it('shows resolved target name alone when no login ID is visible (not «이름 확인 불가»)', () => {
    actorsState.actors = [
      { id: TARGET_ID, display_name: '김대상', email: '', role_level: 'user', actor_type: 'internal_member' },
    ];

    render(
      <PermissionGrantDetail
        permission={{ kind: 'grants', item: GRANT }}
        actorNames={{ [TARGET_ID]: '김대상' }}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="VOC 분류"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    const target = rowValue('대상자');
    expect(target.textContent).toBe('김대상');
    expect(within(target).queryByText('이름 확인 불가')).not.toBeInTheDocument();
    expect(target).not.toHaveTextContent('aaaaaaaa');
  });

  it('shows login ID or «이름 확인 불가» for unresolved target, grantor, and denier without UUID fragments', () => {
    actorsState.actors = [
      { id: GRANTOR_ID, display_name: '', email: 'grantor.only@example.com', role_level: 'admin', actor_type: 'internal_member' },
    ];

    const view = render(
      <PermissionGrantDetail
        permission={{ kind: 'grants', item: GRANT }}
        actorNames={{}}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="VOC 분류"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    expect(rowValue('대상자').textContent).toBe('이름 확인 불가');
    expect(rowValue('대상자')).not.toHaveTextContent('aaaaaaaa');
    expect(rowValue('부여자').textContent).toBe('grantor.only');
    expect(rowValue('부여자')).not.toHaveTextContent('11111111');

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

    expect(rowValue('차단자').textContent).toBe('이름 확인 불가');
    expect(rowValue('차단자')).not.toHaveTextContent('22222222');
  });

  it('shows login-only target and denier once without duplicating the second line', () => {
    actorsState.actors = [
      { id: TARGET_ID, display_name: '', email: 'target.only@example.com', role_level: 'user', actor_type: 'internal_member' },
      { id: DENIER_ID, display_name: '', email: 'denier.only@example.com', role_level: 'admin', actor_type: 'internal_member' },
    ];

    render(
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

    const target = rowValue('대상자');
    expect(target.textContent).toBe('target.only');
    expect(within(target).getAllByText('target.only')).toHaveLength(1);
    expect(target).not.toHaveTextContent('aaaaaaaa');
    expect(rowValue('차단자').textContent).toBe('denier.only');
    expect(rowValue('차단자')).not.toHaveTextContent('22222222');
  });

  it.each([
    ['UUID-valued name', TARGET_ID],
    ['name equal to login ID', 'target.kim'],
  ] as const)('omits the duplicate second line when the target has a %s', (_label, rawName) => {
    actorsState.actors = [
      { id: TARGET_ID, display_name: rawName, email: 'target.kim@example.com', role_level: 'user', actor_type: 'internal_member' },
    ];

    render(
      <PermissionGrantDetail
        permission={{ kind: 'grants', item: GRANT }}
        actorNames={{ [TARGET_ID]: rawName }}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="VOC 분류"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    const target = rowValue('대상자');
    expect(target.textContent).toBe('target.kim');
    expect(within(target).getAllByText('target.kim')).toHaveLength(1);
    expect(target).not.toHaveTextContent('aaaaaaaa');
  });

  it('shows «…» while workspace actors are pending and drops cached login IDs on a failed or refused read', () => {
    actorsState.isPending = true;
    actorsState.actors = [];

    const view = render(
      <PermissionGrantDetail
        permission={{ kind: 'grants', item: GRANT }}
        actorNames={{ [GRANTOR_ID]: '이미 아는 부여자' }}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="VOC 분류"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    expect(rowValue('대상자').textContent).toBe('…');
    expect(rowValue('부여자').textContent).toBe('이미 아는 부여자');
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();

    actorsState.isPending = false;
    actorsState.isError = true;
    actorsState.actors = [
      { id: TARGET_ID, display_name: '김대상', email: 'stale.target@example.com', role_level: 'user', actor_type: 'internal_member' },
      { id: GRANTOR_ID, display_name: '이부여', email: 'stale.grantor@example.com', role_level: 'admin', actor_type: 'internal_member' },
    ];

    view.rerender(
      <PermissionGrantDetail
        permission={{ kind: 'grants', item: GRANT }}
        actorNames={{ [TARGET_ID]: '김대상', [GRANTOR_ID]: '이부여' }}
        managedSystemNames={{}}
        scopeTarget={null}
        permissionName="VOC 분류"
        onClose={() => undefined}
        onGrantRevoked={() => undefined}
        onSuccess={() => undefined}
      />,
    );

    expect(rowValue('대상자').textContent).toBe('이름 확인 불가');
    expect(rowValue('부여자').textContent).toBe('이름 확인 불가');
    expect(screen.queryByText('stale.target')).not.toBeInTheDocument();
    expect(screen.queryByText('stale.grantor')).not.toBeInTheDocument();
  });

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['bare UUID', '99999999-9999-4999-8999-999999999999'],
  ] as const)(
    'ignores %s carried actorNames when the directory has a valid display name and updates after pending',
    (_kind, invalidCarried) => {
      actorsState.isPending = true;
      actorsState.actors = [];

      const view = render(
        <PermissionGrantDetail
          permission={{ kind: 'grants', item: GRANT }}
          actorNames={{ [TARGET_ID]: invalidCarried, [GRANTOR_ID]: invalidCarried }}
          managedSystemNames={{}}
          scopeTarget={null}
          permissionName="VOC 분류"
          onClose={() => undefined}
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />,
      );

      expect(rowValue('대상자').textContent).toBe('…');
      expect(rowValue('부여자').textContent).toBe('…');

      actorsState.isPending = false;
      actorsState.actors = [
        { id: TARGET_ID, display_name: '디렉터리 대상자', email: 'dir.target@example.com', role_level: 'user', actor_type: 'internal_member' },
        { id: GRANTOR_ID, display_name: '   ', email: 'dir.grantor@example.com', role_level: 'admin', actor_type: 'internal_member' },
      ];

      view.rerender(
        <PermissionGrantDetail
          permission={{ kind: 'grants', item: GRANT }}
          actorNames={{ [TARGET_ID]: invalidCarried, [GRANTOR_ID]: invalidCarried }}
          managedSystemNames={{}}
          scopeTarget={null}
          permissionName="VOC 분류"
          onClose={() => undefined}
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />,
      );

      expect(within(rowValue('대상자')).getByText('디렉터리 대상자')).toBeInTheDocument();
      expect(within(rowValue('대상자')).getByText('dir.target')).toBeInTheDocument();
      expect(rowValue('부여자').textContent).toBe('dir.grantor');
    },
  );
});
