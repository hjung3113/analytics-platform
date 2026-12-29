import { useRef, useState } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import type { Result } from '@ap/contracts';
import { SaveViewDialog, type SaveViewDialogProps } from '../SaveViewDialog';

afterEach(cleanup);
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const base: SaveViewDialogProps = { open: true, onOpenChange: vi.fn(), units: ['condition-set', 'menu-view'], context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['x'] }, onSubmit: vi.fn() };
const view = (over: Partial<SaveViewDialogProps> = {}) => render(<I18nProvider><SaveViewDialog {...base} {...over} /></I18nProvider>);
const fail = (reason: 'conflict' | 'forbidden' | 'unavailable' | 'invalid'): Result<unknown> => ({ ok: false, reason });

describe('SaveViewDialog', () => {
  it('keeps a valid unblocked submit button enabled without block attributes', () => {
    view({ initialName: 'My view' });
    const save = screen.getByRole('button', { name: '저장' });
    expect(save).toBeEnabled();
    expect(save).not.toHaveAttribute('aria-disabled');
    expect(save).not.toHaveAttribute('aria-describedby');
    expect(save).not.toHaveClass('aria-disabled:opacity-50');
  });

  it('applies newMenuViewBlock only while creating a new menu view, while saveBlock wins on every unit', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ ok: true, value: null });
    const menuBlock = { summary: '메뉴 뷰 저장 불가', reasons: '메뉴 뷰 저장 불가' };
    view({
      units: ['menu-view', 'condition-set'],
      updatable: { name: 'Alpha', unit: 'menu-view' },
      initialMode: 'new',
      initialName: 'My view',
      newMenuViewBlock: menuBlock,
      onSubmit,
    });
    const save = () => screen.getByRole('button', { name: '저장' });
    expect(screen.getByText('메뉴 뷰 저장 불가')).toBeVisible();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    expect(save()).toHaveAccessibleDescription('메뉴 뷰 저장 불가');
    await user.click(save());
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(screen.getByRole('radio', { name: /조건 세트/ }));
    expect(screen.queryByText('메뉴 뷰 저장 불가')).toBeNull();
    expect(save()).not.toHaveAttribute('aria-disabled');
    expect(save()).not.toHaveAttribute('aria-describedby');
    await user.click(save());
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ mode: 'new', unit: 'condition-set', name: 'My view', visibility: '' }));

    await user.click(screen.getByRole('radio', { name: /현재 뷰 갱신/ }));
    expect(screen.queryByText('메뉴 뷰 저장 불가')).toBeNull();
    expect(save()).not.toHaveAttribute('aria-disabled');
    await user.click(save());
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ mode: 'update', unit: 'condition-set', name: 'Alpha', visibility: '' }));

    cleanup();
    const allBlock = { summary: '전체 저장 불가', reasons: '전체 저장 불가' };
    view({ units: ['menu-view', 'condition-set'], initialMode: 'new', initialName: 'My view', saveBlock: allBlock, newMenuViewBlock: menuBlock, onSubmit });
    expect(screen.getByText('전체 저장 불가')).toBeVisible();
    expect(screen.queryByText('메뉴 뷰 저장 불가')).toBeNull();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    expect(save()).toHaveAccessibleDescription('전체 저장 불가');
    await user.click(screen.getByRole('radio', { name: /조건 세트/ }));
    expect(screen.getByText('전체 저장 불가')).toBeVisible();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows the apply-then-save notice only when a draft exists', () => {
    view({ hasDraft: true });
    expect(screen.getByRole('note')).toHaveTextContent('적용 뒤 저장');
    cleanup();
    view();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('summarizes applied conditions with fixed-period and 공정 wording, panels and exclusions read-only', () => {
    view({ panels: { count: 2, excluded: ['설비 A'] }, units: ['menu-view'] });
    expect(screen.getByText(/고정 기간 2026-09-25 09:00 ~ 2026-09-26 09:00 \(24시간\)/)).toBeVisible();
    expect(screen.getByText('공정 1')).toBeVisible();
    expect(screen.getByText(/패널 조건 2/)).toBeVisible();
    expect(screen.getByText(/제외값: 설비 A/)).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('requires a name and offers the unit choice', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    view({ onSubmit });
    expect(screen.getByRole('radio', { name: /조건 세트/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByRole('alert')).toHaveTextContent('이름을 입력하세요.');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([['conflict', '다른 곳에서 먼저 바뀌었습니다'], ['forbidden', '저장할 권한이 없습니다'], ['unavailable', '지금은 저장할 수 없습니다'], ['invalid', '저장할 수 없는 내용입니다']] as const)('keeps the input after a %s failure', async (reason, text) => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    view({ onSubmit: vi.fn().mockResolvedValue(fail(reason)), onOpenChange });
    await user.click(screen.getByRole('radio', { name: /메뉴 뷰/ }));
    await user.type(screen.getByRole('textbox', { name: '뷰 이름' }), '내 뷰');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text));
    expect(screen.getByRole('textbox', { name: '뷰 이름' })).toHaveValue('내 뷰');
    expect(screen.getByRole('radio', { name: /메뉴 뷰/ })).toBeChecked();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it.each([
    ['save-unknown', { ok: false as const, reason: 'unavailable' as const, code: 'save-unknown', detail: '저장됐는지 확인하지 못했습니다. 입력은 그대로이니 다시 시도하세요.' }],
    ['gone', { ok: false as const, reason: 'invalid' as const, code: 'gone', detail: '"내 뷰" 뷰가 더 이상 없습니다. 다른 곳에서 삭제했을 수 있습니다.' }],
  ])('shows %s detail directly without prepending failureText', async (_name, outcome) => {
    const user = userEvent.setup();
    view({ initialName: '내 뷰', onSubmit: vi.fn().mockResolvedValue(outcome) });
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(outcome.detail));
    expect(screen.getByRole('alert').textContent).toBe(outcome.detail);
  });

  it.each(['click', 'shortcut'])('closes on success and sends the chosen audience only on the final save by %s', async method => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ ok: true, value: null });
    const onOpenChange = vi.fn();
    view({ onSubmit, onOpenChange, visibilityOptions: [{ value: 'private', label: '나만' }, { value: 'team', label: '팀' }] });
    await waitFor(() => expect(screen.getByRole('radio', { name: /조건 세트/ })).toHaveFocus());
    await user.type(screen.getByRole('textbox', { name: '뷰 이름' }), '  뷰1 ');
    await user.click(screen.getByRole('radio', { name: '팀' }));
    expect(onSubmit).not.toHaveBeenCalled();
    if (method === 'shortcut') await user.keyboard('{Meta>}{Enter}{/Meta}');
    else await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onSubmit).toHaveBeenCalledWith({ mode: 'new', unit: 'condition-set', name: '뷰1', visibility: 'team' });
  });

  it('describes a choice by its hint and leaves a choice without one undescribed', () => {
    view({ visibilityOptions: [{ value: 'private', label: '나만' }, { value: 'share', label: '공유 대상 지정…', hint: '저장 뒤 공유 대상 창이 열립니다.' }] });
    expect(screen.getByRole('radio', { name: '공유 대상 지정…' })).toHaveAccessibleDescription('저장 뒤 공유 대상 창이 열립니다.');
    expect(screen.getByText('저장 뒤 공유 대상 창이 열립니다.')).toBeVisible();
    expect(screen.getByRole('radio', { name: '나만' })).not.toHaveAttribute('aria-describedby');
  });

  it('keeps every choice named and described when values collide with hint IDs or hold spaces', () => {
    view({ visibilityOptions: [
      { value: 'team', label: '팀', hint: '팀 안내' },
      { value: 'team-hint', label: '팀 안내 값' },
      { value: 'my group', label: '내 그룹', hint: '그룹 안내' },
    ] });
    expect(screen.getByRole('radio', { name: '팀' })).toHaveAccessibleDescription('팀 안내');
    expect(screen.getByRole('radio', { name: '팀 안내 값' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '내 그룹' })).toHaveAccessibleDescription('그룹 안내');
  });

  it('updates the current view without a name field', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ ok: true, value: null });
    view({ onSubmit, updatable: { name: 'Alpha' }, units: ['menu-view'] });
    expect(screen.queryByRole('textbox', { name: '뷰 이름' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ mode: 'update', unit: 'menu-view', name: 'Alpha', visibility: '' }));
  });
});

describe('SaveViewDialog fix round', () => {
  it('includes panels only for a menu view, following the chosen unit', async () => {
    const user = userEvent.setup();
    view({ panels: { count: 2, excluded: ['설비 A'] } });
    expect(screen.queryByText(/패널 조건 2/)).toBeNull();
    expect(screen.queryByText(/제외값/)).toBeNull();
    await user.click(screen.getByRole('radio', { name: /메뉴 뷰/ }));
    expect(screen.getByText(/패널 조건 2/)).toBeVisible();
    expect(screen.getByText(/제외값: 설비 A/)).toBeVisible();
    await user.click(screen.getByRole('radio', { name: /조건 세트/ }));
    expect(screen.queryByText(/패널 조건 2/)).toBeNull();
  });

  it('updating follows the updated view unit', () => {
    view({ panels: { count: 2 }, updatable: { name: 'Alpha', unit: 'condition-set' }, units: ['menu-view'] });
    expect(screen.queryByText(/패널 조건 2/)).toBeNull();
  });

  it('error text uses the danger label token', async () => {
    const user = userEvent.setup();
    view({ onSubmit: vi.fn().mockResolvedValue(fail('invalid')) });
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByRole('alert')).toHaveClass('text-text-danger-label');
    await user.type(screen.getByRole('textbox', { name: '뷰 이름' }), 'x');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveClass('text-text-danger-label'));
  });

  function Host({ ref: useRefTarget, ok = true }: { ref?: boolean; ok?: boolean }) {
    const [open, setOpen] = useState(false);
    const target = useRef<HTMLButtonElement>(null);
    return <I18nProvider>
      <button type="button" ref={target}>트리거</button>
      <button type="button" onClick={() => setOpen(true)}>열기</button>
      <SaveViewDialog {...base} open={open} onOpenChange={setOpen} returnFocusRef={useRefTarget ? target : undefined} onSubmit={vi.fn().mockResolvedValue(ok ? { ok: true, value: null } : fail('invalid'))} />
    </I18nProvider>;
  }

  it.each([
    ['cancel', async (u: ReturnType<typeof userEvent.setup>) => { await u.click(screen.getByRole('button', { name: '취소' })); }],
    ['Escape', async (u: ReturnType<typeof userEvent.setup>) => { await u.keyboard('{Escape}'); }],
    ['success', async (u: ReturnType<typeof userEvent.setup>) => { await u.type(screen.getByRole('textbox', { name: '뷰 이름' }), 'n'); await u.click(screen.getByRole('button', { name: '저장' })); }],
  ])('closing by %s returns focus to the opener, or to the given return target', async (_n, close) => {
    const user = userEvent.setup();
    const { unmount } = render(<Host />);
    await user.click(screen.getByRole('button', { name: '열기' }));
    await close(user);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: '열기' })).toHaveFocus();
    unmount();
    render(<Host ref />);
    await user.click(screen.getByRole('button', { name: '열기' }));
    await close(user);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: '트리거' })).toHaveFocus();
  });
});

describe('SaveViewDialog My Menus', () => {
  it.each([true, false])('submits a My Menus marker only when checked (%s)', async checked => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ ok: true, value: null });
    view({ units: ['menu-view'], initialName: '새 메뉴 뷰', showMyMenus: true, onSubmit });
    const checkbox = screen.getByRole('checkbox', { name: '내 메뉴에 올리기' });
    expect(checkbox).toBeChecked();
    if (!checked) await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(onSubmit).toHaveBeenCalledWith({ mode: 'new', unit: 'menu-view', name: '새 메뉴 뷰', visibility: '', ...(checked ? { myMenu: true } : {}) });
  });

  it('hides the checkbox when the store capability is absent', () => {
    view({ units: ['menu-view'] });
    expect(screen.queryByRole('checkbox', { name: '내 메뉴에 올리기' })).toBeNull();
  });
});

it('rejects late name and choice edits during a slow save', async () => {
  let settle!: (result: Result<unknown>) => void;
  const onSubmit = vi.fn(() => new Promise<Result<unknown>>(resolve => { settle = resolve; }));
  const onOpenChange = vi.fn();
  view({ initialName: 'Submitted', onSubmit, onOpenChange, visibilityOptions: [{ value: 'private', label: '나만' }, { value: 'team', label: '팀' }] });
  const user = userEvent.setup();
  const save = screen.getByRole('button', { name: '저장' });
  await user.click(save);
  const name = screen.getByRole('textbox', { name: '뷰 이름' });
  await user.type(name, ' late');
  expect(name).toHaveValue('Submitted');
  expect(screen.getByRole('radio', { name: /메뉴 뷰/ })).toBeDisabled();
  expect(screen.getByRole('radio', { name: '팀' })).toBeDisabled();
  expect(save).toBeEnabled();
  expect(save).toHaveAttribute('aria-disabled', 'true');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ mode: 'new', unit: 'condition-set', name: 'Submitted', visibility: 'private' });
  settle({ ok: true, value: null });
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false));
});
