import { StrictMode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { useLeaveRequest } from '@ap/kernel/host';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DeferredStatusChangeControl, KernelFormSurfaceHost, StatusChangeControl, type StatusChangeControlProps, type StatusChangeResult } from '../../index';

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

describe('StatusChangeControl defaultSelection (#4702)', () => {
  const chosen = { targetId: 'accept', values: { reason: 'Kept reason' } };

  it('starts with the target chosen and its values, sends nothing by itself and submits what it shows', async () => {
    const { user, onSubmit } = renderControl({ defaultSelection: chosen });
    expect(panel()).not.toBeNull();
    expect(screen.getByRole('radio', { name: 'Accept' })).toBeChecked();
    expect(reasonField()).toHaveValue('Kept reason');
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('accept', { reason: 'Kept reason' });
  });

  it('starts with an empty form of the chosen target when it brings no values', () => {
    renderControl({ defaultSelection: { targetId: 'accept' } });
    expect(screen.getByRole('radio', { name: 'Accept' })).toBeChecked();
    expect(reasonField()).toHaveValue('');
  });

  it.each([
    { scenario: 'the target is not declared', props: { defaultSelection: { targetId: 'gone', values: { reason: 'x' } } } },
    { scenario: 'the control is disabled', props: { defaultSelection: chosen, disabled: true } },
  ])('counts as absent when $scenario, also once that changes', ({ props }) => {
    const { view, props: mounted } = renderControl(props);
    expect(panel()).toBeNull();
    view.rerender(<StatusChangeControl {...mounted} disabled={false} targets={[...targets, { id: 'gone', label: 'Gone', tone: 'neutral', reason: 'required' }]} />);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  it('leaves defaultOpen as it is when the target is not declared', () => {
    renderControl({ defaultOpen: true, defaultSelection: { targetId: 'gone' } });
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
    expect(screen.getAllByRole('radio')[0]).toHaveFocus();
  });

  it('is read at mount only', () => {
    const { view, props } = renderControl({ defaultSelection: chosen });
    view.rerender(<StatusChangeControl {...props} defaultSelection={{ targetId: 'return' }} />);
    expect(screen.getByRole('radio', { name: 'Accept' })).toBeChecked();
    expect(reasonField()).toHaveValue('Kept reason');
  });

  it.each(['accept', 'return'])('moves focus to the chosen target (%s) only together with defaultOpen', (targetId) => {
    const { view } = renderControl({ defaultSelection: { targetId } });
    expect(document.body).toHaveFocus();
    view.unmount();
    renderControl({ defaultOpen: true, defaultSelection: { targetId } });
    expect(screen.getByRole('radio', { checked: true })).toHaveFocus();
  });

  it.each(CLOSE_METHODS)('asks before %s discards it, and does not bring it back after the discard', async (method) => {
    const { user } = renderControl({ defaultSelection: chosen });
    if (method === 'Escape') act(() => reasonField().focus());
    await close(user, method);
    expect(confirmDialog()).not.toBeNull();
    await user.click(screen.getByRole('button', { name: '버리기' }));
    await dialogFocusReturn();
    expect(panel()).toBeNull();
    await openTarget(user, 'Accept');
    expect(reasonField()).toHaveValue('');
  });

  it('works in the deferred variant', () => {
    render(<DeferredStatusChangeControl current={{ label: 'Pending review', tone: 'neutral' }} targets={targets} onSubmit={vi.fn()} defaultSelection={chosen} />, { wrapper: I18nProvider });
    expect(reasonField()).toHaveValue('Kept reason');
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
    expect(screen.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).toBeVisible();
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

  it.each(CLOSE_METHODS)('with confirmDiscard false, %s discards input at once', async (method) => {
    const { user } = renderControl({ confirmDiscard: false });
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
    expect(screen.getByRole('alertdialog', { name: 'Discard what you were writing?' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeVisible();
  });
});

describe('StatusChangeControl confirmDiscard and the address (rq12 Q48)', () => {
  const START = '/mars/home?v=1&row=a';
  const OTHER_ROW = '/mars/home?v=1&row=b';
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'home' })],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [{ id: 'home', group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House,
      permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, primary: true, pageKeys: ['row'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: false } }],
  });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  /** Another row of the same screen: only the query changes, as the issue drawer's close or row switch does. */
  function OtherRow() {
    const { navigate } = usePlatform();
    return <button type="button" onClick={() => navigate(OTHER_ROW)}>Other row</button>;
  }
  /** The shell's leave question, headless. */
  function LeaveQuestion() {
    const request = useLeaveRequest();
    return request && <div role="dialog" aria-label="Leave question">
      <button type="button" onClick={request.confirm}>Leave</button>
      <button type="button" onClick={request.cancel}>Stay</button>
    </div>;
  }
  const address = () => window.location.pathname + window.location.search;
  function renderInPlatform(overrides: Partial<StatusChangeControlProps> = {}) {
    window.history.replaceState(null, '', START);
    onTestFinished(() => window.history.replaceState(null, '', '/'));
    const props: StatusChangeControlProps = { current: { label: 'Pending review', tone: 'neutral' }, targets, onSubmit: vi.fn().mockResolvedValue('ok'), ...overrides };
    const user = userEvent.setup();
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <KernelFormSurfaceHost><StatusChangeControl {...props} /><OtherRow /><LeaveQuestion /></KernelFormSurfaceHost>
    </PlatformProvider></I18nProvider>);
    return { user };
  }
  const leaveQuestion = () => screen.queryByRole('dialog', { name: 'Leave question' });

  it('keeps document protection and allows address changes without an installed presenter', async () => {
    window.history.replaceState(null, '', START);
    onTestFinished(() => window.history.replaceState(null, '', '/'));
    const user = userEvent.setup();
    render(<StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <StatusChangeControl current={{ label: 'Pending review', tone: 'neutral' }} targets={targets} onSubmit={vi.fn()} />
      <OtherRow />
    </PlatformProvider></I18nProvider></StrictMode>);
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Half-written reason');
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Other row' }));
    expect(address()).toBe(OTHER_ROW);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('holds an address change while a target is chosen and asks; staying keeps the reason, leaving discards it', async () => {
    const { user } = renderInPlatform({ confirmDiscard: true });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Half-written reason');

    await user.click(screen.getByRole('button', { name: 'Other row' }));
    expect(leaveQuestion()).not.toBeNull();
    expect(address()).toBe(START);
    await user.click(screen.getByRole('button', { name: 'Stay' }));
    expect(leaveQuestion()).toBeNull();
    expect(address()).toBe(START);
    expect(reasonField()).toHaveValue('Half-written reason');

    await user.click(screen.getByRole('button', { name: 'Other row' }));
    await user.click(screen.getByRole('button', { name: 'Leave' }));
    expect(address()).toBe(OTHER_ROW);
    // The control that stays mounted dropped the draft, so the next move does not ask again.
    expect(panel()).toBeNull();
    await openTarget(user, 'Accept');
    expect(reasonField()).toHaveValue('');
  });

  it('counts a chosen target without typed text as input', async () => {
    const { user } = renderInPlatform({ confirmDiscard: true });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Other row' }));
    expect(leaveQuestion()).not.toBeNull();
    expect(address()).toBe(START);
  });

  it('counts a target chosen by defaultSelection as input (#4702)', async () => {
    const { user } = renderInPlatform({ defaultSelection: { targetId: 'return' } });
    await user.click(screen.getByRole('button', { name: 'Other row' }));
    expect(leaveQuestion()).not.toBeNull();
    expect(address()).toBe(START);
  });

  it('lets the address change without asking while the open panel holds no input', async () => {
    const { user } = renderInPlatform({ confirmDiscard: true });
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: 'Other row' }));
    expect(leaveQuestion()).toBeNull();
    expect(address()).toBe(OTHER_ROW);
  });

  it('does not ask while a submit is in flight, as 취소 and Escape do not', async () => {
    let resolve!: (result: StatusChangeResult) => void;
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>(() => new Promise((settle) => { resolve = settle; }));
    const { user } = renderInPlatform({ confirmDiscard: true, onSubmit });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Sent reason');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Other row' }));
    expect(leaveQuestion()).toBeNull();
    expect(address()).toBe(OTHER_ROW);
    await act(async () => resolve('ok'));
  });

  it('releases the guard after a successful submit', async () => {
    const { user } = renderInPlatform({ confirmDiscard: true });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Accepted reason');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(panel()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Other row' }));
    expect(leaveQuestion()).toBeNull();
    expect(address()).toBe(OTHER_ROW);
  });

  it('with confirmDiscard false, an address change never asks', async () => {
    const { user } = renderInPlatform({ confirmDiscard: false });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Unguarded reason');
    await user.click(screen.getByRole('button', { name: 'Other row' }));
    expect(leaveQuestion()).toBeNull();
    expect(address()).toBe(OTHER_ROW);
  });
});
