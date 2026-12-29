import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { GroupMember } from '@ap/contracts';
import { GroupEditor } from '../GroupEditor';
import { ShareTargetPicker, type ShareGroupsState } from '../ShareTargetPicker';

afterEach(cleanup);

const members: GroupMember[] = [
  { userId: 'u1', displayName: '김민수', affiliation: '포토 1' },
  { userId: 'u2', displayName: '이서연', affiliation: '식각 2' },
  { userId: 'u3', displayName: '박지훈', affiliation: '증착 3' },
];

const groups: ShareGroupsState = { status: 'ready', entries: [], retry: () => {} };

describe('ShareTargetPicker row focus (#5063)', () => {
  it('moves focus to next person, previous person, and search input', async () => {
    function Harness() {
      const [open, setOpen] = useState(true);
      return <ShareTargetPicker open={open} onOpenChange={setOpen} value={{ mode: 'people', people: members, groupIds: [] }} groups={groups}
        currentUserId="me" searchPeople={async () => []}
        onCreateGroup={async () => ({ ok: false, reason: 'invalid' })} onUpdateGroup={async () => ({ ok: false, reason: 'invalid' })} onConfirm={() => {}} />;
    }
    render(<Harness />);
    const mid = screen.getByRole('button', { name: /이서연.*제거/ });
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /박지훈.*제거/ }));

    const last = screen.getByRole('button', { name: /박지훈.*제거/ });
    last.focus();
    await act(async () => { fireEvent.click(last); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /김민수.*제거/ }));

    const only = screen.getByRole('button', { name: /김민수.*제거/ });
    only.focus();
    await act(async () => { fireEvent.click(only); });
    expect(document.activeElement).toBe(screen.getByLabelText('사람 검색'));
  });
});

describe('GroupEditor row focus (#5063)', () => {
  it('moves focus to the next member, the previous one, and the search input', async () => {
    render(<GroupEditor open onOpenChange={() => {}} currentUserId="me" searchPeople={async () => []} onDone={() => {}}
      entry={{ group: { id: 'g1', kind: 'custom', name: 'Sample', memberCount: members.length, managerIds: ['me'] }, members,
        capabilities: { canView: true, canEditMembers: true, canRename: true, canDelete: true } }}
      onCreate={async () => ({ ok: false, reason: 'invalid' })} onUpdate={async () => ({ ok: false, reason: 'invalid' })} />);
    const remove = (name: RegExp) => screen.getByRole('button', { name });
    const press = async (name: RegExp) => { remove(name).focus(); await act(async () => { fireEvent.click(remove(name)); }); };
    await press(/이서연.*제거/);
    expect(document.activeElement).toBe(remove(/박지훈.*제거/));
    await press(/박지훈.*제거/);
    expect(document.activeElement).toBe(remove(/김민수.*제거/));
    await press(/김민수.*제거/);
    expect(document.activeElement).toBe(screen.getByLabelText('멤버 검색'));
  });
});
