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
  createDirectPermissionGrant: vi.fn(),
}));

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => mocks.actorsState,
}));
vi.mock('../../../../lib/api/permission-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-admin')>()),
  fetchPermissionGrantOptions: (actorId: string) => mocks.fetchPermissionGrantOptions(actorId),
  createDirectPermissionGrant: (body: unknown, idempotencyKey: string) =>
    mocks.createDirectPermissionGrant(body, idempotencyKey),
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
const ACTOR_E = '55555555-5555-4555-8555-555555555555';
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
    mocks.createDirectPermissionGrant.mockReset();
    mocks.createDirectPermissionGrant.mockImplementation(
      async (body: { actor_id: string; capability: string; reason: string }) => ({
        id: '55555555-5555-4555-8555-555555555555',
        actor_id: body.actor_id,
        actor_display_name: '',
        capability: body.capability,
        managed_system_id: null,
        managed_system_name: null,
        granted_by: 'admin-self',
        granted_at: '2026-12-14T00:00:00.000Z',
        expires_at: null,
        reason: body.reason,
      }),
    );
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

  it.each([
    [
      'same name and same login ID',
      [
        { id: ACTOR_A, display_name: '김민수', email: 'minsu.kim@corp-a.test', role_level: 'developer' as const, actor_type: 'internal_member' as const },
        { id: ACTOR_B, display_name: '김민수', email: 'minsu.kim@corp-b.test', role_level: 'developer' as const, actor_type: 'internal_member' as const },
        { id: ACTOR_C, display_name: '박지은', email: 'jieun.park@corp-c.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
      ],
      [
        '김민수 · minsu.kim@corp-a.test',
        '김민수 · minsu.kim@corp-b.test',
        '박지은 · jieun.park',
      ],
      'jieun.park@corp-c.test',
    ],
    [
      'same name with UUID-shaped email local parts',
      [
        { id: ACTOR_A, display_name: '김민수', email: `${ACTOR_A}@corp-a.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
        { id: ACTOR_B, display_name: '김민수', email: `${ACTOR_B}@corp-b.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
        { id: ACTOR_C, display_name: '박지은', email: `${ACTOR_C}@corp-c.test`, role_level: 'user' as const, actor_type: 'internal_member' as const },
      ],
      [
        `김민수 · ${ACTOR_A}`,
        `김민수 · ${ACTOR_B}`,
        '박지은',
      ],
      `${ACTOR_C}@corp-c.test`,
    ],
    [
      'literal «name · login» colliding with formatted «name · login»',
      [
        { id: ACTOR_A, display_name: 'Kim', email: 'kim@corp-a.test', role_level: 'developer' as const, actor_type: 'internal_member' as const },
        { id: ACTOR_B, display_name: 'Kim · kim', email: `${ACTOR_B}@corp-b.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
        { id: ACTOR_C, display_name: 'Lee', email: 'lee@corp-c.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
      ],
      [
        `Kim · kim · ${ACTOR_A}`,
        `Kim · kim · ${ACTOR_B}`,
        'Lee · lee',
      ],
      'lee@corp-c.test',
    ],
    [
      'colliding candidate whose display name equals its full email',
      [
        { id: ACTOR_A, display_name: 'dup@corp-a.test', email: 'dup@corp-a.test', role_level: 'developer' as const, actor_type: 'internal_member' as const },
        { id: ACTOR_B, display_name: 'dup@corp-a.test · dup', email: `${ACTOR_B}@corp-b.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
        { id: ACTOR_C, display_name: 'Park', email: 'park@corp-c.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
      ],
      [
        `dup@corp-a.test · dup · ${ACTOR_A}`,
        `dup@corp-a.test · dup · ${ACTOR_B}`,
        'Park · park',
      ],
      'park@corp-c.test',
    ],
  ] as const)(
    'disambiguates %s in options and trigger without leaking non-colliding email, and POSTs the chosen actor_id for both members',
    async (_case, actors, expectedOptions, forbiddenEmail) => {
      mocks.actorsState.actors = [...actors];
      mocks.fetchPermissionGrantOptions.mockImplementation(async (actorId) => {
        const actor = actors.find((item) => item.id === actorId);
        return optionsFor(actorId, actor?.display_name ?? '');
      });

      const pairs: ReadonlyArray<readonly [string, string]> = [
        [expectedOptions[0], ACTOR_A],
        [expectedOptions[1], ACTOR_B],
      ];

      for (const [chosenLabel, expectedActorId] of pairs) {
        mocks.createDirectPermissionGrant.mockClear();
        const { unmount } = renderForm();
        const dialog = screen.getByRole('dialog');
        const combobox = within(dialog).getByRole('combobox', { name: '대상자' });
        fireEvent.click(combobox);

        const options = await screen.findAllByRole('option');
        expect(options.map((opt) => opt.textContent)).toEqual([...expectedOptions]);
        expect(document.body.textContent).not.toContain(forbiddenEmail);

        fireEvent.click(screen.getByRole('option', { name: chosenLabel }));
        expect(combobox.textContent).toContain(chosenLabel);

        const capability = await within(dialog).findByRole('checkbox', { name: /Finding 관리/ });
        fireEvent.click(capability);
        fireEvent.change(within(dialog).getByLabelText(/사유/), {
          target: { value: '동명이인 대상 권한 부여' },
        });
        fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

        await waitFor(() => expect(mocks.createDirectPermissionGrant).toHaveBeenCalledTimes(1));
        expect(mocks.createDirectPermissionGrant).toHaveBeenCalledWith(
          expect.objectContaining({
            actor_id: expectedActorId,
            capability: 'finding.manage',
            reason: '동명이인 대상 권한 부여',
          }),
          expect.any(String),
        );
        unmount();
      }
    },
  );

  it('appends IDs when a choice text equals another choice email expansion, keeps the non-equal email choice unchanged, and POSTs each chosen ID', async () => {
    const actors = [
      { id: ACTOR_A, display_name: '김민수', email: 'minsu.kim@corp-a.test', role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_B, display_name: '김민수', email: 'minsu.kim@corp-b.test', role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_C, display_name: '김민수 · minsu.kim@corp-a.test', email: `${ACTOR_C}@corp-c.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_D, display_name: '박지은', email: 'jieun.park@corp-d.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
    ];
    mocks.actorsState.actors = [...actors];
    mocks.fetchPermissionGrantOptions.mockImplementation(async (actorId) => {
      const actor = actors.find((item) => item.id === actorId);
      return optionsFor(actorId, actor?.display_name ?? '');
    });

    const expectedOptions = [
      `김민수 · minsu.kim@corp-a.test · ${ACTOR_A}`,
      '김민수 · minsu.kim@corp-b.test',
      `김민수 · minsu.kim@corp-a.test · ${ACTOR_C}`,
      '박지은 · jieun.park',
    ] as const;

    for (const [chosenLabel, expectedActorId] of [
      [expectedOptions[0], ACTOR_A],
      [expectedOptions[2], ACTOR_C],
    ] as const) {
      mocks.createDirectPermissionGrant.mockClear();
      const { unmount } = renderForm();
      const dialog = screen.getByRole('dialog');
      const combobox = within(dialog).getByRole('combobox', { name: '대상자' });
      fireEvent.click(combobox);

      const options = await screen.findAllByRole('option');
      expect(options.map((opt) => opt.textContent)).toEqual([...expectedOptions]);
      expect(document.body.textContent).not.toContain('jieun.park@corp-d.test');
      expect(document.body.textContent).not.toContain(`${ACTOR_C}@corp-c.test`);

      fireEvent.click(screen.getByRole('option', { name: chosenLabel }));
      expect(combobox.textContent).toContain(chosenLabel);

      const capability = await within(dialog).findByRole('checkbox', { name: /Finding 관리/ });
      fireEvent.click(capability);
      fireEvent.change(within(dialog).getByLabelText(/사유/), {
        target: { value: '같은 표시 대상자 선택 확인' },
      });
      fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

      await waitFor(() => expect(mocks.createDirectPermissionGrant).toHaveBeenCalledTimes(1));
      expect(mocks.createDirectPermissionGrant).toHaveBeenCalledWith(
        expect.objectContaining({ actor_id: expectedActorId }),
        expect.any(String),
      );
      unmount();
    }
  });

  it('keeps all five choices distinct across a multi-round chain and POSTs each end-of-chain actor_id', async () => {
    const actors = [
      { id: ACTOR_A, display_name: 'Kim', email: 'kim@corp-a.test', role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_B, display_name: 'Kim', email: 'kim@corp-b.test', role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_C, display_name: 'Kim · kim@corp-a.test', email: `${ACTOR_C}@corp-c.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_D, display_name: `Kim · kim@corp-a.test · ${ACTOR_C}`, email: `${ACTOR_D}@corp-d.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_E, display_name: `Kim · kim@corp-a.test · ${ACTOR_C} · ${ACTOR_D}`, email: `${ACTOR_E}@corp-e.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
    ];
    mocks.actorsState.actors = [...actors];
    mocks.fetchPermissionGrantOptions.mockImplementation(async (actorId) => {
      const actor = actors.find((item) => item.id === actorId);
      return optionsFor(actorId, actor?.display_name ?? '');
    });

    const expectedOptions = [
      `Kim · kim@corp-a.test · ${ACTOR_A}`,
      'Kim · kim@corp-b.test',
      `Kim · kim@corp-a.test · ${ACTOR_C}`,
      `Kim · kim@corp-a.test · ${ACTOR_C} · ${ACTOR_D}`,
      `Kim · kim@corp-a.test · ${ACTOR_C} · ${ACTOR_D} · ${ACTOR_E}`,
    ] as const;

    for (const [chosenLabel, expectedActorId] of [
      [expectedOptions[3], ACTOR_D],
      [expectedOptions[4], ACTOR_E],
    ] as const) {
      mocks.createDirectPermissionGrant.mockClear();
      const { unmount } = renderForm();
      const dialog = screen.getByRole('dialog');
      const combobox = within(dialog).getByRole('combobox', { name: '대상자' });
      fireEvent.click(combobox);

      const options = await screen.findAllByRole('option');
      expect(options.map((opt) => opt.textContent)).toEqual([...expectedOptions]);

      fireEvent.click(screen.getByRole('option', { name: chosenLabel }));
      expect(combobox.textContent).toContain(chosenLabel);

      const capability = await within(dialog).findByRole('checkbox', { name: /Finding 관리/ });
      fireEvent.click(capability);
      fireEvent.change(within(dialog).getByLabelText(/사유/), {
        target: { value: '연쇄 중복 대상자 선택 확인' },
      });
      fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

      await waitFor(() => expect(mocks.createDirectPermissionGrant).toHaveBeenCalledTimes(1));
      expect(mocks.createDirectPermissionGrant).toHaveBeenCalledWith(
        expect.objectContaining({ actor_id: expectedActorId }),
        expect.any(String),
      );
      unmount();
    }
  });

  it('disambiguates two same-named system recipients in options and trigger, and POSTs each chosen actor_id', async () => {
    const actors = [
      { id: ACTOR_A, display_name: 'Sync Bot', email: '', role_level: 'user' as const, actor_type: 'system' as const },
      { id: ACTOR_B, display_name: 'Sync Bot', email: '', role_level: 'user' as const, actor_type: 'system' as const },
      { id: ACTOR_C, display_name: 'Alert Bot', email: '', role_level: 'user' as const, actor_type: 'system' as const },
    ];
    mocks.actorsState.actors = [...actors];
    mocks.fetchPermissionGrantOptions.mockImplementation(async (actorId) => {
      const actor = actors.find((item) => item.id === actorId);
      return optionsFor(actorId, actor?.display_name ?? '');
    });

    const expectedOptions = [
      `Sync Bot · 시스템 Actor · ${ACTOR_A}`,
      `Sync Bot · 시스템 Actor · ${ACTOR_B}`,
      'Alert Bot · 시스템 Actor',
    ] as const;

    for (const [chosenLabel, expectedActorId] of [
      [expectedOptions[0], ACTOR_A],
      [expectedOptions[1], ACTOR_B],
    ] as const) {
      mocks.createDirectPermissionGrant.mockClear();
      const { unmount } = renderForm();
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('combobox', { name: '대상자 유형' }));
      fireEvent.click(await screen.findByRole('option', { name: '시스템 Actor' }));

      const combobox = within(dialog).getByRole('combobox', { name: '대상자' });
      fireEvent.click(combobox);

      const options = await screen.findAllByRole('option');
      expect(options.map((opt) => opt.textContent)).toEqual([...expectedOptions]);

      fireEvent.click(screen.getByRole('option', { name: chosenLabel }));
      expect(combobox.textContent).toContain(chosenLabel);

      const capability = await within(dialog).findByRole('checkbox', { name: /Finding 관리/ });
      fireEvent.click(capability);
      fireEvent.change(within(dialog).getByLabelText(/사유/), {
        target: { value: '동일 이름 시스템 대상자 선택 확인' },
      });
      fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

      await waitFor(() => expect(mocks.createDirectPermissionGrant).toHaveBeenCalledTimes(1));
      expect(mocks.createDirectPermissionGrant).toHaveBeenCalledWith(
        expect.objectContaining({ actor_id: expectedActorId }),
        expect.any(String),
      );
      unmount();
    }
  });

  it('produces the same label per person for every permutation of the email-expansion case and normalizes name keys', async () => {
    const actorA = { id: ACTOR_A, display_name: '김민수', email: 'minsu.kim@corp-a.test', role_level: 'developer' as const, actor_type: 'internal_member' as const };
    const actorB = { id: ACTOR_B, display_name: '김민수', email: 'minsu.kim@corp-b.test', role_level: 'developer' as const, actor_type: 'internal_member' as const };
    const actorC = { id: ACTOR_C, display_name: '김민수 · minsu.kim@corp-a.test', email: `${ACTOR_C}@corp-c.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const };
    const expectedById = new Map([
      [ACTOR_A, `김민수 · minsu.kim@corp-a.test · ${ACTOR_A}`],
      [ACTOR_B, '김민수 · minsu.kim@corp-b.test'],
      [ACTOR_C, `김민수 · minsu.kim@corp-a.test · ${ACTOR_C}`],
    ]);
    const orders = [
      [actorA, actorB, actorC],
      [actorA, actorC, actorB],
      [actorB, actorA, actorC],
      [actorB, actorC, actorA],
      [actorC, actorA, actorB],
      [actorC, actorB, actorA],
    ];
    for (const ordered of orders) {
      mocks.actorsState.actors = [...ordered];
      const { unmount } = renderForm();
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('combobox', { name: '대상자' }));
      const options = await screen.findAllByRole('option');
      expect(options.map((opt) => opt.textContent)).toEqual(ordered.map((a) => expectedById.get(a.id)));
      unmount();
    }

    // NFD vs NFC and collapsed whitespace share the same name key for the email pass.
    const nfdName = '김민수'.normalize('NFD');
    mocks.actorsState.actors = [
      { id: ACTOR_A, display_name: '김민수', email: 'minsu.kim@corp-a.test', role_level: 'developer', actor_type: 'internal_member' },
      { id: ACTOR_B, display_name: nfdName, email: 'minsu.kim@corp-b.test', role_level: 'developer', actor_type: 'internal_member' },
      { id: ACTOR_C, display_name: 'Kim  Lee', email: 'klee@corp-a.test', role_level: 'user', actor_type: 'internal_member' },
      { id: ACTOR_D, display_name: 'Kim Lee', email: 'klee@corp-b.test', role_level: 'user', actor_type: 'internal_member' },
    ];
    const { unmount } = renderForm();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('combobox', { name: '대상자' }));
    const normalizedOptions = await screen.findAllByRole('option');
    expect(normalizedOptions.map((opt) => opt.textContent)).toEqual([
      '김민수 · minsu.kim@corp-a.test',
      `${nfdName} · minsu.kim@corp-b.test`,
      'Kim  Lee · klee@corp-a.test',
      'Kim Lee · klee@corp-b.test',
    ]);
    unmount();
  });

  it('does not show full email for distinct login IDs with equal display keys, and matches case-only login differences', async () => {
    const nfcLogin = '가';
    const nfdLogin = nfcLogin.normalize('NFD');
    const actors = [
      { id: ACTOR_A, display_name: '김민수', email: `${nfcLogin}@corp-a.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_B, display_name: '김민수', email: `${nfdLogin}@corp-b.test`, role_level: 'developer' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_C, display_name: '박지은', email: 'Jieun.Park@corp-a.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
      { id: ACTOR_D, display_name: '박지은', email: 'jieun.park@corp-b.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
    ];
    mocks.actorsState.actors = [...actors];
    mocks.fetchPermissionGrantOptions.mockImplementation(async (actorId) => {
      const actor = actors.find((item) => item.id === actorId);
      return optionsFor(actorId, actor?.display_name ?? '');
    });

    const { unmount } = renderForm();
    const dialog = screen.getByRole('dialog');
    const combobox = within(dialog).getByRole('combobox', { name: '대상자' });
    fireEvent.click(combobox);

    const options = await screen.findAllByRole('option');
    expect(options.map((opt) => opt.textContent)).toEqual([
      `김민수 · ${nfcLogin} · ${ACTOR_A}`,
      `김민수 · ${nfdLogin} · ${ACTOR_B}`,
      '박지은 · Jieun.Park@corp-a.test',
      '박지은 · jieun.park@corp-b.test',
    ]);
    expect(document.body.textContent).not.toContain(`${nfcLogin}@corp-a.test`);
    expect(document.body.textContent).not.toContain(`${nfdLogin}@corp-b.test`);

    fireEvent.click(screen.getByRole('option', { name: `김민수 · ${nfdLogin} · ${ACTOR_B}` }));
    expect(combobox.textContent).toContain(`김민수 · ${nfdLogin} · ${ACTOR_B}`);
    expect(combobox.textContent).not.toContain(`${nfdLogin}@corp-b.test`);
    unmount();
  });
});
