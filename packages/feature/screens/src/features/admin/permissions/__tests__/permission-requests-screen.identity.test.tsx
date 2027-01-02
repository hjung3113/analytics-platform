import { personStates } from '../../../../test/person-states';
import type { AdminPermissionRequestRow } from '../../../../lib/api';
import { render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const consoleState = vi.hoisted(() => ({
  allRequests: [
    {
      id: '10000000-0000-0000-0000-000000000001',
      requester_actor_id: '20000000-0000-0000-0000-000000000002',
      requested_capability: 'finding.manage',
      requested_managed_system_id: '30000000-0000-0000-0000-000000000003',
      reason: 'Finding access needed for review.',
      status: 'pending',
      created_at: '2026-07-10T00:00:00.000Z',
    },
  ] as AdminPermissionRequestRow[],
  visibleRequests: [] as AdminPermissionRequestRow[],
  activeTab: 'pending' as const,
  selected: null as AdminPermissionRequestRow | null,
  selectedId: null as string | null,
  actorsPending: false,
  actorNames: { '20000000-0000-0000-0000-000000000002': '김하나' } as Record<string, string>,
  managedSystemNames: { '30000000-0000-0000-0000-000000000003': 'Billing Ops' } as Record<
    string,
    string
  >,
  admin: { allowed: true, pending: false, failed: false },
  listQuery: { data: {}, isPending: false, isError: false, isSuccess: true, error: null },
  handleTabChange: vi.fn(),
  handleSelect: vi.fn(),
  handleClose: vi.fn(),
}));
consoleState.visibleRequests = consoleState.allRequests;

vi.mock('@ap/ui', async () => {
  const actual = await vi.importActual<typeof import('@ap/ui')>('@ap/ui');
  return {
    ...actual,
    ListShell: ({ notice, list }: { notice?: ReactNode; list: ReactNode }) => <main>{notice}{list}</main>,
  };
});

vi.mock('../use-permission-requests-console.js', () => ({
  usePermissionRequestsConsole: () => consoleState,
}));

import { PermissionRequestsScreen } from '../permission-requests-screen.js';

describe('PermissionRequestsScreen identity', () => {
  beforeEach(() => {
    consoleState.actorsPending = false;
    consoleState.actorNames = { '20000000-0000-0000-0000-000000000002': '김하나' };
    consoleState.managedSystemNames = { '30000000-0000-0000-0000-000000000003': 'Billing Ops' };
  });

  it('leads with the requester and readable capability and omits the raw key from the row', () => {
    render(<PermissionRequestsScreen />);

    expect(screen.getByText('김하나 · Finding 관리')).toBeInTheDocument();
    expect(screen.queryByText('finding.manage')).not.toBeInTheDocument();
    expect(screen.getByText('권한 요청')).toBeInTheDocument();
    expect(screen.getByText('Billing Ops')).toBeInTheDocument();
    expect(screen.queryByText('20000000')).not.toBeInTheDocument();
    expect(screen.queryByText('30000000')).not.toBeInTheDocument();
    expect(screen.queryByText('10000000')).not.toBeInTheDocument();
  });

  it('uses safe requester and 시스템 labels when lookups have no names', () => {
    consoleState.actorNames = {};
    consoleState.managedSystemNames = {};

    render(<PermissionRequestsScreen />);

    expect(screen.getByText('이름 확인 불가 · Finding 관리')).toBeInTheDocument();
    expect(screen.getByText('시스템')).toBeInTheDocument();
    expect(screen.queryByText('20000000')).not.toBeInTheDocument();
    expect(screen.queryByText('30000000')).not.toBeInTheDocument();
  });

  it.each(['name', 'blank', 'uuid', 'lookingUp', 'failed'] as const)('renders the permission requester in the %s state', state => {
    const { displayName, pending, label } = personStates[state];
    const request = consoleState.allRequests[0];
    if (!request) throw new Error('Expected a permission request fixture');
    consoleState.actorNames = displayName === undefined ? {} : { [request.requester_actor_id]: displayName };
    consoleState.actorsPending = pending;
    render(<PermissionRequestsScreen />);
    expect(screen.getByText(`${label} · Finding 관리`)).toBeInTheDocument();
  });

  it('renders the permission-request empty state through the shared list message', () => {
    const previousAllRequests = consoleState.allRequests;
    const previousVisibleRequests = consoleState.visibleRequests;
    consoleState.allRequests = [];
    consoleState.visibleRequests = [];

    try {
      render(<PermissionRequestsScreen />);

      const emptyState = screen.getByTestId('list-state-message');
      expect(emptyState).toHaveAttribute('data-variant', 'empty');
      expect(within(emptyState).getByText('표시할 요청이 없습니다.')).toBeInTheDocument();
    } finally {
      consoleState.allRequests = previousAllRequests;
      consoleState.visibleRequests = previousVisibleRequests;
    }
  });
});
