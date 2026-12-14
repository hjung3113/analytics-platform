import type { GroupMember, ViewGroupEntry } from '@ap/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { GroupEditor } from '../GroupEditor';
import { ShareTargetPicker } from '../ShareTargetPicker';

const SEED = 0x4085a419;
const TRIALS = 150;
const ISOLATED = { userId: 'isolated', displayName: 'Isolated Person', affiliation: 'Independent Team' };
const NAMES = ['Alex', 'Alex (Studio)', 'Alex  (Studio)', ' Alex ', 'Alex Studio', 'Studio (B)',
  '김민수', '김민수'.normalize('NFD'), 'alex.kim', 'alex.kim@corp.example', '01234567-89ab-4def-8123-456789abcdef'];
const AFFILIATIONS = ['', 'Studio', ' Studio ', 'Studio (B)'];

afterEach(cleanup);

function* trials() {
  let state = SEED;
  const next = (length: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % length;
  };

  for (let trial = 0; trial < TRIALS; trial += 1) {
    const accounts = [
      { userId: 'alex.kim', displayName: 'Alex', affiliation: 'Studio' },
      { userId: 'c1000000-0000-4000-8000-000000000001', displayName: 'Alex (Studio)', affiliation: '' },
      ...Array.from({ length: 2 + next(3) }, (_, index) => {
        const userId = next(2) ? `member.${index}@example.test` : `c2000000-0000-4000-8000-00000000000${index}`;
        const names = [...NAMES, userId];
        return { userId, displayName: names[next(names.length)]!, affiliation: AFFILIATIONS[next(AFFILIATIONS.length)]! };
      }),
    ];
    const selected = accounts.filter((_, index) => index === 0 || next(2) === 0)
      .map(member => ({ ...member, displayName: 'Previous Name', affiliation: 'Previous Team' }));
    yield { trial, results: [...accounts, ISOLATED], selected: [...selected, ISOLATED] };
  }
}

const saveUnused = async (): Promise<never> => { throw new Error('Unexpected save'); };

const DIALOGS = [
  {
    search: '멤버 검색',
    chosen: '선택한 멤버',
    render: (results: GroupMember[], selected: GroupMember[], search = async (_query: string) => results) => {
      const entry: ViewGroupEntry = {
        group: { id: 'sample', kind: 'custom', name: 'Sample Group', memberCount: selected.length, managerIds: ['me'] },
        capabilities: { canView: true, canRename: true, canEditMembers: true, canDelete: true },
        members: selected,
      };
      return render(<GroupEditor open onOpenChange={() => {}} entry={entry} currentUserId="me"
        searchPeople={search} onCreate={saveUnused} onUpdate={saveUnused} onDone={() => {}} />);
    },
  },
  {
    search: '사람 검색',
    chosen: '선택한 사람',
    render: (results: GroupMember[], selected: GroupMember[], search = async (_query: string) => results) => render(<ShareTargetPicker open onOpenChange={() => {}}
      value={{ mode: 'people', people: selected, groupIds: [] }} groups={{ status: 'ready', entries: [], retry: () => {} }}
      currentUserId="me" searchPeople={search} onCreateGroup={saveUnused} onUpdateGroup={saveUnused} onConfirm={saveUnused} />),
  },
];

function words(text: string) {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function accessibleName(item: HTMLElement, role: 'checkbox' | 'button') {
  let name = '';
  within(item).getByRole(role, { name: candidate => { name = candidate; return true; } });
  return name;
}

function choices(listName: string, members: GroupMember[], role: 'checkbox' | 'button') {
  const items = within(screen.getByRole('list', { name: listName })).getAllByRole('listitem');
  expect(items).toHaveLength(members.length);
  return items.map((item, index) => {
    let name = accessibleName(item, role);
    const text = item.textContent ?? '';
    if (role === 'button') {
      expect(name).toMatch(/ 제거$/);
      name = name.replace(/ 제거$/, '');
    }
    return { id: members[index]!.userId, text, name, item };
  });
}

it.each(DIALOGS)(`keeps choices distinct and uses one notation in $search (seed 0x${SEED.toString(16)})`, async dialog => {
  for (const { trial, results, selected } of trials()) {
    const { unmount } = dialog.render(results, selected);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(dialog.search), { target: { value: 'sample' } });
    });
    const rows = choices('검색 결과', results, 'checkbox');
    const chips = choices(dialog.chosen, selected, 'button');
    const visible = new Map<string, string>();
    const accessible = new Map<string, string>();
    const byId = new Map<string, string>();

    for (const { id, text, name } of [...rows, ...chips]) {
      const context = `trial ${trial}, ${id}`;
      const visibleKey = words(text);
      const nameKey = words(name);
      expect(visible.get(visibleKey) ?? id, `${context}: visible ${visibleKey}`).toBe(id);
      expect(accessible.get(nameKey) ?? id, `${context}: accessible ${nameKey}`).toBe(id);
      visible.set(visibleKey, id);
      accessible.set(nameKey, id);
    }
    for (const { id, text, name } of [...rows, ...chips]) {
      expect(words(name), `trial ${trial}, ${id}: accessible and visible text`).toBe(words(text));
      expect(text, `trial ${trial}, ${id}: row and chip text`).toBe(byId.get(id) ?? text);
      byId.set(id, text);
    }

    const isolated = rows.at(-1)!;
    expect(isolated.text).toBe('Isolated Person Independent Team');
    expect(within(isolated.item).getByText('Independent Team')).toHaveClass('text-text-secondary');
    unmount();
  }
}, 30_000);

it.each(DIALOGS)('distinguishes duplicate selectable people and keeps selection by ID in $search', async dialog => {
  const first = { userId: 'person-1', displayName: '김민수', affiliation: '포토', disambiguation: 'minsu.kim' };
  const second = { ...first, userId: 'person-2', disambiguation: 'minsu.second' };
  dialog.render([first, second], []);
  const search = screen.getByLabelText(dialog.search);
  await act(async () => { fireEvent.change(search, { target: { value: '김민수' } }); });
  const pick = screen.getByRole('checkbox', { name: '김민수 포토 · minsu.second' });
  pick.focus();
  fireEvent.keyDown(pick, { key: ' ' });
  fireEvent.keyUp(pick, { key: ' ' });
  // JSDOM does not synthesize the native spacebar click.
  fireEvent.click(pick);
  fireEvent.change(search, { target: { value: '' } });
  expect(within(screen.getByRole('list', { name: dialog.chosen })).getByRole('button', {
    name: '김민수 포토 · minsu.second 제거',
  })).toBeInTheDocument();
});

it.each(DIALOGS)('adds a suffix only to simultaneously visible duplicate labels in $search', dialog => {
  const first = { userId: 'person-1', displayName: '김민수', affiliation: '포토', disambiguation: 'minsu.kim' };
  const second = { ...first, userId: 'person-2', disambiguation: 'minsu.second' };
  for (const member of [first, second]) {
    const { unmount } = dialog.render([], [member]);
    expect(within(screen.getByRole('list', { name: dialog.chosen })).getByRole('button', {
      name: '김민수 포토 제거',
    })).toBeInTheDocument();
    unmount();
  }
});

it.each(DIALOGS)('shows a confirmed full address once when it extends the projected login name in $search', async dialog => {
  const first = { userId: 'person-1', displayName: 'minsu', affiliation: '포토', disambiguation: 'minsu@first.test' };
  const second = { ...first, userId: 'person-2', disambiguation: 'minsu@second.test' };
  dialog.render([first, second], []);
  await act(async () => { fireEvent.change(screen.getByLabelText(dialog.search), { target: { value: 'minsu' } }); });
  expect(screen.getByRole('checkbox', { name: 'minsu@first.test 포토' })).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'minsu@second.test 포토' })).toBeInTheDocument();
});

it.each(DIALOGS)('keeps held and refreshed people distinct in $search', async dialog => {
  const first = { userId: 'person-1', displayName: 'Kim', affiliation: '', disambiguation: 'alice' };
  const second = { ...first, userId: 'person-2', disambiguation: 'bob' };
  const peer = { ...second, displayName: 'Kim · alice', disambiguation: 'charlie' };
  const refreshed = { ...first, displayName: 'Park', disambiguation: 'new' };
  dialog.render([], [], async query => {
    if (query === 'Kim') return [first, second];
    return query === 'peer' ? [peer] : [refreshed];
  });
  const type = (value: string) => act(async () => { fireEvent.change(screen.getByLabelText(dialog.search), { target: { value } }); });
  const chosen = () => within(screen.getByRole('list', { name: dialog.chosen }));
  await type('Kim');
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Kim · alice' }));
  await type('');
  expect(chosen().getByRole('button', { name: 'Kim · alice 제거' })).toBeInTheDocument();
  await type('peer');
  const option = await screen.findByRole('checkbox');
  const chip = chosen().getByRole('button');
  expect(chip.getAttribute('aria-label')).not.toBe(`${option.getAttribute('aria-label')} 제거`);
  await type('refresh');
  expect(await screen.findByRole('checkbox', { name: 'Park', checked: true })).toBeInTheDocument();
  expect(chosen().getByRole('button', { name: 'Park 제거' })).toBeInTheDocument();
  await type('');
  expect(chosen().getByRole('button', { name: 'Park 제거' })).toBeInTheDocument();
});

it('carries a single confirmed choice into the nested group and submits its exact ID', async () => {
  const first = { userId: 'person-1', displayName: 'Kim', affiliation: '', disambiguation: 'alice' };
  const second = { ...first, userId: 'person-2', disambiguation: 'bob' };
  const submitted: string[][] = [];
  render(<ShareTargetPicker open onOpenChange={() => {}}
    value={{ mode: 'people', people: [], groupIds: [] }} groups={{ status: 'ready', entries: [], retry: () => {} }}
    currentUserId="me" searchPeople={async () => [first, second]}
    onCreateGroup={async ({ memberIds }) => { submitted.push(memberIds); return { ok: false, reason: 'unavailable' }; }}
    onUpdateGroup={saveUnused} onConfirm={saveUnused} />);
  fireEvent.change(screen.getByLabelText('사람 검색'), { target: { value: 'Kim' } });
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Kim · alice' }));
  fireEvent.change(screen.getByLabelText('사람 검색'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: '사람 목록을 그룹으로 저장' }));
  const editor = await screen.findByRole('dialog', { name: '새 그룹 만들기' });
  expect(within(editor).getByRole('button', { name: 'Kim · alice 제거' })).toBeInTheDocument();
  fireEvent.change(within(editor).getByLabelText('그룹 이름'), { target: { value: 'Test group' } });
  await act(async () => { fireEvent.click(within(editor).getByRole('button', { name: '그룹 만들기' })); });
  expect(submitted).toEqual([[first.userId]]);
});

it('uses the projected member name and full collision values in the group editor', () => {
  const member = { userId: 'person-1', displayName: 'old@example.test', affiliation: 'Ops',
    personDisplayName: 'Na', disambiguation: 'Na@first.test' };
  DIALOGS[0]!.render([], [member, { ...member, userId: 'person-2', disambiguation: 'Na@second.test' }]);
  const selected = within(screen.getByRole('list', { name: '선택한 멤버' }));
  expect(selected.getByRole('button', { name: 'Na@first.test Ops 제거' })).toBeInTheDocument();
  expect(selected.getByRole('button', { name: 'Na@second.test Ops 제거' })).toBeInTheDocument();
  expect(selected.queryByText('old@example.test')).toBeNull();
});
