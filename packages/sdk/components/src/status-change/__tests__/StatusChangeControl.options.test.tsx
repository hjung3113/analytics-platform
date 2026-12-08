import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider } from '@ap/kernel';
import { StatusChangeControl, type StatusChangeControlProps, type StatusChangeResult } from '../../index';

afterEach(cleanup);
beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterAll(() => vi.unstubAllGlobals());

const targets = [
  { id: 'accept', label: 'Accept', tone: 'success', reason: 'required' },
  { id: 'return', label: 'Return', tone: 'warning', reason: 'forbidden' },
] as const satisfies StatusChangeControlProps['targets'];

type User = ReturnType<typeof userEvent.setup>;
type CloseMethod = 'cancel' | 'Escape' | 'trigger';
const CLOSE_METHODS: readonly CloseMethod[] = ['cancel', 'Escape', 'trigger'];
/** Radix returns focus from a timer after the dialog unmounts. */
const DIALOG_FOCUS_RETURN_MS = 50;

function renderControl(overrides: Partial<StatusChangeControlProps> = {}) {
  const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockResolvedValue('ok');
  const props: StatusChangeControlProps = { current: { label: 'Pending review', tone: 'neutral' }, targets, onSubmit, ...overrides };
  const user = userEvent.setup();
  const view = render(<StatusChangeControl {...props} />, { wrapper: I18nProvider });
  return { user, onSubmit, view, props };
}

const trigger = () => screen.getByRole('button', { name: '상태 변경' });
/** The open discard question hides the rest of the page from the accessibility tree. */
const panel = () => screen.queryByRole('group', { name: '상태 변경', hidden: true });
const reasonField = () => screen.getByRole('textbox', { name: '결정 사유 (한 줄)' });
const confirmDialog = () => screen.queryByRole('alertdialog');

async function openTarget(user: User, name: string) {
  await user.click(trigger());
  await user.click(screen.getByRole('radio', { name }));
}

async function close(user: User, method: CloseMethod) {
  if (method === 'Escape') await user.keyboard('{Escape}');
  else if (method === 'cancel') await user.click(screen.getByRole('button', { name: '취소' }));
  else await user.click(trigger());
}

async function dialogFocusReturn() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, DIALOG_FOCUS_RETURN_MS)); });
}

describe('StatusChangeControl defaultOpen', () => {
  it('starts with the panel open and the first target focused', () => {
    renderControl({ defaultOpen: true });
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(panel()).not.toBeNull();
    expect(trigger()).toHaveAttribute('aria-controls', panel()!.id);
    expect(screen.getAllByRole('radio')[0]).toHaveFocus();
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
  });

  it.each([
    { scenario: 'disabled', props: { disabled: true } },
    { scenario: 'without targets', props: { targets: [] } },
  ])('stays closed when the control mounts $scenario, and does not open once it becomes available', ({ props }) => {
    const { view, props: mounted } = renderControl({ defaultOpen: true, ...props });
    expect(panel()).toBeNull();
    expect(screen.queryByRole('button', { name: '상태 변경' })).toBeNull();

    view.rerender(<StatusChangeControl {...mounted} disabled={false} targets={targets} />);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(panel()).toBeNull();
  });

  it('is read at mount only: turning it on later leaves the panel closed', () => {
    const { view, props } = renderControl();
    view.rerender(<StatusChangeControl {...props} defaultOpen />);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('StatusChangeControl confirmDiscard', () => {
  it.each(CLOSE_METHODS)('asks before %s discards a typed reason; confirming closes and returns focus to the trigger', async (method) => {
    const { user, onSubmit } = renderControl({ confirmDiscard: true });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Half-written reason');

    await close(user, method);

    expect(confirmDialog()).not.toBeNull();
    expect(panel()).not.toBeNull();
    expect(screen.getByRole('alertdialog', { name: '작성 중인 상태 변경을 버릴까요?' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '버리기' }));
    await dialogFocusReturn();

    expect(confirmDialog()).toBeNull();
    expect(panel()).toBeNull();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(trigger()).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
    await openTarget(user, 'Accept');
    expect(reasonField()).toHaveValue('');
  });

  it.each(CLOSE_METHODS)('«계속 작성» after %s keeps the panel, the typed reason and the focus', async (method) => {
    const { user } = renderControl({ confirmDiscard: true });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Keep this reason');
    const focused = { cancel: () => screen.getByRole('button', { name: '취소' }), Escape: reasonField, trigger }[method];

    await close(user, method);
    await user.click(screen.getByRole('button', { name: '계속 작성' }));
    await dialogFocusReturn();

    expect(confirmDialog()).toBeNull();
    expect(panel()).not.toBeNull();
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(reasonField()).toHaveValue('Keep this reason');
    expect(focused()).toHaveFocus();
  });

  it('counts a chosen target without typed text as input', async () => {
    const { user } = renderControl({ confirmDiscard: true });
    await openTarget(user, 'Return');
    await close(user, 'cancel');
    expect(confirmDialog()).not.toBeNull();
  });

  it.each(CLOSE_METHODS)('closes at once via %s when the panel holds no input', async (method) => {
    const { user } = renderControl({ confirmDiscard: true });
    await user.click(trigger());
    await close(user, method);
    expect(confirmDialog()).toBeNull();
    expect(panel()).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it.each(CLOSE_METHODS)('without the prop, %s discards input at once', async (method) => {
    const { user } = renderControl();
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Discard me');
    await close(user, method);
    expect(confirmDialog()).toBeNull();
    expect(panel()).toBeNull();
  });

  it('does not ask while a request is pending', async () => {
    let resolve!: (result: StatusChangeResult) => void;
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>(() => new Promise((settle) => { resolve = settle; }));
    const { user } = renderControl({ confirmDiscard: true, onSubmit });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Pending reason');
    await user.click(screen.getByRole('button', { name: 'Accept' }));

    fireEvent.keyDown(panel()!, { key: 'Escape' });
    expect(screen.getByRole('button', { name: '취소' })).toBeDisabled();
    expect(confirmDialog()).toBeNull();
    expect(panel()).not.toBeNull();
    await act(async () => resolve('ok'));
    expect(panel()).toBeNull();
  });

  it.each([
    { scenario: 'disabled', change: { disabled: true } },
    { scenario: 'given no targets', change: { targets: [] } },
  ])('discards input without asking when the control is $scenario', async ({ change }) => {
    const { user, view, props } = renderControl({ confirmDiscard: true });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Withdrawn reason');

    view.rerender(<StatusChangeControl {...props} {...change} />);
    expect(confirmDialog()).toBeNull();
    expect(panel()).toBeNull();
  });

  it('closes an open question when the chosen target is withdrawn, keeping the panel open with no choice', async () => {
    const { user, view, props } = renderControl({ confirmDiscard: true });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Withdrawn reason');
    await close(user, 'cancel');
    expect(confirmDialog()).not.toBeNull();

    view.rerender(<StatusChangeControl {...props} targets={[targets[1]]} />);
    await dialogFocusReturn();
    expect(confirmDialog()).toBeNull();
    expect(panel()).not.toBeNull();
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
  });

  it('words the question in English', async () => {
    localStorage.setItem('platform:lang', 'en');
    onTestFinished(() => localStorage.removeItem('platform:lang'));
    const { user } = renderControl({ confirmDiscard: true });
    await user.click(screen.getByRole('button', { name: 'Change status' }));
    await user.click(screen.getByRole('radio', { name: 'Return' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('alertdialog', { name: 'Discard this status change?' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeVisible();
  });
});
