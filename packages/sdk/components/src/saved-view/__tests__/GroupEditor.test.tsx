import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { GroupMember, ViewGroupEntry } from '@ap/contracts';
import { GroupEditor, type GroupEditorProps } from '../GroupEditor';

afterEach(cleanup);

it('visibly distinguishes choices whose text becomes equal and preserves the other row', async () => {
  const people: GroupMember[] = [
    { userId: 'sample-a', displayName: 'Alex', affiliation: 'Studio' },
    { userId: 'sample-b', displayName: 'Alex', affiliation: 'Studio' },
    { userId: 'sample-c', displayName: 'Riley', affiliation: 'Lab' },
  ];
  render(<Harness searchPeople={async () => people} />);
  await userEvent.type(screen.getByLabelText('멤버 검색'), 'a');

  const results = within(screen.getByRole('list', { name: '검색 결과' }));
  expect(await results.findByText('Riley')).toBeVisible();
  expect(results.getByText('Lab')).toHaveClass('text-text-secondary');
  expect(results.getByText((_, notation) => notation?.textContent === 'Alex Studio · sample-a', { selector: 'span' })).toBeVisible();
  expect(results.getByText((_, notation) => notation?.textContent === 'Alex Studio · sample-b', { selector: 'span' })).toBeVisible();
});

const kim1: GroupMember = { userId: 'u1', displayName: '김민수', affiliation: '포토 1공정' };
const kim2: GroupMember = { userId: 'u2', displayName: '김민수', affiliation: '식각 2공정' };
const me: GroupMember = { userId: 'me', displayName: '나', affiliation: '포토 1공정' };
const entryOf = (name: string, members: GroupMember[], kind: 'custom' | 'org-team' = 'custom'): ViewGroupEntry => ({
  group: { id: 'g1', kind, name, memberCount: members.length, managerIds: ['me'] },
  members,
  capabilities: { canView: true, canEditMembers: kind === 'custom', canRename: kind === 'custom', canDelete: kind === 'custom' },
});

it('shows distinct row text for choices whose text becomes equal', async () => {
  const people: GroupMember[] = [
    { userId: 'sample-a', displayName: 'Alex', affiliation: 'Studio' },
    { userId: 'sample-b', displayName: 'Alex Studio', affiliation: '' },
  ];
  const selected = { ...people[0]!, affiliation: 'Lab' };
  render(<Harness entry={entryOf('Sample Group', [selected])} searchPeople={async () => people} />);
  await userEvent.type(screen.getByLabelText('멤버 검색'), 'a');

  const results = within(screen.getByRole('list', { name: '검색 결과' }));
  expect(await results.findByText((_, notation) => notation?.textContent === 'Alex Studio · sample-a', { selector: 'span' })).toBeVisible();
  expect(results.getByText((_, notation) => notation?.textContent === 'Alex Studio · sample-b', { selector: 'span' })).toBeVisible();
  expect(results.getByRole('checkbox', { name: 'Alex Studio · sample-a' })).toBeChecked();
  expect(screen.getByRole('button', { name: 'Alex Studio · sample-a 제거' })).toBeVisible();
});

function Harness(extra: Partial<GroupEditorProps>) {
  const [open, setOpen] = useState(true);
  return <GroupEditor open={open} onOpenChange={setOpen} currentUserId="me" searchPeople={async () => [kim1, kim2]}
    onCreate={async input => ({ ok: true, value: entryOf(input.name, []) })} onUpdate={async (_id, patch) => ({ ok: true, value: entryOf(patch.name ?? 'x', []) })} onDone={() => {}} {...extra} />;
}

it('starts a new group with no members chosen and tells manager apart from member', () => {
  render(<Harness />);
  expect(screen.getByText('아직 고른 멤버가 없습니다.')).toBeTruthy();
  expect(screen.getByTestId('group-role').textContent).toContain('관리 권한: 있음');
  expect(screen.getByTestId('group-role').textContent).toContain('멤버: 포함 안 됨');
});

it('shows affiliation for same-named people and gives chip remove buttons a name and a 24px+ target', async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.type(screen.getByLabelText('멤버 검색'), '김');
  expect(await screen.findByLabelText('김민수 포토 1공정')).toBeTruthy();
  expect(screen.getByLabelText('김민수 식각 2공정')).toBeTruthy();
  await user.click(screen.getByLabelText('김민수 포토 1공정'));
  const remove = screen.getByRole('button', { name: '김민수 포토 1공정 제거' });
  expect(remove.className).toMatch(/\bw-7\b/);
  expect(remove.className).toMatch(/\bh-7\b/);
});

it('creates with only the explicitly chosen members and reports it as created', async () => {
  const user = userEvent.setup();
  const onCreate = vi.fn(async (input: { name: string; memberIds: string[] }) => ({ ok: true as const, value: entryOf(input.name, [kim1]) }));
  const onDone = vi.fn();
  render(<Harness onCreate={onCreate} onDone={onDone} />);
  await user.type(screen.getByLabelText('그룹 이름'), '교대조');
  await user.type(screen.getByLabelText('멤버 검색'), '김');
  await user.click(await screen.findByLabelText('김민수 포토 1공정'));
  await user.click(screen.getByRole('button', { name: '그룹 만들기' }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(onCreate).toHaveBeenCalledWith({ name: '교대조', memberIds: ['u1'] });
  expect(onDone.mock.calls[0]?.[1]).toBe('created');
});

it('keeps the typed name and members when the save fails', async () => {
  const user = userEvent.setup();
  render(<Harness initialMembers={[kim1]} onCreate={async () => ({ ok: false, reason: 'unavailable' })} />);
  await user.type(screen.getByLabelText('그룹 이름'), '교대조');
  await user.click(screen.getByRole('button', { name: '그룹 만들기' }));
  expect((await screen.findByRole('alert')).textContent).toContain('저장하지 못했습니다');
  expect((screen.getByLabelText('그룹 이름') as HTMLInputElement).value).toBe('교대조');
  expect(within(screen.getByRole('list', { name: '선택한 멤버' })).getByRole('listitem')).toHaveTextContent('김민수 포토 1공정');
});

it('edits an existing group by sending only the rename and the member diff', async () => {
  const user = userEvent.setup();
  const onUpdate = vi.fn(async (_id: string, _patch: object) => ({ ok: true as const, value: entryOf('새 이름', [kim2]) }));
  render(<Harness entry={entryOf('교대조', [kim1])} onUpdate={onUpdate} />);
  const name = screen.getByLabelText('그룹 이름');
  await user.clear(name);
  await user.type(name, '새 이름');
  await user.click(screen.getByRole('button', { name: '김민수 포토 1공정 제거' }));
  await user.type(screen.getByLabelText('멤버 검색'), '김');
  await user.click(await screen.findByLabelText('김민수 식각 2공정'));
  await user.click(screen.getByRole('button', { name: '변경 저장' }));
  await waitFor(() => expect(onUpdate).toHaveBeenCalled());
  expect(onUpdate.mock.calls[0]).toEqual(['g1', { name: '새 이름', addMembers: ['u2'], removeMembers: ['u1'] }]);
});

it('does not let anyone edit the members of an org team', () => {
  render(<Harness entry={entryOf('포토팀', [kim1], 'org-team')} />);
  expect(screen.getByText('조직 팀은 멤버를 편집할 수 없습니다.')).toBeTruthy();
  expect(screen.queryByLabelText('멤버 검색')).toBeNull();
  expect(screen.queryByRole('button', { name: /제거$/ })).toBeNull();
});

// ---- FIX1 regression test (C3) ----
it('treats a rejected save as a failure: shows it, keeps the input and lets the save be retried', async () => {
  const user = userEvent.setup();
  let calls = 0;
  const onCreate = vi.fn(async (input: { name: string; memberIds: string[] }) => { if (++calls === 1) throw new Error('network'); return { ok: true as const, value: entryOf(input.name, []) }; });
  const onDone = vi.fn();
  render(<Harness onCreate={onCreate} onDone={onDone} />);
  await user.type(screen.getByLabelText('그룹 이름'), '교대조');
  await user.click(screen.getByRole('button', { name: '그룹 만들기' }));
  expect((await screen.findByRole('alert')).textContent).toContain('저장하지 못했습니다');
  expect((screen.getByLabelText('그룹 이름') as HTMLInputElement).value).toBe('교대조');
  const save = screen.getByRole('button', { name: '그룹 만들기' }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  await user.click(save);
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
});

it.each(['conflict', 'forbidden', 'unavailable', 'invalid'] as const)('renders English group controls and %s refusal', async reason => {
  render(<Harness lang="en" onCreate={async () => ({ ok: false, reason })} />);
  await userEvent.type(screen.getByLabelText('Group name'), 'New group');
  await userEvent.click(screen.getByRole('button', { name: 'Create group' }));
  expect(await screen.findByRole('alert')).not.toHaveTextContent(/[가-힣]/);
  expect(screen.getByRole('dialog')).not.toHaveTextContent(/[가-힣]/);
});

it.each([
  ['blank', ''],
  ['whitespace-only', '   '],
  ['bare UUID', '11111111-1111-4111-8111-111111111111'],
] as const)('validates %s displayName in member search results (late response) and member chips without leaking Korean in en mode', async (_kind, rawName) => {
  const user = userEvent.setup();
  let resolveSearch!: (list: GroupMember[]) => void;
  const searchPeople = vi.fn(() => new Promise<GroupMember[]>(resolve => { resolveSearch = resolve; }));
  const member: GroupMember = { userId: '22222222-2222-4222-8222-222222222222', displayName: rawName, affiliation: 'Photo' };
  render(<Harness lang="en" searchPeople={searchPeople} />);
  await user.type(screen.getByLabelText('Search members'), 'a');
  expect(screen.getByText('Searching…')).toBeTruthy();

  resolveSearch([member]);
  const checkbox = await screen.findByRole('checkbox', { name: 'Name unavailable Photo' });
  expect(checkbox).toBeTruthy();
  const rowText = checkbox.closest('label')?.textContent ?? '';
  expect(rowText).toContain('Name unavailable');
  expect(rowText).not.toContain('11111111-1111-4111-8111-111111111111');
  expect(screen.getByRole('dialog')).not.toHaveTextContent(/[가-힣]/);

  await user.click(checkbox);
  expect(screen.getByRole('button', { name: 'Name unavailable Photo Remove' })).toBeTruthy();
});

const uuidA = '11111111-1111-4111-8111-111111111111';
const uuidB = '22222222-2222-4222-8222-222222222222';

it('distinguishes choices whose text becomes equal and saves the chosen member id', async () => {
  const user = userEvent.setup();
  const onCreate = vi.fn(async (input: { name: string; memberIds: string[] }) => ({ ok: true as const, value: entryOf(input.name, []) }));
  const personA: GroupMember = { userId: uuidA, displayName: '김민수', affiliation: '포토 1공정' };
  const personB: GroupMember = { userId: uuidB, displayName: '김민수', affiliation: '포토 1공정' };
  render(<Harness searchPeople={async () => [personA, personB]} onCreate={onCreate} />);
  await user.type(screen.getByLabelText('멤버 검색'), '김');

  expect(await screen.findByRole('checkbox', { name: `김민수 포토 1공정 · ${uuidA}` })).toBeTruthy();
  const checkboxB = screen.getByRole('checkbox', { name: `김민수 포토 1공정 · ${uuidB}` });
  await user.click(checkboxB);

  const selectedList = screen.getByRole('list', { name: '선택한 멤버' });
  expect(within(selectedList).getByText((_, item) => item?.textContent === `김민수 포토 1공정 · ${uuidB}`, { selector: 'li' })).toBeTruthy();
  expect(within(selectedList).getByRole('button', { name: `김민수 포토 1공정 · ${uuidB} 제거` })).toBeTruthy();

  await user.type(screen.getByLabelText('그룹 이름'), '동명이인조');
  await user.click(screen.getByRole('button', { name: '그룹 만들기' }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: '동명이인조', memberIds: [uuidB] }));
});

it('distinguishes unnamed choices whose text becomes equal and saves the chosen member id, while one alone shows no id', async () => {
  const user = userEvent.setup();
  const onCreate = vi.fn(async (input: { name: string; memberIds: string[] }) => ({ ok: true as const, value: entryOf(input.name, []) }));
  const alone: GroupMember = { userId: uuidA, displayName: '김민수', affiliation: '포토 1공정' };
  const unnamedA: GroupMember = { userId: uuidA, displayName: '   ', affiliation: '포토 1공정' };
  const unnamedB: GroupMember = { userId: uuidB, displayName: uuidB, affiliation: '포토 1공정' };
  render(<Harness searchPeople={async query => (query === '단독' ? [alone] : [unnamedA, unnamedB])} onCreate={onCreate} />);

  const search = screen.getByLabelText('멤버 검색');
  await user.type(search, '단독');
  expect(await screen.findByRole('checkbox', { name: '김민수 포토 1공정' })).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: new RegExp(uuidA) })).toBeNull();

  await user.clear(search);
  await user.type(search, '둘');
  expect(await screen.findByRole('checkbox', { name: `이름 확인 불가 포토 1공정 · ${uuidA}` })).toBeTruthy();
  const checkboxB = screen.getByRole('checkbox', { name: `이름 확인 불가 포토 1공정 · ${uuidB}` });
  await user.click(checkboxB);

  const selectedList = screen.getByRole('list', { name: '선택한 멤버' });
  expect(within(selectedList).getByText((_, item) => item?.textContent === `이름 확인 불가 포토 1공정 · ${uuidB}`, { selector: 'li' })).toBeTruthy();
  expect(within(selectedList).getByRole('button', { name: `이름 확인 불가 포토 1공정 · ${uuidB} 제거` })).toBeTruthy();

  await user.type(screen.getByLabelText('그룹 이름'), '미확인조');
  await user.click(screen.getByRole('button', { name: '그룹 만들기' }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: '미확인조', memberIds: [uuidB] }));
});
