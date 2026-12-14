import type { PermissionGrantOptions } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  actorsState: {
    isPending: false,
    isError: false,
    actors: [] as Array<{
      id: string;
      display_name: string;
      email: string;
      role_level: 'admin' | 'developer' | 'user';
      actor_type: 'internal_member' | 'system';
    }>,
    refetch: vi.fn(),
  },
  fetchPermissionGrantOptions: vi.fn<(actorId: string) => Promise<PermissionGrantOptions>>(),
}));

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => mocks.actorsState,
}));
vi.mock('../../../../lib/api/permission-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-admin')>()),
  fetchPermissionGrantOptions: (actorId: string) => mocks.fetchPermissionGrantOptions(actorId),
}));
vi.mock('../../../../lib/api/me', () => ({
  useMeBridge: () => ({
    data: { actor: { id: 'admin-self', display_name: '관리자', email: 'admin@example.test', role_level: 'admin' } },
  }),
}));
vi.mock('../../../../lib/api/permission-groups', () => ({
  usePermissionGroups: () => ({ data: [], isError: false }),
}));
vi.mock('../../../../lib/api/declared-capabilities', () => ({
  useDeclaredCapabilities: () => [],
}));

import { PermissionDirectGrantForm } from '../permission-direct-grant-form.js';

const ACTOR_A = '11111111-1111-4111-8111-111111111111';
const ACTOR_B = '22222222-2222-4222-8222-222222222222';
const ACTOR_C = '33333333-3333-4333-8333-333333333333';
const ACTOR_D = '44444444-4444-4444-8444-444444444444';
const BARE_UUID = '99999999-9999-4999-8999-999999999999';

function optionsFor(id: string, displayName: string): PermissionGrantOptions {
  return {
    recipient: { id, display_name: displayName, role_level: 'developer' },
    self_policy: 'forbidden',
    self_approval_required: false,
    candidates: [
      {
        capability: 'finding.manage',
        managed_system_id: null,
        governance_required: false,
        preflight: { state: 'available' },
      },
    ],
  };
}

function renderForm(props?: Partial<React.ComponentProps<typeof PermissionDirectGrantForm>>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const baseProps: React.ComponentProps<typeof PermissionDirectGrantForm> = {
    open: true,
    selectionContext: 'test',
    managedSystemNames: {},
    activeGrants: [],
    cacheReturnedGrant: () => undefined,
    onOpenChange: () => undefined,
    onCreated: () => undefined,
    ...props,
  };
  const view = render(
    <QueryClientProvider client={client}>
      <PermissionDirectGrantForm {...baseProps} open={false} />
    </QueryClientProvider>,
  );
  view.rerender(
    <QueryClientProvider client={client}>
      <PermissionDirectGrantForm {...baseProps} open />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

describe('PermissionDirectGrantForm identity & full-email rule (#4085 row 5)', () => {
  beforeEach(() => {
    mocks.actorsState.isPending = false;
    mocks.actorsState.isError = false;
    mocks.actorsState.actors = [];
    mocks.fetchPermissionGrantOptions.mockReset();
  });

  it('shows «name · login ID» without full email by default, and full email only when name AND login ID both collide', async () => {
    mocks.actorsState.actors = [
      { id: ACTOR_A, display_name: '김민수', email: 'minsu.kim@corp-a.test', role_level: 'developer', actor_type: 'internal_member' },
      { id: ACTOR_B, display_name: '김민수', email: 'minsu.kim@corp-b.test', role_level: 'developer', actor_type: 'internal_member' },
      { id: ACTOR_C, display_name: '김민수', email: 'other.kim@corp-a.test', role_level: 'user', actor_type: 'internal_member' },
      { id: ACTOR_D, display_name: '박지은', email: 'jieun.park@corp-a.test', role_level: 'user', actor_type: 'internal_member' },
    ];

    renderForm();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('combobox', { name: '대상자' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((opt) => opt.textContent)).toEqual([
      '김민수 · minsu.kim@corp-a.test',
      '김민수 · minsu.kim@corp-b.test',
      '김민수 · other.kim',
      '박지은 · jieun.park',
    ]);
    expect(document.body.textContent).not.toContain('other.kim@corp-a.test');
    expect(document.body.textContent).not.toContain('jieun.park@corp-a.test');
  });

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['own ID', ACTOR_A],
    ['bare UUID', BARE_UUID],
  ] as const)('falls back to login ID or «이름 확인 불가» when candidate display_name is %s', async (_kind, rawName) => {
    mocks.actorsState.actors = [
      { id: ACTOR_A, display_name: rawName, email: 'fallback.user@example.test', role_level: 'user', actor_type: 'internal_member' },
      { id: ACTOR_B, display_name: rawName, email: '', role_level: 'user', actor_type: 'internal_member' },
    ];

    renderForm();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('combobox', { name: '대상자' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((opt) => opt.textContent)).toEqual([
      'fallback.user',
      '이름 확인 불가',
    ]);
    expect(document.body.textContent).not.toContain('fallback.user@example.test');
    expect(document.body.textContent).not.toContain(BARE_UUID);
  });

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['own ID', ACTOR_A],
    ['bare UUID', BARE_UUID],
  ] as const)('applies person fallback rule to recipient summary when options.recipient.display_name is %s (including pending and late actors)', async (_kind, rawName) => {
    mocks.actorsState.isPending = true;
    mocks.actorsState.actors = [];
    mocks.fetchPermissionGrantOptions.mockResolvedValue(optionsFor(ACTOR_A, rawName));

    const { rerender, client } = renderForm({
      draft: {
        actorId: ACTOR_A,
        capability: 'finding.manage',
        managedSystemId: null,
        reason: '',
        expirationDate: '',
      },
    });

    await waitFor(() => expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('…'));
    expect(document.body.textContent).not.toContain(BARE_UUID);

    // Late workspace actors arrive with email only → recipient summary resolves to login ID + role.
    mocks.actorsState.isPending = false;
    mocks.actorsState.actors = [
      { id: ACTOR_A, display_name: rawName, email: 'late.login@example.test', role_level: 'developer', actor_type: 'internal_member' },
    ];
    rerender(
      <QueryClientProvider client={client}>
        <PermissionDirectGrantForm
          open
          draft={{
            actorId: ACTOR_A,
            capability: 'finding.manage',
            managedSystemId: null,
            reason: '',
            expirationDate: '',
          }}
          selectionContext="test"
          managedSystemNames={{}}
          activeGrants={[]}
          cacheReturnedGrant={() => undefined}
          onOpenChange={() => undefined}
          onCreated={() => undefined}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('late.login · Developer'),
    );
    expect(document.body.textContent).not.toContain('late.login@example.test');
    expect(document.body.textContent).not.toContain(BARE_UUID);
  });

  it('shows «이름 확인 불가» in recipient summary when neither display_name nor login ID is usable', async () => {
    mocks.actorsState.isPending = false;
    mocks.actorsState.actors = [
      { id: ACTOR_A, display_name: BARE_UUID, email: '', role_level: 'developer', actor_type: 'internal_member' },
    ];
    mocks.fetchPermissionGrantOptions.mockResolvedValue(optionsFor(ACTOR_A, BARE_UUID));

    renderForm({
      draft: {
        actorId: ACTOR_A,
        capability: 'finding.manage',
        managedSystemId: null,
        reason: '',
        expirationDate: '',
      },
    });

    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('이름 확인 불가 · Developer'),
    );
    expect(document.body.textContent).not.toContain(BARE_UUID);
  });
});
