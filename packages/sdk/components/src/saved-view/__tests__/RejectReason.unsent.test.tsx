import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { SavedViewEntry } from '@ap/contracts';
import { I18nProvider } from '@ap/kernel';
import { ApprovalQueue, type ApprovalQueueProps } from '../ApprovalQueue';
import { ViewManagement, type ViewManagementProps } from '../ViewManagement';

afterEach(cleanup);

const entry = (id: string): SavedViewEntry => ({
  view: { id, schemaVersion: 1, kind: 'condition-set', name: `뷰 ${id}`, ownerId: 'owner', version: 2, updatedAt: Date.UTC(2026, 9, 20), context: {}, visibility: { kind: 'private' }, approval: 'pending' },
  capabilities: { canView: true, canCopy: true, canEdit: false, canShare: false, canApprove: true, canRevoke: false },
});
const entries = [entry('a'), entry('b')];
const ok = () => vi.fn().mockResolvedValue({ ok: true, value: null });

const queue = (props: Partial<ApprovalQueueProps> = {}) =>
  render(<I18nProvider><ApprovalQueue currentUserId="approver" items={entries} onDecide={ok()} {...props} /></I18nProvider>);
function Managed(props: Partial<ViewManagementProps>) {
  const [open, setOpen] = useState(true);
  return <I18nProvider><ViewManagement open={open} onOpenChange={setOpen} currentUserId="approver" entries={entries} onDecide={ok()} {...props} /></I18nProvider>;
}

const asking = () => screen.queryByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
const answer = (name: '버리기' | '계속 작성') => userEvent.click(within(asking()!).getByRole('button', { name }));
const reloadAsks = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
const note = () => screen.queryByRole('textbox', { name: /반려 이유/ });
const row = (id: string) => screen.getByRole('button', { name: new RegExp(`뷰 ${id}`) });
const write = async (text = '범위 과다') => { await userEvent.click(row('a')); await userEvent.type(note()!, text); };
const radio = (name: string) => () => userEvent.click(screen.getByRole('radio', { name }));

const exits = {
  '목록으로': () => userEvent.click(screen.getByRole('button', { name: '목록으로' })),
  Esc: () => userEvent.keyboard('{Escape}'),
  '다른 행': () => userEvent.click(row('b')),
  '검색으로 행이 빠짐': () => userEvent.type(screen.getByRole('searchbox'), 'z'),
};
const cases: [string, () => void, () => Promise<unknown>][] = [
  ...Object.entries(exits).map(([name, press]): [string, () => void, () => Promise<unknown>] => [`승인 대기열: ${name}`, () => { queue(); }, press]),
  ['승인 대기열: 상태 필터', () => { queue(); }, radio('승인됨')],
  ...Object.entries({ ...exits, '필터': radio('낡음·권한 부족'), '창 닫기': () => userEvent.click(screen.getByRole('button', { name: '닫기' })) })
    .map(([name, press]): [string, () => void, () => Promise<unknown>] => [`뷰 관리: ${name}`, () => { render(<Managed />); }, press]),
  ['뷰 관리의 승인 대기: 창 닫기', () => { render(<Managed initialFilter="pending" />); }, () => userEvent.click(screen.getByRole('button', { name: '닫기' }))],
  ['뷰 관리의 승인 대기: 다른 행', () => { render(<Managed initialFilter="pending" />); }, exits['다른 행']],
  ['뷰 관리의 승인 대기: Esc', () => { render(<Managed initialFilter="pending" />); }, exits.Esc],
];

describe('a typed reject reason', () => {
  it.each(cases)('%s asks, keeps it on «계속 작성» and drops it on «버리기»', async (_name, mount, press) => {
    mount();
    await write();
    await press();
    expect(asking()).toBeVisible();
    await answer('계속 작성');
    expect(note()).toHaveValue('범위 과다');
    await press();
    await answer('버리기');
    await waitFor(() => expect(screen.queryByDisplayValue('범위 과다')).toBeNull());
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it.each(cases)('%s asks nothing with nothing typed', async (_name, mount, press) => {
    mount();
    await userEvent.click(row('a'));
    await press();
    expect(asking()).toBeNull();
    expect(screen.queryByRole('region', { name: '뷰 a' })).toBeNull();
  });

  describe('and «미리 본 내용으로 갱신»', () => {
    const stale = { a: { status: 'stale' as const, reasons: ['낡음'], migration: { preview: [{ key: 'page.sort', before: 'a', after: 'b' }] } } };
    const update = () => userEvent.click(screen.getByRole('button', { name: '미리 본 내용으로 갱신' }));

    it('asks under the «낡음» filter, where the row can leave the list', async () => {
      const onMigrate = vi.fn();
      render(<Managed initialFilter="attention" diagnoses={stale} onMigrate={onMigrate} />);
      await write();
      await update();
      expect(asking()).toBeVisible();
      expect(onMigrate).not.toHaveBeenCalled();
      await answer('계속 작성');
      expect(note()).toHaveValue('범위 과다');
      expect(onMigrate).not.toHaveBeenCalled();
      await update();
      await answer('버리기');
      expect(onMigrate).toHaveBeenCalledExactlyOnceWith('a');
      // The update failed, so the row is still here: the discarded text is gone and new text asks again.
      expect(note()).toHaveValue('');
      expect(reloadAsks()).toBe(false);
      await userEvent.type(note()!, '다시 씀');
      expect(reloadAsks()).toBe(true);
    });

    it.each([['낡음, 쓴 이유 없음', 'attention', ''], ['전체', 'all', '범위 과다'], ['승인 대기', 'pending', '범위 과다']] as const)('%s: updates without a question', async (_name, initialFilter, text) => {
      const onMigrate = vi.fn();
      render(<Managed initialFilter={initialFilter} diagnoses={stale} onMigrate={onMigrate} />);
      await userEvent.click(row('a'));
      if (text) await userEvent.type(note()!, text);
      await update();
      expect(asking()).toBeNull();
      expect(onMigrate).toHaveBeenCalledExactlyOnceWith('a');
      expect(note()).toHaveValue(text);
    });
  });

  it('leaving asks', async () => {
    queue();
    await write();
    expect(reloadAsks()).toBe(true);
  });

  it('pressing the open row, or a filter that keeps it, asks nothing and keeps the reason', async () => {
    queue();
    await write();
    await userEvent.click(row('a'));
    await radio('모든 상태')();
    await userEvent.type(screen.getByRole('searchbox'), '뷰');
    expect(asking()).toBeNull();
    expect(note()).toHaveValue('범위 과다');
  });

  it.each([
    ['승인 대기열', () => { queue(); }],
    ['뷰 관리', () => { render(<Managed />); }],
  ])('%s: Esc on the question returns to the reason without asking again', async (_name, mount) => {
    mount();
    await write();
    // As in a browser: React re-renders between the listeners of one key press, and the closed question stays for its exit animation.
    const settle = () => flushSync(() => {});
    const computed = window.getComputedStyle.bind(window);
    const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((node, pseudo) => new Proxy(computed(node, pseudo), {
      get: (style, key) => { if (key === 'animationName') return node.getAttribute('data-state') === 'closed' ? 'exit' : 'none'; const value = Reflect.get(style, key) as unknown; return typeof value === 'function' ? value.bind(style) as unknown : value; },
    }));
    onTestFinished(() => { document.removeEventListener('keydown', settle, true); styles.mockRestore(); });
    await userEvent.keyboard('{Escape}');
    expect(asking()).toBeVisible();
    document.addEventListener('keydown', settle, true); // after the question's own listener, so its close is on screen first
    await userEvent.keyboard('{Escape}');
    expect(asking()).toHaveAttribute('data-state', 'closed'); // still on screen, not asked again
    expect(screen.getByDisplayValue('범위 과다')).toBeInTheDocument();
  });

  it('a sent reason asks nothing by the time the owner is told', async () => {
    let asked: boolean | undefined;
    queue({ onDone: () => { asked = reloadAsks(); } });
    await write();
    await userEvent.click(screen.getByRole('button', { name: '반려' }));
    await waitFor(() => expect(asked).toBe(false));
    expect(asking()).toBeNull();
  });

  it.each([
    ['승인 대기열: 다른 행', (props: Partial<ApprovalQueueProps>) => { queue(props); }, () => userEvent.click(row('b'))],
    ['뷰 관리의 승인 대기: 다른 행', (props: Partial<ApprovalQueueProps>) => { render(<Managed initialFilter="pending" {...props} />); }, () => userEvent.click(row('b'))],
    ['뷰 관리: 다른 필터의 다른 행', (props: Partial<ApprovalQueueProps>) => { render(<Managed initialFilter="pending" {...props} />); }, async () => { await radio('전체')(); await userEvent.click(row('b')); }],
  ])('%s: a late answer tells its result and leaves the other detail open', async (_name, mount, openOther) => {
    let settle!: (outcome: { ok: true; value: null }) => void;
    const onDone = vi.fn();
    mount({ onDecide: vi.fn(() => new Promise(resolve => { settle = resolve; })) as unknown as ApprovalQueueProps['onDecide'], onDone });
    await userEvent.click(row('a'));
    await userEvent.click(screen.getByRole('button', { name: '승인' }));
    await openOther();
    await userEvent.type(note()!, '뷰 b의 이유');
    await act(async () => { settle({ ok: true, value: null }); });
    await act(() => new Promise(resolve => { requestAnimationFrame(() => resolve(undefined)); }));
    expect(onDone).toHaveBeenCalledExactlyOnceWith('approve', '뷰 a');
    expect(screen.getByRole('region', { name: '뷰 b' })).toBeVisible();
    expect(note()).toHaveValue('뷰 b의 이유');
    expect(note()).toHaveFocus();
    expect(asking()).toBeNull();
  });

  it('a refused send keeps the reason and still asks', async () => {
    queue({ onDecide: vi.fn().mockResolvedValue({ ok: false, reason: 'unavailable' }) });
    await write();
    await userEvent.click(screen.getByRole('button', { name: '반려' }));
    await screen.findByRole('alert');
    expect(note()).toHaveValue('범위 과다');
    expect(reloadAsks()).toBe(true);
  });

  it('a row the server removed takes its reason along and nothing asks', async () => {
    const view = queue();
    await write();
    view.rerender(<I18nProvider><ApprovalQueue currentUserId="approver" items={[entry('b')]} onDecide={ok()} /></I18nProvider>);
    await waitFor(() => expect(note()).toBeNull());
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });
});
