import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionDenyAdminItem, PermissionGrantAdminItem } from '@ap/feature-shared';

const actorsState = vi.hoisted(() => ({
  actors: [] as Array<{
    id: string;
    display_name: string;
    email: string;
    role_level: 'admin' | 'developer' | 'user';
    actor_type: 'internal_member' | 'system';
  }>,
}));

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ isPending: false, isError: false, actors: actorsState.actors }),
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
});
