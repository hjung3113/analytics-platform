import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VocPermissionEditor } from '../VocPermissionEditor';
import type { SystemPermissionRow } from '../VocPermissions';
import type { useVocPermissions } from '../useVocPermissions';

type Console = ReturnType<typeof useVocPermissions>;

const SYSTEM_ID = '00000000-0000-4000-8000-000000000002';
const ACTORS = [
  { id: '11111111-1111-4111-8111-111111111111', display_name: '김민수', email: 'a@example.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
  { id: '22222222-2222-4222-8222-222222222222', display_name: '이서연', email: 'b@example.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
  { id: '33333333-3333-4333-8333-333333333333', display_name: '박지훈', email: 'c@example.test', role_level: 'user' as const, actor_type: 'internal_member' as const },
];
const ROW: SystemPermissionRow = { key: SYSTEM_ID, id: SYSTEM_ID, name: '생산 분석', kind: 'space', platform: false, archived: false };

afterEach(cleanup);

function Harness() {
  const [people, setPeople] = useState(ACTORS.map(a => a.id));
  const state = {
    ready: true,
    busy: false,
    drafts: { [SYSTEM_ID]: { mode: 'restricted' as const, people } },
    errors: {},
    known: () => true,
    saved: () => ({ mode: 'restricted' as const, people: ACTORS.map(a => a.id) }),
    scopedGrants: () => [],
    change: (_id: string, next: { people: string[] }) => setPeople(next.people),
    clearDraft: vi.fn(),
    save: vi.fn(),
    refresh: vi.fn(),
    actors: { actors: ACTORS, isPending: false, isError: false, refetch: vi.fn() },
  } as unknown as Console;
  return <VocPermissionEditor row={ROW} state={state} />;
}

describe('VocPermissionEditor row focus (#5063)', () => {
  it('moves focus to the next row, previous row, and search input when removing people', async () => {
    render(<Harness />);
    const mid = screen.getByRole('button', { name: '이서연 제거' });
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '박지훈 제거' }));

    const last = screen.getByRole('button', { name: '박지훈 제거' });
    last.focus();
    await act(async () => { fireEvent.click(last); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '김민수 제거' }));

    const only = screen.getByRole('button', { name: '김민수 제거' });
    only.focus();
    await act(async () => { fireEvent.click(only); });
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '추가할 사람 이름 검색' }));
  });
});
