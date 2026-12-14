import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VocPermissionEditor } from '../VocPermissionEditor';
import type { SystemPermissionRow } from '../VocPermissions';
import type { useVocPermissions } from '../useVocPermissions';

type Console = ReturnType<typeof useVocPermissions>;

const SYSTEM_ID = '00000000-0000-4000-8000-000000000002';
const ACTOR_A = '11111111-1111-4111-8111-111111111111';
const ACTOR_B = '22222222-2222-4222-8222-222222222222';
const ACTOR_C = '33333333-3333-4333-8333-333333333333';
const ACTOR_MISSING = '44444444-4444-4444-8444-444444444444';
const BARE_UUID = '99999999-9999-4999-8999-999999999999';

const ROW: SystemPermissionRow = {
  key: SYSTEM_ID,
  id: SYSTEM_ID,
  name: '생산 분석',
  kind: 'space',
  platform: false,
  archived: false,
  business: '생산',
  link: '연결됨',
};

function makeState({
  people,
  actors = [],
  isPending = false,
  isError = false,
}: {
  people: string[];
  actors?: Array<{
    id: string;
    display_name: string;
    email: string;
    role_level: 'admin' | 'developer' | 'user';
    actor_type: 'internal_member' | 'system';
  }>;
  isPending?: boolean;
  isError?: boolean;
}): Console {
  return {
    ready: true,
    busy: false,
    drafts: {},
    errors: {},
    known: () => true,
    saved: () => ({ mode: 'restricted', people }),
    scopedGrants: () => [],
    change: vi.fn(),
    clearDraft: vi.fn(),
    save: vi.fn(),
    refresh: vi.fn(),
    actors: {
      actors,
      isPending,
      isError,
      refetch: vi.fn(),
    },
  } as unknown as Console;
}

describe('VocPermissionEditor identity (#4085 row 12)', () => {
  it('shows «…» while actors are pending and updates on late response without «사용자 · UUID»', () => {
    const view = render(
      <VocPermissionEditor
        row={ROW}
        state={makeState({ people: [ACTOR_A, ACTOR_B, ACTOR_MISSING], isPending: true })}
      />,
    );

    const table = screen.getByRole('table');
    expect(within(table).getAllByText('…')).toHaveLength(3);
    for (const button of within(table).getAllByRole('button', { name: '… 제거' })) {
      expect(button).toBeDisabled();
    }
    expect(table.textContent).not.toContain('사용자 ·');
    expect(table.textContent).not.toContain(ACTOR_A);
    expect(table.textContent).not.toContain(ACTOR_MISSING);
    expect(within(table).queryByText('이름 확인 불가')).not.toBeInTheDocument();

    view.rerender(
      <VocPermissionEditor
        row={ROW}
        state={makeState({
          people: [ACTOR_A, ACTOR_B, ACTOR_MISSING],
          isPending: false,
          actors: [
            { id: ACTOR_A, display_name: '김민서', email: 'minseo.kim@example.test', role_level: 'user', actor_type: 'internal_member' },
            { id: ACTOR_B, display_name: '   ', email: 'login.only@example.test', role_level: 'developer', actor_type: 'internal_member' },
          ],
        })}
      />,
    );

    expect(within(table).getByText('김민서')).toBeInTheDocument();
    expect(within(table).getByText('login.only')).toBeInTheDocument();
    expect(within(table).getByText('이름 확인 불가')).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: '이름 확인 불가 제거' })).toBeEnabled();
    expect(table.textContent).not.toContain('사용자 ·');
    expect(table.textContent).not.toContain(ACTOR_MISSING);
    expect(table.textContent).not.toContain('login.only@example.test');
  });

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['own ID', ACTOR_A],
    ['bare UUID', BARE_UUID],
  ] as const)('never leaks %s display_name in assigned table or candidate list/search', (_kind, rawName) => {
    render(
      <VocPermissionEditor
        row={ROW}
        state={makeState({
          people: [ACTOR_A],
          actors: [
            { id: ACTOR_A, display_name: rawName, email: '', role_level: 'user', actor_type: 'internal_member' },
            { id: ACTOR_B, display_name: rawName, email: 'cand.dev@example.test', role_level: 'developer', actor_type: 'internal_member' },
            { id: ACTOR_C, display_name: rawName, email: '', role_level: 'user', actor_type: 'internal_member' },
          ],
        })}
      />,
    );

    const table = screen.getByRole('table');
    expect(within(table).getByText(`이름 확인 불가 · ${ACTOR_A}`)).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: `이름 확인 불가 · ${ACTOR_A} 제거` })).toBeInTheDocument();
    expect(screen.getByText('cand.dev · Developer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'cand.dev 추가' })).toBeInTheDocument();
    expect(screen.getByText(`이름 확인 불가 · ${ACTOR_C} · User`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `이름 확인 불가 · ${ACTOR_C} 추가` })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(BARE_UUID);
    expect(document.body.textContent).not.toContain('사용자 ·');

    // Candidate search matches visible login ID, never raw UUIDs.
    fireEvent.change(screen.getByLabelText('추가할 사람 이름 검색'), { target: { value: 'cand.dev' } });
    expect(screen.getByText('cand.dev · Developer')).toBeInTheDocument();
    expect(screen.queryByText(`이름 확인 불가 · ${ACTOR_C} · User`)).not.toBeInTheDocument();
  });

  it('shows «이름 확인 불가» for assigned actors when workspace actors read fails', () => {
    render(
      <VocPermissionEditor
        row={ROW}
        state={makeState({ people: [ACTOR_MISSING], isError: true })}
      />,
    );

    const table = screen.getByRole('table');
    expect(within(table).getByText('이름 확인 불가')).toBeInTheDocument();
    expect(table.textContent).not.toContain('사용자 ·');
    expect(table.textContent).not.toContain(ACTOR_MISSING);
  });

  it('distinguishes two unresolved assigned people after a failed read and removes the chosen ID', () => {
    const state = makeState({ people: [ACTOR_A, ACTOR_B], isError: true });
    render(<VocPermissionEditor row={ROW} state={state} />);

    const table = screen.getByRole('table');
    expect(within(table).getByText(`이름 확인 불가 · ${ACTOR_A}`)).toBeInTheDocument();
    expect(within(table).getByText(`이름 확인 불가 · ${ACTOR_B}`)).toBeInTheDocument();

    fireEvent.click(within(table).getByRole('button', { name: `이름 확인 불가 · ${ACTOR_B} 제거` }));
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_A] });

    fireEvent.click(within(table).getByRole('button', { name: `이름 확인 불가 · ${ACTOR_A} 제거` }));
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_B] });
  });

  it('distinguishes two same-named candidates, keeps a single distinct person suffix-free, and adds the chosen ID', () => {
    const state = makeState({
      people: [],
      actors: [
        { id: ACTOR_A, display_name: '김민수', email: 'minsu-a@example.test', role_level: 'user', actor_type: 'internal_member' },
        { id: ACTOR_B, display_name: '김민수', email: 'minsu-b@example.test', role_level: 'developer', actor_type: 'internal_member' },
        { id: ACTOR_C, display_name: '박지은', email: 'jieun@example.test', role_level: 'user', actor_type: 'internal_member' },
      ],
    });
    render(<VocPermissionEditor row={ROW} state={state} />);

    expect(screen.getByText(`김민수 · ${ACTOR_A} · User`)).toBeInTheDocument();
    expect(screen.getByText(`김민수 · ${ACTOR_B} · Developer`)).toBeInTheDocument();
    expect(screen.getByText('박지은 · User')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '박지은 추가' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(ACTOR_C);

    fireEvent.click(screen.getByRole('button', { name: `김민수 · ${ACTOR_B} 추가` }));
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_B] });

    fireEvent.click(screen.getByRole('button', { name: `김민수 · ${ACTOR_A} 추가` }));
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_A] });
  });

  it('disambiguates colliding names across assigned people and candidates together, while keeping non-colliding single people suffix-free', () => {
    const state = makeState({
      people: [ACTOR_A],
      actors: [
        { id: ACTOR_A, display_name: '김민수', email: 'minsu-a@example.test', role_level: 'user', actor_type: 'internal_member' },
        { id: ACTOR_B, display_name: '김민수', email: 'minsu-b@example.test', role_level: 'developer', actor_type: 'internal_member' },
        { id: ACTOR_C, display_name: '이지훈', email: 'jihun@example.test', role_level: 'user', actor_type: 'internal_member' },
      ],
    });
    render(<VocPermissionEditor row={ROW} state={state} />);

    const table = screen.getByRole('table');
    expect(within(table).getByText(`김민수 · ${ACTOR_A}`)).toBeInTheDocument();
    expect(screen.getByText(`김민수 · ${ACTOR_B} · Developer`)).toBeInTheDocument();
    expect(screen.getByText('이지훈 · User')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(ACTOR_C);

    fireEvent.click(within(table).getByRole('button', { name: `김민수 · ${ACTOR_A} 제거` }));
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [] });

    fireEvent.click(screen.getByRole('button', { name: `김민수 · ${ACTOR_B} 추가` }));
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_A, ACTOR_B] });
  });

  it('keeps three choices distinct as candidates when one text equals another extended text, and adds each chosen ID', () => {
    const state = makeState({
      people: [],
      actors: [
        { id: ACTOR_A, display_name: 'Kim', email: 'kim-a@example.test', role_level: 'user', actor_type: 'internal_member' },
        { id: ACTOR_B, display_name: 'Kim', email: 'kim-b@example.test', role_level: 'developer', actor_type: 'internal_member' },
        { id: ACTOR_C, display_name: `Kim · ${ACTOR_A}`, email: 'kim-c@example.test', role_level: 'user', actor_type: 'internal_member' },
      ],
    });
    render(<VocPermissionEditor row={ROW} state={state} />);

    const addA = screen.getByRole('button', { name: `Kim · ${ACTOR_A} 추가` });
    const addB = screen.getByRole('button', { name: `Kim · ${ACTOR_B} 추가` });
    const addC = screen.getByRole('button', { name: `Kim · ${ACTOR_A} · ${ACTOR_C} 추가` });
    expect(addA).toBeEnabled();
    expect(addB).toBeEnabled();
    expect(addC).toBeEnabled();
    expect(document.body.textContent).not.toContain(`Kim · ${ACTOR_A} · ${ACTOR_A}`);

    fireEvent.click(addC);
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_C] });
    fireEvent.click(addA);
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_A] });
  });

  it('keeps three choices distinct as assigned people when one text equals another extended text, and removes each chosen ID', () => {
    const state = makeState({
      people: [ACTOR_A, ACTOR_B, ACTOR_C],
      actors: [
        { id: ACTOR_A, display_name: 'Kim', email: 'kim-a@example.test', role_level: 'user', actor_type: 'internal_member' },
        { id: ACTOR_B, display_name: 'Kim', email: 'kim-b@example.test', role_level: 'developer', actor_type: 'internal_member' },
        { id: ACTOR_C, display_name: `Kim · ${ACTOR_A}`, email: 'kim-c@example.test', role_level: 'user', actor_type: 'internal_member' },
      ],
    });
    render(<VocPermissionEditor row={ROW} state={state} />);

    const table = screen.getByRole('table');
    const removeA = within(table).getByRole('button', { name: `Kim · ${ACTOR_A} 제거` });
    const removeB = within(table).getByRole('button', { name: `Kim · ${ACTOR_B} 제거` });
    const removeC = within(table).getByRole('button', { name: `Kim · ${ACTOR_A} · ${ACTOR_C} 제거` });
    expect(removeA).toBeEnabled();
    expect(removeB).toBeEnabled();
    expect(removeC).toBeEnabled();
    expect(table.textContent).not.toContain(`Kim · ${ACTOR_A} · ${ACTOR_A}`);

    fireEvent.click(removeC);
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_A, ACTOR_B] });
    fireEvent.click(removeA);
    expect(state.change).toHaveBeenLastCalledWith(SYSTEM_ID, { mode: 'restricted', people: [ACTOR_B, ACTOR_C] });
  });
});
