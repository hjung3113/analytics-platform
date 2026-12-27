import { StrictMode, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import type { SavedView, SavedViewEntry, SavedViewListItem, ViewCapabilities } from '@ap/contracts';
import { ViewSelector, type ViewSelectorProps } from '../ViewSelector';
import { SaveViewDialog } from '../SaveViewDialog';

afterEach(cleanup);

const caps = (over: Partial<ViewCapabilities> = {}): ViewCapabilities => ({ canView: true, canCopy: true, canEdit: true, canShare: true, canApprove: false, canRevoke: false, ...over });
const entry = (id: string, name: string, over: Partial<SavedView> = {}, c: Partial<ViewCapabilities> = {}): SavedViewEntry => ({
  view: { id, schemaVersion: 1, kind: 'condition-set', name, ownerId: 'me', version: 1, updatedAt: 0, context: { relativePeriod: { hours: 24 }, roomNames: ['a'] }, visibility: { kind: 'private' }, approval: 'none', ...over } as SavedView,
  capabilities: caps(c),
});
const VIEWS: SavedViewListItem[] = [
  entry('a', 'Alpha'),
  entry('b', 'Beta shared', { ownerId: 'other', visibility: { kind: 'groups', groupIds: ['g1', 'g2'] } }, { canEdit: false, reason: '소유자만 수정할 수 있습니다' }),
  entry('c', 'Gamma lead', { ownerId: 'other', visibility: { kind: 'official' }, approval: 'approved' }, { canEdit: false }),
];

function Harness(over: Partial<ViewSelectorProps> = {}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ViewSelectorProps['filter']>('all');
  return <I18nProvider><ViewSelector views={VIEWS} currentId="a" defaultId="c" state="clean" userId="me" groups={[{ id: 'g1', name: 'Team One' }, { id: 'g2', name: 'Team Two' }]} query={query} onQuery={setQuery} filter={filter} onFilter={setFilter} onSelect={vi.fn()} {...over} /></I18nProvider>;
}
const row = (n: string) => ({ name: new RegExp(`^${n}(?! 동작)`) });
const open = async (user = userEvent.setup()) => { await user.click(screen.getByRole('button', { name: /저장된 뷰/ })); return user; };

describe('ViewSelector', () => {
  it('marks the current view and my default separately', async () => {
    render(<Harness />);
    await open();
    const alpha = screen.getByRole('button', row('Alpha'));
    const gamma = screen.getByRole('button', row('Gamma lead'));
    expect(alpha).toHaveAttribute('aria-current', 'true');
    expect(alpha).not.toHaveTextContent('내 기본');
    expect(gamma).not.toHaveAttribute('aria-current');
    expect(gamma).toHaveTextContent('내 기본');
  });

  it.each([
    ['search miss', { query: 'zzz' }, '조건에 맞는 뷰가 없습니다.', 'status'],
    ['empty list', { views: [] }, '저장된 뷰가 없습니다', 'status'],
    ['loading', { loading: true }, '뷰 목록을 불러오는 중', 'status'],
    ['failure', { error: true }, '뷰 목록을 불러오지 못했습니다.', 'alert'],
  ] as const)('shows the %s state', async (_n, over, text, role) => {
    render(<Harness {...(over as Partial<ViewSelectorProps>)} />);
    await open();
    expect(screen.getByRole(role)).toHaveTextContent(text);
  });

  it('filters by name and by group, and the group filter is named by the group', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);
    await user.type(screen.getByRole('searchbox', { name: '뷰 이름 검색' }), 'beta');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await user.clear(screen.getByRole('searchbox'));
    await user.click(screen.getByRole('button', { name: 'Team Two' }));
    expect(screen.getByRole('button', { name: 'Team Two' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', row('Beta shared'))).toBeVisible();
    expect(screen.queryByRole('button', row('Alpha'))).toBeNull();
  });

  it('separates save actions and allows a new view before any edit', async () => {
    const user = userEvent.setup();
    const onSaveAs = vi.fn();
    render(<Harness onSaveAs={onSaveAs} />);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByRole('menuitem', { name: '현재 뷰에 저장' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('menuitem', { name: '저장본으로 되돌리기' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: '새 뷰로 저장' }));
    expect(onSaveAs).toHaveBeenCalledTimes(1);
  });

  it('uses the current entry prop when the selected view is not in views yet, keeping views for browsing (C6)', async () => {
    const user = userEvent.setup();
    const fresh = entry('fresh', 'Fresh view');
    const onSave = vi.fn();
    render(<Harness currentId="fresh" current={fresh} state="modified" onSave={onSave} />);
    expect(screen.getByRole('button', { name: '저장된 뷰: Fresh view' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '저장' }));
    const saveCurrent = screen.getByRole('menuitem', { name: '현재 뷰에 저장' });
    expect(saveCurrent).not.toHaveAttribute('aria-disabled');
    await user.click(saveCurrent);
    expect(onSave).toHaveBeenCalledTimes(1);
    await open(user);
    expect(screen.queryByRole('button', row('Fresh view'))).toBeNull();
    expect(screen.getByRole('button', row('Alpha'))).toBeVisible();
  });

  it('runs a My Menus selectionRequest for the open view through choose even while the picker list failed, but waits while loading or for another view (C3)', async () => {
    const onSelect = vi.fn();
    let pendingId: string | null = 'a';
    const request = { viewId: 'a', take: () => { const id = pendingId; pendingId = null; return id; }, onSelect };
    const reopens = (id?: string) => id === undefined || id === 'a';
    const { rerender } = render(<Harness views={[]} currentId="a" loading awaitsReopening={reopens} selectionRequest={request} />);
    expect(onSelect).not.toHaveBeenCalled();
    expect(pendingId).toBe('a');

    // A non-reopening pick of another view still waits while the picker list failed.
    let otherId: string | null = 'b';
    const otherReq = { viewId: 'b', take: () => { const id = otherId; otherId = null; return id; }, onSelect };
    rerender(<Harness views={[]} currentId="a" error awaitsReopening={reopens} selectionRequest={otherReq} />);
    expect(onSelect).not.toHaveBeenCalled();
    expect(otherId).toBe('b');

    // A request that does not name its view waits too: it could be a pick of any view.
    const unnamed = { take: otherReq.take, onSelect };
    rerender(<Harness views={[]} currentId="a" error awaitsReopening={reopens} selectionRequest={unnamed} />);
    expect(onSelect).not.toHaveBeenCalled();
    expect(otherId).toBe('b');

    // Picking the open view awaiting reopening goes through choose during list failure.
    rerender(<Harness views={[]} currentId="a" error awaitsReopening={reopens} selectionRequest={request} />);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('a');
    expect(pendingId).toBeNull();
  });

  it('asks before discarding changes for a My Menus selectionRequest while the picker list failed (C3)', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    let pendingId: string | null = 'a';
    const request = { viewId: 'a', take: () => { const id = pendingId; pendingId = null; return id; }, onSelect };
    render(<Harness views={[]} currentId="a" state="modified" error awaitsReopening={id => id === undefined || id === 'a'} selectionRequest={request} />);
    expect(onSelect).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '버리고 이동' }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('offers save, new and revert when the view is modified', async () => {
    const user = userEvent.setup();
    render(<Harness state="modified" />);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByRole('menuitem', { name: '현재 뷰에 저장' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('menuitem', { name: '새 뷰로 저장' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: '저장본으로 되돌리기' })).toBeVisible();
  });

  it('keeps the unblocked save menu labels as text and the clean-state action disabled', async () => {
    render(<Harness />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '저장' }));
    const current = screen.getByRole('menuitem', { name: '현재 뷰에 저장' });
    const copy = screen.getByRole('menuitem', { name: '새 뷰로 저장' });
    for (const action of [current, copy]) {
      expect(action.children).toHaveLength(0);
      expect(action).not.toHaveAttribute('aria-describedby');
    }
    expect(current).toHaveAttribute('aria-disabled', 'true');
    expect(current).toHaveAttribute('data-disabled');
    expect(copy).not.toHaveAttribute('aria-disabled');
    expect(copy).not.toHaveAttribute('data-disabled');
  });

  it('wraps a long block reason inside the menu width and dims the blocked saves (#3105)', async () => {
    const reason = '매핑 초안에 같은 원천 열이 두 번 쓰였습니다. 매핑을 고치거나 서랍을 닫아 되돌린 뒤 저장하세요.';
    render(<Harness state="modified" saveBlock={{ summary: `${reason} 외 1건`, reasons: `${reason}\n두 번째 사유` }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '저장' }));
    const notice = screen.getByText(`${reason} 외 1건`);
    expect(notice).toHaveClass('max-w-64', 'whitespace-normal', 'break-words');
    for (const name of ['현재 뷰에 저장', '새 뷰로 저장']) {
      const action = screen.getByRole('menuitem', { name });
      expect(action).toHaveAttribute('aria-disabled', 'true');
      expect(action).not.toHaveAttribute('data-disabled');
      expect(within(action).getByText(name)).toHaveClass('opacity-50');
    }
    expect(screen.getByRole('menuitem', { name: '저장본으로 되돌리기' }).children).toHaveLength(0);
  });

  it('keeps the unblocked save-and-switch button enabled without block attributes', async () => {
    const user = userEvent.setup();
    render(<Harness state="modified" onSave={vi.fn()} />);
    await open(user);
    await user.click(screen.getByRole('button', row('Beta shared')));
    const save = screen.getByRole('button', { name: '저장하고 이동' });
    expect(save).toBeEnabled();
    expect(save).not.toHaveAttribute('aria-disabled');
    expect(save).not.toHaveAttribute('aria-describedby');
    expect(save).not.toHaveClass('aria-disabled:opacity-50');
  });

  it('keeps revert unavailable until selection is enabled again', async () => {
    const user = userEvent.setup();
    const onRevert = vi.fn();
    const { rerender } = render(<Harness state="modified" selectionDisabled onRevert={onRevert} />);
    await user.click(screen.getByRole('button', { name: '저장' }));
    const revert = screen.getByRole('menuitem', { name: '저장본으로 되돌리기' });
    expect(revert).toHaveAttribute('aria-disabled', 'true');
    await user.click(revert);
    expect(onRevert).not.toHaveBeenCalled();
    rerender(<Harness state="modified" onRevert={onRevert} />);
    await user.click(revert);
    expect(onRevert).toHaveBeenCalledTimes(1);
  });

  it('for a view I cannot edit, only my-copy saving is offered and the reason is read', async () => {
    const user = userEvent.setup();
    render(<Harness currentId="b" state="modified" />);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.queryByRole('menuitem', { name: '현재 뷰에 저장' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: '내 복사본으로 저장' })).toBeVisible();
    expect(screen.getByText('소유자만 수정할 수 있습니다')).toBeVisible();
  });

  it('asks save / discard / cancel before leaving modified changes', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn(); const onSave = vi.fn().mockResolvedValue(undefined);
    render(<Harness state="modified" onSelect={onSelect} onSave={onSave} />);
    await open(user);
    await user.click(screen.getByRole('button', row('Beta shared')));
    const dialog = screen.getByRole('dialog');
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(onSelect).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: /저장된 뷰/ })).toHaveFocus());
    await open(user);
    await user.click(screen.getByRole('button', row('Beta shared')));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '버리고 이동' }));
    expect(onSelect).toHaveBeenCalledWith('b');
    expect(onSave).not.toHaveBeenCalled();
    await open(user);
    await user.click(screen.getByRole('button', row('Gamma lead')));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장하고 이동' }));
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith('c'));
    expect(onSave).toHaveBeenCalled();
  });

  it.each([['current', 'a', '저장하고 이동'], ['copy', 'b', null], ['new', null, null]] as const)('the switch question starts its save when it opens and keeps it when another view opens behind it (%s, #4592)', async (mode, currentId, label) => {
    const user = userEvent.setup();
    const onSelect = vi.fn(); const latest = vi.fn();
    const started = { onSave: vi.fn(), onSaveAs: vi.fn() };
    const onAskSwitch = vi.fn(() => started);
    const handlers = { onSelect, onSave: latest, onSaveAs: latest, onAskSwitch };
    const { rerender } = render(<Harness currentId={currentId} state={mode === 'new' ? 'unsaved' : 'modified'} {...handlers} />);
    await open(user);
    expect(onAskSwitch).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', row('Gamma lead')));
    expect(onAskSwitch).toHaveBeenCalledOnce();
    const save = within(screen.getByRole('dialog')).getAllByRole('button').find(button => button.textContent?.includes('이동') && button.textContent !== '버리고 이동')!;
    if (label) expect(save).toHaveTextContent(label);
    const offered = save.textContent;
    rerender(<Harness currentId={mode === 'current' ? 'b' : 'a'} state="clean" {...handlers} />);
    expect(save).toHaveTextContent(offered!);
    await user.click(save);
    expect(mode === 'current' ? started.onSave : started.onSaveAs).toHaveBeenCalledOnce();
    expect(mode === 'current' ? started.onSaveAs : started.onSave).not.toHaveBeenCalled();
    expect(latest).not.toHaveBeenCalled();
    expect(onAskSwitch).toHaveBeenCalledOnce();
    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith('c'));
  });

  it('does not switch when the save before switching fails', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness state="modified" onSelect={onSelect} onSave={() => false} />);
    await open(user);
    await user.click(screen.getByRole('button', row('Beta shared')));
    await user.click(screen.getByRole('button', { name: '저장하고 이동' }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('walks search → rows by arrow keys, row and ⋯ are separate stops, Escape returns to the trigger', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await open(user);
    const search = screen.getByRole('searchbox');
    search.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', row('Alpha'))).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', row('Beta shared'))).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Beta shared 동작' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(screen.getByRole('button', { name: /저장된 뷰/ })).toHaveFocus();
  });

  it('Escape in the row menu closes only the menu', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);
    await user.click(screen.getByRole('button', { name: 'Alpha 동작' }));
    expect(screen.getByRole('menu')).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(screen.getByRole('searchbox')).toBeVisible();
  });

  it('details show the full name and every group, and return focus to the row menu', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);
    await user.click(screen.getByRole('button', { name: 'Beta shared 동작' }));
    await user.click(screen.getByRole('menuitem', { name: '자세히 보기' }));
    const region = screen.getByRole('region', { name: '자세히 보기' });
    expect(within(region).getByText('Team One, Team Two')).toBeVisible();
    expect(within(region).getByText('Beta shared')).toBeVisible();
    await waitFor(() => expect(within(region).getByRole('button', { name: '목록으로' })).toHaveFocus());
    await user.click(within(region).getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Beta shared 동작' })).toHaveFocus());
  });

  it('keeps focus on a row after the focused view is removed', async () => {
    const user = userEvent.setup();
    function Removable() {
      const [views, setViews] = useState(VIEWS);
      return <I18nProvider><ViewSelector views={views} currentId="c" defaultId={null} state="clean" userId="me" query="" onQuery={vi.fn()} filter="all" onFilter={vi.fn()} onSelect={vi.fn()} onDelete={id => setViews(v => v.filter(x => x.denied || x.view.id !== id))} /></I18nProvider>;
    }
    render(<Removable />);
    await open(user);
    await user.click(screen.getByRole('button', { name: 'Alpha 동작' }));
    await user.click(screen.getByRole('menuitem', { name: '삭제' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(screen.queryByRole('button', row('Alpha'))).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', row('Beta shared'))).toHaveFocus());
  });

  it('shows only the actions a view allows', async () => {
    const user = userEvent.setup();
    render(<Harness onMakeDefault={vi.fn()} onDelete={vi.fn()} />);
    await open(user);
    await user.click(screen.getByRole('button', { name: 'Beta shared 동작' }));
    expect(screen.queryByRole('menuitem', { name: '삭제' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: '내 기본으로 지정' })).toBeVisible();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Gamma lead 동작' }));
    expect(screen.getByRole('menuitem', { name: '내 기본 해제' })).toBeVisible();
  });

  it('uses user wording: no enum values or design labels, group audience, panel count and room as 공정', async () => {
    const user = userEvent.setup();
    const panelCount = (v: SavedView) => (v.id === 'a' ? 3 : 0);
    const { container } = render(<Harness panelCount={panelCount} />);
    await open(user);
    const text = document.body.textContent ?? '';
    for (const bad of ['condition-set', 'menu-view', 'private', 'official', 'pending', 'approved', 'groups']) expect(text).not.toContain(bad);
    expect(screen.getByText('Team One 외 1')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Alpha 동작' }));
    await user.click(screen.getByRole('menuitem', { name: '자세히 보기' }));
    expect(screen.getByText('패널 조건 3')).toBeVisible();
    expect(screen.getByText(/최근 24h \(상대 기간\) · 공정 1/)).toBeVisible();
    expect(container).toBeTruthy();
  });

  it('a denied view shows only the reason', async () => {
    render(<Harness views={[{ id: 'x', denied: true, reason: '권한 없음' }, ...VIEWS]} />);
    await open();
    expect(screen.getByText(/볼 수 없는 뷰 · 권한 없음/)).toBeVisible();
  });
});

describe('ViewSelector list marks (UX-2, UX-5, UX-6)', () => {
  it('marks a stale view in the list before it is picked, with text', async () => {
    render(<Harness staleIds={new Set(['b'])} />);
    await open();
    expect(screen.getByRole('button', row('Beta shared'))).toHaveTextContent('낡음');
    expect(screen.getByRole('button', row('Alpha'))).not.toHaveTextContent('낡음');
  });

  it('names the owner on rows other people own, and by name in the details', async () => {
    const user = userEvent.setup();
    render(<Harness ownerLabel={id => (id === 'other' ? '한지우' : id)} />);
    await open(user);
    expect(screen.getByRole('button', row('Beta shared'))).toHaveTextContent('한지우');
    expect(screen.getByRole('button', row('Alpha'))).not.toHaveTextContent('한지우');
    await user.click(screen.getByRole('button', { name: 'Beta shared 동작' }));
    await user.click(screen.getByRole('menuitem', { name: '자세히 보기' }));
    expect(screen.getByRole('region', { name: '자세히 보기' })).toHaveTextContent('한지우');
  });

  it('says unsaved conditions once, in the label, not again as a badge', () => {
    render(<Harness currentId={null} state="unsaved" />);
    const trigger = screen.getByRole('button', { name: /저장된 뷰/ });
    expect(trigger).toHaveTextContent('저장하지 않은 조건');
    expect(trigger).not.toHaveTextContent('저장 안 됨');
  });
});

describe('ViewSelector fix round', () => {
  const switchTo = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await open(user);
    await user.click(screen.getByRole('button', row(name)));
  };

  it.each([
    ['unapplied', { state: 'unapplied' }],
    ['unsaved conditions', { state: 'unsaved', currentId: null }],
    ['clean shown but changes would be lost', { state: 'clean', discardsChanges: true }],
  ] as const)('asks before leaving %s and switches only after discard', async (_n, over) => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness {...(over as Partial<ViewSelectorProps>)} onSelect={onSelect} />);
    await switchTo(user, 'Beta shared');
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '버리고 이동' }));
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('switches without asking when nothing would be lost', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await switchTo(user, 'Beta shared');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it.each([
    ['saves to the view I can edit', 'a', '저장하고 이동'],
    ['saves my copy when I can only copy', 'b', '내 복사본으로 저장하고 이동'],
    ['saves a new view when no view is current', null, '새 뷰로 저장하고 이동'],
  ] as const)('the switch confirmation %s', async (_n, currentId, label) => {
    const user = userEvent.setup();
    const onSelect = vi.fn(); const onSave = vi.fn().mockResolvedValue(undefined); const onSaveAs = vi.fn().mockResolvedValue(true);
    render(<Harness currentId={currentId} state={currentId ? 'modified' : 'unsaved'} onSelect={onSelect} onSave={onSave} onSaveAs={onSaveAs} />);
    await switchTo(user, 'Gamma lead');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: label }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('c'));
    expect(onSave).toHaveBeenCalledTimes(currentId === 'a' ? 1 : 0);
    expect(onSaveAs).toHaveBeenCalledTimes(currentId === 'a' ? 0 : 1);
  });

  it.each([
    ['a set I can edit', {}, '새 뷰로 저장하고 이동'],
    ['a set I can only copy', { canEdit: false }, '새 뷰로 저장하고 이동'],
    ['a set I can edit but not copy', { canCopy: false }, null],
  ] as const)('panels at stake over %s are never offered to the set (#4638)', async (_n, caps, label) => {
    const user = userEvent.setup();
    const onSave = vi.fn(); const onSaveAs = vi.fn().mockResolvedValue(true);
    const views = [entry('a', 'Alpha', { kind: 'condition-set' }, caps), entry('c', 'Gamma lead')];
    render(<Harness views={views} currentId="a" discardsChanges discardsPanels onSave={onSave} onSaveAs={onSaveAs} />);
    await switchTo(user, 'Gamma lead');
    const saves = within(screen.getByRole('dialog')).queryAllByRole('button', { name: /저장하고 이동/ });
    expect(saves.map(button => button.textContent)).toEqual(label ? [label] : []);
    if (saves[0]) await user.click(saves[0]);
    expect(onSaveAs).toHaveBeenCalledTimes(label ? 1 : 0);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('the current view is a pick while the screen has yet to take it again, and the question never offers to save into it (#4733)', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn(); const onSave = vi.fn(); const onSaveAs = vi.fn().mockResolvedValue(true);
    render(<Harness currentId="a" state="modified" awaitsReopening={() => true} onSelect={onSelect} onSave={onSave} onSaveAs={onSaveAs} />);
    await switchTo(user, 'Alpha');
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: '저장하고 이동' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '새 뷰로 저장하고 이동' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith('a'));
    expect([onSave.mock.calls.length, onSaveAs.mock.calls.length]).toEqual([0, 1]);
  });

  it('panels at stake over a menu view are saved into that view (#4638)', async () => {
    const user = userEvent.setup();
    render(<Harness views={[entry('a', 'Alpha', { kind: 'menu-view', menuId: 'm', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null }), entry('c', 'Gamma lead')]} currentId="a" discardsChanges discardsPanels onSave={vi.fn()} onSaveAs={vi.fn()} />);
    await switchTo(user, 'Gamma lead');
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: '저장하고 이동' })).toBeVisible();
  });

  it('does not switch when saving my copy is cancelled, and a view I cannot save offers only discard', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { unmount } = render(<Harness currentId="b" state="modified" onSelect={onSelect} onSaveAs={() => Promise.resolve(false)} />);
    await switchTo(user, 'Gamma lead');
    await user.click(screen.getByRole('button', { name: '내 복사본으로 저장하고 이동' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /저장된 뷰/ })).toHaveFocus());
    expect(onSelect).not.toHaveBeenCalled();
    unmount();
    const none = [entry('a', 'Alpha', {}, { canEdit: false, canCopy: false }), entry('c', 'Gamma lead')];
    render(<Harness views={none} currentId="a" state="modified" onSaveAs={vi.fn()} />);
    await switchTo(user, 'Gamma lead');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: '버리고 이동' })).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: /저장하고 이동/ })).toBeNull();
  });

  it.each([
    [true, true, ['현재 뷰에 저장', '새 뷰로 저장']],
    [true, false, ['현재 뷰에 저장']],
    [false, true, ['내 복사본으로 저장']],
    [false, false, []],
  ] as const)('canEdit=%s canCopy=%s shows only %j', async (canEdit, canCopy, shown) => {
    const user = userEvent.setup();
    const onSaveAs = vi.fn();
    render(<Harness views={[entry('a', 'Alpha', {}, { canEdit, canCopy })]} state="modified" onSaveAs={onSaveAs} />);
    await user.click(screen.getByRole('button', { name: '저장' }));
    const labels = ['현재 뷰에 저장', '새 뷰로 저장', '내 복사본으로 저장'];
    for (const l of labels) {
      if (shown.includes(l as never)) expect(screen.getByRole('menuitem', { name: l })).toBeVisible();
      else expect(screen.queryByRole('menuitem', { name: l })).toBeNull();
    }
  });

  it('after a delayed delete that follows a parent re-render, focus lands on the next row', async () => {
    const user = userEvent.setup();
    let finish: () => void = () => {};
    function Delayed() {
      const [views, setViews] = useState(VIEWS);
      const [, setBusy] = useState(false);
      return <I18nProvider><ViewSelector views={views} currentId="c" defaultId={null} state="clean" userId="me" query="" onQuery={vi.fn()} filter="all" onFilter={vi.fn()} onSelect={vi.fn()} onDelete={id => { setBusy(true); finish = () => setViews(v => v.filter(x => x.denied || x.view.id !== id)); }} /></I18nProvider>;
    }
    render(<Delayed />);
    await open(user);
    await user.click(screen.getByRole('button', { name: 'Alpha 동작' }));
    await user.click(screen.getByRole('menuitem', { name: '삭제' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
    act(() => finish());
    await waitFor(() => expect(screen.queryByRole('button', row('Alpha'))).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', row('Beta shared'))).toHaveFocus());
  });

  it('when a filter update removes the focused row, focus moves to a remaining row, and to search when none remain', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    await open(user);
    act(() => screen.getByRole('button', row('Alpha')).focus());
    rerender(<Harness query="beta" />);
    await waitFor(() => expect(screen.getByRole('button', row('Beta shared'))).toHaveFocus());
    rerender(<Harness query="beta" views={[entry('a', 'Alpha')]} />);
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus());
  });

  it('does not take focus from the search box when a row disappears', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    await open(user);
    act(() => screen.getByRole('button', row('Alpha')).focus());
    act(() => screen.getByRole('searchbox').focus());
    rerender(<Harness views={VIEWS.slice(1)} />);
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('opens with the search box focused and Enter / Space run row and ⋯ actions', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn(); const onMakeDefault = vi.fn();
    render(<Harness onSelect={onSelect} onMakeDefault={onMakeDefault} />);
    await open(user);
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus());
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledWith('b');
    await open(user);
    act(() => screen.getByRole('button', { name: 'Beta shared 동작' }).focus());
    await user.keyboard(' ');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('region', { name: '자세히 보기' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Beta shared 동작' })).toHaveFocus());
    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onMakeDefault).toHaveBeenCalledWith('b');
  });

  it('retry leaves the failure, shows loading, then the list', async () => {
    const user = userEvent.setup();
    function Retry() {
      const [phase, setPhase] = useState<'error' | 'loading' | 'ready'>('error');
      return <I18nProvider><ViewSelector views={phase === 'ready' ? VIEWS : []} currentId={null} defaultId={null} state="clean" userId="me" query="" onQuery={vi.fn()} filter="all" onFilter={vi.fn()} onSelect={vi.fn()} error={phase === 'error'} loading={phase === 'loading'} onRetry={() => { setPhase('loading'); setTimeout(() => setPhase('ready'), 0); }} /></I18nProvider>;
    }
    render(<Retry />);
    await open(user);
    expect(screen.getByRole('alert')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', row('Alpha'))).toBeVisible());
  });

  it('a long name and a 7-day relative or fixed period are read in full from the keyboard details', async () => {
    const user = userEvent.setup();
    const long = 'L'.repeat(120);
    const views = [entry('l', long, { context: { relativePeriod: { hours: 168 } } }), entry('f', 'Fixed', { context: { from: '2026-09-19T00:00:00', to: '2026-09-26T00:00:00' } })];
    render(<Harness views={views} currentId="l" />);
    await open(user);
    act(() => screen.getByRole('button', { name: `${long} 동작` }).focus());
    await user.keyboard('{Enter}{Enter}');
    const region = screen.getByRole('region', { name: '자세히 보기' });
    expect(within(region).getAllByText(long).length).toBeGreaterThan(0);
    expect(region).toHaveTextContent('최근 7일 (상대 기간)');
    await user.click(within(region).getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(screen.getByRole('button', { name: `${long} 동작` })).toHaveFocus());
    await user.keyboard('{Tab}{Tab}{Enter}{Enter}');
    expect(screen.getByRole('region', { name: '자세히 보기' })).toHaveTextContent(/고정 기간 .*\(7일\)/);
  });

  it('save-as opens the parent surface with the applied conditions and focus returns to the save button', async () => {
    const user = userEvent.setup();
    function Parent() {
      const [dialog, setDialog] = useState(false);
      const saveTrigger = useRef<HTMLButtonElement>(null);
      return <I18nProvider>
        <ViewSelector views={VIEWS} currentId="a" defaultId={null} state="modified" userId="me" query="" onQuery={vi.fn()} filter="all" onFilter={vi.fn()} onSelect={vi.fn()} saveTriggerRef={saveTrigger} onSaveAs={() => setDialog(true)} />
        <SaveViewDialog open={dialog} onOpenChange={setDialog} units={['condition-set']} context={{ relativePeriod: { hours: 24 } }} returnFocusRef={saveTrigger} onSubmit={vi.fn().mockResolvedValue({ ok: true, value: null })} />
      </I18nProvider>;
    }
    render(<Parent />);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(screen.getByRole('menuitem', { name: '새 뷰로 저장' }));
    expect(await screen.findByText(/최근 24h \(상대 기간\)/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toHaveFocus());
  });
});

it('confirms deletion with the view name and audience, and cancels without deleting', async () => {
  const onDelete = vi.fn();
  render(<Harness views={[entry('a', 'Shared Alpha', { visibility: { kind: 'groups', groupIds: ['g1', 'g2'] } })]} onDelete={onDelete} />);
  const user = await open();
  await user.click(screen.getByRole('button', { name: 'Shared Alpha 동작' }));
  await user.click(screen.getByRole('menuitem', { name: '삭제' }));
  expect(onDelete).not.toHaveBeenCalled();
  const dialog = screen.getByRole('dialog', { name: '뷰 삭제' });
  expect(dialog).toHaveTextContent('Shared Alpha');
  expect(dialog).toHaveTextContent('Team One, Team Two');
  await user.click(within(dialog).getByRole('button', { name: '취소' }));
  expect(onDelete).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Shared Alpha 동작' }));
  await user.click(screen.getByRole('menuitem', { name: '삭제' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
  expect(onDelete).toHaveBeenCalledExactlyOnceWith('a');
});

describe('ViewSelector picker heading (#3144)', () => {
  it('shows the modified badge in the picker heading without invalid DOM nesting', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Picker() {
      const anchor = useRef<HTMLButtonElement>(null);
      return <><button ref={anchor}>anchor</button><Harness state="modified" picker={{ open: true, onOpenChange: vi.fn(), anchorRef: anchor }} /></>;
    }
    render(<Picker />);
    expect(screen.getAllByText('수정됨').length).toBeGreaterThan(0);
    // A Badge is a <div>; inside a <p> React reports "<div> cannot be a descendant of <p>".
    expect(error.mock.calls.filter(call => /cannot be a descendant of|cannot contain a nested/.test(String(call[0])))).toEqual([]);
    error.mockRestore();
  });
});

describe('ViewSelector rename (#3764 UX-05)', () => {
  const openDialog = async (user: ReturnType<typeof userEvent.setup>, name = 'Alpha') => {
    await user.click(screen.getByRole('button', { name: `${name} 동작` }));
    await user.click(screen.getByRole('menuitem', { name: '이름 바꾸기' }));
    const dialog = screen.getByRole('dialog', { name: '뷰 이름 바꾸기' });
    return { dialog, field: within(dialog).getByRole('textbox', { name: '뷰 이름' }) };
  };

  it('a late answer to a dismissed rename does not close the rename opened after it, and the field is read-only while it waits', async () => {
    let finish: (value: { ok: true; value: null }) => void = () => {};
    const onRename = vi.fn(() => new Promise<{ ok: true; value: null }>(resolve => { finish = resolve; }));
    render(<Harness onRename={onRename} />);
    const user = await open();
    let { dialog, field } = await openDialog(user);
    await user.clear(field);
    await user.type(field, 'First');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    expect(field).toHaveAttribute('readonly');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
    ({ dialog, field } = await openDialog(user));
    await user.clear(field);
    await user.type(field, 'Second draft');
    await act(async () => { finish({ ok: true, value: null }); });
    expect(screen.getByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeVisible();
    expect(field).toHaveValue('Second draft');
  });

  it('keeps the draft when the row leaves the list (reread failed or access lost), and a later answer reports instead of closing', async () => {
    const onRename = vi.fn(async () => ({ ok: false as const, reason: 'unavailable' as const }));
    function Shrinking() {
      const [views, setViews] = useState(VIEWS);
      return <>
        <button type="button" onClick={() => setViews([])}>목록 비우기</button>
        <Harness views={views} onRename={onRename} />
      </>;
    }
    render(<Shrinking />);
    const user = await open();
    const { dialog, field } = await openDialog(user);
    await user.clear(field);
    await user.type(field, 'Kept draft');
    fireEvent.click(screen.getByRole('button', { name: '목록 비우기', hidden: true }));
    expect(screen.getByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeVisible();
    expect(field).toHaveValue('Kept draft');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    expect(field).toHaveValue('Kept draft');
  });

  describe('after a conflict (C4)', () => {
    // The parent's list as the Kernel's reread delivers it: the same version until the reread answers, then a newer one, nothing (row gone) or a failed list.
    function Rereading({ onRename, onRetry = vi.fn() }: { onRename: ViewSelectorProps['onRename']; onRetry?: () => void }) {
      const [list, setList] = useState<{ views: SavedViewListItem[]; error?: boolean }>({ views: VIEWS });
      const swap = (first: SavedViewEntry) => setList({ views: [first, ...VIEWS.slice(1)] });
      return <>
        <button type="button" onClick={() => swap(entry('a', 'Alpha'))}>같은 판</button>
        <button type="button" onClick={() => swap(entry('a', 'Stored elsewhere', { version: 2 }))}>새 판</button>
        <button type="button" onClick={() => swap(entry('a', 'Stored elsewhere', { version: 2 }, { canEdit: false }))}>권한 잃음</button>
        <button type="button" onClick={() => setList({ views: VIEWS.slice(1) })}>행 사라짐</button>
        <button type="button" onClick={() => setList({ views: [], error: true })}>목록 실패</button>
        <Harness views={list.views} error={list.error} onRetry={onRetry} onRename={onRename} />
      </>;
    }
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name, hidden: true }));
    const conflictOnce = () => vi.fn().mockResolvedValueOnce({ ok: false, reason: 'conflict' }).mockResolvedValue({ ok: true, value: null });
    const conflicted = async (onRename: ViewSelectorProps['onRename'], onRetry?: () => void) => {
      render(<Rereading onRename={onRename} onRetry={onRetry} />);
      const user = await open();
      const { dialog, field } = await openDialog(user);
      await user.clear(field);
      await user.type(field, 'My draft');
      const submit = within(dialog).getByRole('button', { name: '이름 바꾸기' });
      await user.click(submit);
      await within(dialog).findByText(/저장본을 다시 읽는 중/);
      return { user, dialog, field, submit };
    };

    it('blocks a retry until the reread lists a newer version, then shows the stored name and keeps the draft', async () => {
      const onRename = conflictOnce();
      const { user, dialog, field, submit } = await conflicted(onRename);
      expect(submit).toBeDisabled();
      press('같은 판');
      expect(submit).toBeDisabled();
      fireEvent.submit(field.closest('form')!);
      expect(onRename).toHaveBeenCalledTimes(1);
      press('새 판');
      expect(await within(dialog).findByText(/저장된 이름: Stored elsewhere/)).toBeVisible();
      expect(within(dialog).queryByText(/저장본을 다시 읽는 중/)).toBeNull();
      expect(field).toHaveValue('My draft');
      expect(submit).toBeEnabled();
      await user.click(submit);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
      expect(onRename).toHaveBeenCalledTimes(2);
      expect(onRename).toHaveBeenLastCalledWith('a', 'My draft');
    });

    it('after the stored name changed, typing the opening name back is a real rename, also on a retry after a failure (C10)', async () => {
      const onRename = vi.fn()
        .mockResolvedValueOnce({ ok: false, reason: 'conflict' })
        .mockResolvedValueOnce({ ok: false, reason: 'invalid' })
        .mockResolvedValue({ ok: true, value: null });
      const { user, dialog, field, submit } = await conflicted(onRename);
      press('새 판');
      await within(dialog).findByText(/저장된 이름: Stored elsewhere/);
      await user.clear(field);
      await user.type(field, 'Alpha');
      await user.click(submit);
      expect(await within(dialog).findByText(/저장할 수 없는 내용입니다/)).toBeVisible();
      expect(onRename).toHaveBeenLastCalledWith('a', 'Alpha');
      await user.click(submit);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
      expect(onRename).toHaveBeenCalledTimes(3);
      expect(onRename).toHaveBeenLastCalledWith('a', 'Alpha');
    });

    it('a failed reread says so with a retry inside the dialog; a later newer version unlocks it', async () => {
      const onRetry = vi.fn();
      const { dialog, field, submit } = await conflicted(conflictOnce(), onRetry);
      press('목록 실패');
      expect(await within(dialog).findByText('뷰 목록을 불러오지 못했습니다.')).toBeVisible();
      expect(within(dialog).queryByText(/저장본을 다시 읽는 중/)).toBeNull();
      expect(submit).toBeDisabled();
      expect(field).toHaveValue('My draft');
      fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }));
      expect(onRetry).toHaveBeenCalledTimes(1);
      press('새 판');
      expect(await within(dialog).findByText(/저장된 이름: Stored elsewhere/)).toBeVisible();
      expect(submit).toBeEnabled();
    });

    it.each([
      ['행 사라짐', '이 뷰를 더 이상 찾을 수 없습니다'],
      ['권한 잃음', '저장할 권한이 없습니다'],
    ])('when the reread answers «%s», it reports the refusal, keeps the draft and writes nothing', async (step, text) => {
      const onRename = conflictOnce();
      const { dialog, field, submit } = await conflicted(onRename);
      press(step);
      expect(await within(dialog).findByText(new RegExp(text))).toBeVisible();
      expect(submit).toBeDisabled();
      expect(field).toHaveValue('My draft');
      expect(field).not.toHaveAttribute('readonly');
      expect(onRename).toHaveBeenCalledTimes(1);
    });
  });

  it('settles a live dialog under React Strict Mode: success closes it, failure unlocks it', async () => {
    const onRename = vi.fn().mockResolvedValueOnce({ ok: false, reason: 'invalid' }).mockResolvedValueOnce({ ok: true, value: null });
    render(<StrictMode><Harness onRename={onRename} /></StrictMode>);
    const user = await open();
    const { dialog, field } = await openDialog(user);
    await user.clear(field);
    await user.type(field, 'Strict name');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    expect(field).not.toHaveAttribute('readonly');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
  });

  it('closes without writing when the name is unchanged', async () => {
    const onRename = vi.fn(async () => ({ ok: true as const, value: null }));
    render(<Harness onRename={onRename} />);
    const user = await open();
    const { dialog, field } = await openDialog(user);
    await user.type(field, '  ');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
    expect(onRename).not.toHaveBeenCalled();
  });

  it('a callback that throws reports the failure, keeps the name, and allows a retry', async () => {
    const onRename = vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ ok: true, value: null });
    render(<Harness onRename={onRename} />);
    const user = await open();
    const { dialog, field } = await openDialog(user);
    await user.clear(field);
    await user.type(field, 'Retry name');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    expect(field).toHaveValue('Retry name');
    expect(field).not.toHaveAttribute('readonly');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
    expect(onRename).toHaveBeenLastCalledWith('a', 'Retry name');
  });

  it('when the renamed row leaves a filtered list, focus stays in the picker on the search box', async () => {
    function Renaming() {
      const [views, setViews] = useState(VIEWS);
      const [query, setQuery] = useState('');
      return <I18nProvider><ViewSelector views={views} currentId="a" defaultId={null} state="clean" userId="me" query={query} onQuery={setQuery} filter="all" onFilter={vi.fn()} onSelect={vi.fn()}
        onRename={async (id, name) => { setViews(v => v.map(x => !x.denied && x.view.id === id ? { ...x, view: { ...x.view, name } } : x)); return { ok: true, value: null }; }} /></I18nProvider>;
    }
    render(<Renaming />);
    const user = await open();
    await user.type(screen.getByRole('searchbox', { name: '뷰 이름 검색' }), 'alp');
    const { dialog, field } = await openDialog(user);
    await user.clear(field);
    await user.type(field, 'Zeta');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('searchbox', { name: '뷰 이름 검색' })).toHaveFocus());
  });

  it('does not promise that everyone sees the new name (an official view turns it into a request)', async () => {
    render(<Harness onRename={vi.fn()} />);
    const user = await open();
    const { dialog } = await openDialog(user);
    expect(dialog).toHaveTextContent('저장한 조건과 공유 대상은 그대로입니다.');
    expect(dialog).not.toHaveTextContent('모두에게 새 이름이 보입니다');
  });

  it('offers rename only with onRename and only on views I can edit', async () => {
    const { unmount } = render(<Harness />);
    let user = await open();
    await user.click(screen.getByRole('button', { name: 'Alpha 동작' }));
    expect(screen.queryByRole('menuitem', { name: '이름 바꾸기' })).toBeNull();
    unmount();
    render(<Harness onRename={vi.fn()} />);
    user = await open();
    await user.click(screen.getByRole('button', { name: 'Beta shared 동작' }));
    expect(screen.queryByRole('menuitem', { name: '이름 바꾸기' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Alpha 동작' }));
    expect(screen.getByRole('menuitem', { name: '이름 바꾸기' })).toBeVisible();
  });

  it('renames with the trimmed name, refuses an empty one, and returns focus to the row menu', async () => {
    const onRename = vi.fn(async () => ({ ok: true as const, value: null }));
    render(<Harness onRename={onRename} />);
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Alpha 동작' }));
    await user.click(screen.getByRole('menuitem', { name: '이름 바꾸기' }));
    const dialog = screen.getByRole('dialog', { name: '뷰 이름 바꾸기' });
    const field = within(dialog).getByRole('textbox', { name: '뷰 이름' });
    expect(field).toHaveValue('Alpha');
    await user.clear(field);
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('이름을 입력하세요.');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(onRename).not.toHaveBeenCalled();
    await user.type(field, '  Alpha weekly  ');
    await user.keyboard('{Enter}');
    expect(onRename).toHaveBeenCalledExactlyOnceWith('a', 'Alpha weekly');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Alpha 동작' })).toHaveFocus());
  });

  it('keeps the dialog and the typed name when the rename fails, and cancel does not rename', async () => {
    const onRename = vi.fn(async () => ({ ok: false as const, reason: 'conflict' as const }));
    render(<Harness onRename={onRename} />);
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Alpha 동작' }));
    await user.click(screen.getByRole('menuitem', { name: '이름 바꾸기' }));
    const dialog = screen.getByRole('dialog', { name: '뷰 이름 바꾸기' });
    const field = within(dialog).getByRole('textbox', { name: '뷰 이름' });
    await user.clear(field);
    await user.type(field, 'Alpha v2');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('다른 곳에서 먼저 바뀌었습니다');
    expect(field).toHaveValue('Alpha v2');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(onRename).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Alpha 동작' })).toHaveFocus());
  });

  it('returns focus to the search box after pressing Retry so arrow keys work again (#4819)', async () => {
    function RetryHarness() {
      const [query, setQuery] = useState('');
      const [filter, setFilter] = useState<ViewSelectorProps['filter']>('all');
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState(true);
      const [views, setViews] = useState<readonly SavedViewListItem[]>([]);
      return <I18nProvider><ViewSelector
        views={views} currentId={null} defaultId={null} state="clean" userId="me"
        loading={loading} error={error}
        onRetry={() => {
          setError(false);
          setLoading(true);
          setTimeout(() => { setViews(VIEWS); setLoading(false); }, 10);
        }}
        query={query} onQuery={setQuery} filter={filter} onFilter={setFilter} onSelect={vi.fn()}
      /></I18nProvider>;
    }
    render(<RetryHarness />);
    const user = await open();
    const retry = screen.getByRole('button', { name: '다시 시도' });
    retry.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('button', row('Alpha'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole('searchbox', { name: '뷰 이름 검색' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', row('Alpha'))).toHaveFocus();
  });

  it('does not steal focus moved elsewhere when the error state clears (#4819)', async () => {
    function RetryHarness() {
      const [query, setQuery] = useState('');
      const [filter, setFilter] = useState<ViewSelectorProps['filter']>('all');
      const [error, setError] = useState(true);
      return <I18nProvider>
        <button type="button" onClick={() => setError(false)}>clear-error</button>
        <ViewSelector
          views={error ? [] : VIEWS} currentId={null} defaultId={null} state="clean" userId="me"
          error={error} onRetry={vi.fn()}
          query={query} onQuery={setQuery} filter={filter} onFilter={setFilter} onSelect={vi.fn()}
        />
      </I18nProvider>;
    }
    render(<RetryHarness />);
    await open();
    const mine = screen.getByRole('button', { name: '내 뷰' });
    mine.focus();
    fireEvent.click(screen.getByRole('button', { name: 'clear-error' }));
    await screen.findByRole('button', row('Alpha'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(mine).toHaveFocus();
  });
});
