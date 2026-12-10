// useActionOutcome (ADR-0183 rules 8–9): one success toast per write, «되돌리기» or «열기» as its one action, and an error never carried by a toast alone.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { groupId, type PlatformAdapter, type Result, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, UNDO_WINDOW_MS, useI18n, type Toast } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace, useToastsForTest } from '@ap/kernel/testing';
import { useActionOutcome, type ActionOutcomeError, type ActionOutcomeSpec, type ActionOutcome } from '../useActionOutcome';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'main' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'Group' }, icon: House, space: testSpace().id }],
  menus: [{ id: 'main', group: groupId('g'), primary: true, label: { ko: 'main', en: 'main' }, description: { ko: '', en: '' }, path: '/main', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

let outcome!: ActionOutcome;
let live: readonly Toast[] = [];
let screenGone = false;
/** The screen that calls the hook; `tree(…, false)` unmounts it while the observer and the Provider stay. */
function Screen() {
  outcome = useActionOutcome();
  useEffect(() => { screenGone = false; return () => { screenGone = true; }; }, []);
  return null;
}
function Driver({ withHook = true }: { withHook?: boolean }) {
  const toasts = useToastsForTest();
  live = toasts;
  return <>{withHook && <Screen />}<ul aria-label="toasts">{toasts.map(toast => <li key={toast.id} data-tone={toast.tone}>{toast.text}{toast.action && <button type="button" onClick={toast.action.onAction}>{toast.action.label}</button>}</li>)}</ul></>;
}
function English() {
  const { setLang } = useI18n();
  return <button type="button" onClick={() => setLang('en')}>to english</button>;
}
const tree = (adapter: PlatformAdapter, withHook = true, english = false) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Driver withHook={withHook} />{english && <English />}</PlatformProvider></I18nProvider>;
const mount = (english = false) => render(tree(testAdapter(), true, english));
const listed = () => [...screen.getByRole('list', { name: 'toasts' }).children].map(li => li.textContent);
const ok = <T,>(value: T): Result<T> => ({ ok: true, value });
/** An adapter whose session changes by notice while the Provider stays mounted. */
function sessionAdapter() {
  let session: Session = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  return { adapter, change: () => act(async () => { session = testSession(['platform:view'], { user: { id: 'u2', name: 'u2' } }); listeners.forEach(listener => listener()); }) };
}
const undoSpec = (run: () => Promise<Result<unknown>>): ActionOutcomeSpec<number> => ({ success: '숨겼습니다.', undo: { run }, onError: vi.fn() });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('useActionOutcome', () => {
  it('success: exactly one info toast that closes itself after 4 s', () => {
    mount();
    act(() => { outcome.report(ok({ id: 'VOC-7' }), { success: '저장했습니다.', onError: vi.fn() }); });
    expect(listed()).toEqual(['저장했습니다.']);
    expect(screen.getByRole('listitem')).toHaveAttribute('data-tone', 'info');
    expect(screen.queryByRole('button')).toBeNull();
    act(() => { vi.advanceTimersByTime(3900); });
    expect(listed()).toEqual(['저장했습니다.']);
    act(() => { vi.advanceTimersByTime(200); });
    expect(listed()).toEqual([]);
  });

  it('success may name the written data', () => {
    mount();
    act(() => { outcome.report(ok({ id: 'VOC-7' }), { success: data => `저장했습니다: ${data.id}`, onError: vi.fn() }); });
    expect(listed()).toEqual(['저장했습니다: VOC-7']);
  });

  it('with undo: one toast with «되돌리기» that stays for the undo window (8 s)', () => {
    mount();
    act(() => { outcome.report(ok(1), { success: '담당을 바꿨습니다.', undo: { run: async () => ok(null) }, onError: vi.fn() }); });
    expect(listed()).toEqual(['담당을 바꿨습니다.되돌리기']);
    act(() => { vi.advanceTimersByTime(7900); });
    expect(listed()).toEqual(['담당을 바꿨습니다.되돌리기']);
    act(() => { vi.advanceTimersByTime(UNDO_WINDOW_MS - 7900 + 100); });
    expect(listed()).toEqual([]);
  });

  it('accepts a label of its own for the undo action', () => {
    mount();
    act(() => { outcome.report(ok(1), { success: '숨겼습니다.', undo: { label: '다시 보이기', run: async () => ok(null) }, onError: vi.fn() }); });
    expect(screen.getByRole('button', { name: '다시 보이기' })).toBeInTheDocument();
  });

  it('undo click: runs once (a double click is still once), dismisses, and says «되돌렸습니다» in a 4 s toast without an action', async () => {
    mount();
    const run = vi.fn(async () => ok(null));
    act(() => { outcome.report(ok(1), { success: '숨겼습니다.', undo: { run }, onError: vi.fn() }); });
    const undo = screen.getByRole('button', { name: '되돌리기' });
    const action = live[0]!.action!.onAction;
    await act(async () => { fireEvent.click(undo); action(); action(); });
    expect(run).toHaveBeenCalledTimes(1);
    expect(listed()).toEqual(['되돌렸습니다']);
    expect(screen.queryByRole('button')).toBeNull();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(listed()).toEqual([]);
  });

  it('uses custom Undo success text for 4 s and falls back for blank text', async () => {
    mount();
    act(() => { outcome.report(ok(1), { success: '공지를 삭제했습니다.', undo: { done: '공지를 되돌렸습니다.', run: async () => ok(null) }, onError: vi.fn() }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    expect(listed()).toEqual(['공지를 되돌렸습니다.']);
    act(() => { vi.advanceTimersByTime(4000); });
    expect(listed()).toEqual([]);
    act(() => { outcome.report(ok(1), { success: '숨겼습니다.', undo: { done: '  ', run: async () => ok(null) }, onError: vi.fn() }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    expect(listed()).toEqual(['되돌렸습니다']);
  });

  it.each([
    ['뷰를 되돌렸습니다.', '뷰를 되돌렸습니다.'],
    ['  ', '되돌렸습니다'],
  ])('reads the Undo success text once after a confirmed result (%j)', async (text, expected) => {
    mount();
    let finish: (result: Result<unknown>) => void = () => {};
    const pending = new Promise<Result<unknown>>(resolve => { finish = resolve; });
    const done = vi.fn(() => text);
    const readDone = vi.fn(() => done);
    const undo = { get done() { return readDone(); }, run: () => pending };
    act(() => { outcome.report(ok(1), { success: '삭제했습니다.', undo, onError: vi.fn() }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    expect(readDone).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    await act(async () => { finish(ok(null)); });
    expect(readDone).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(listed()).toEqual([expected]);
  });

  it('undo failure: one danger toast with the failure message and that the change stays', async () => {
    mount();
    act(() => { outcome.report(ok(1), { success: '숨겼습니다.', undo: { run: async () => ({ ok: false, reason: 'conflict', detail: '다른 사람이 먼저 바꿨습니다.' }) }, onError: vi.fn() }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    expect(listed()).toEqual(['다른 사람이 먼저 바꿨습니다. 변경은 그대로 남아 있습니다.']);
    expect(screen.getByRole('listitem')).toHaveAttribute('data-tone', 'danger');
    expect(screen.queryByRole('button')).toBeNull();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(listed()).toEqual([]);
  });

  it.each([
    { how: 'throws before returning a promise', run: () => { throw new Error('network'); } },
    { how: 'rejects', run: async () => { throw new Error('network'); } },
  ])('undo that $how: no escape, and one danger toast that leaves the status open', async ({ run }) => {
    mount();
    act(() => { outcome.report(ok(1), undoSpec(run)); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    expect(listed()).toEqual(['되돌렸는지 확인하지 못했습니다. 화면을 새로 고쳐 확인해 주세요.']);
    expect(screen.getByRole('listitem')).toHaveAttribute('data-tone', 'danger');
    expect(screen.queryByRole('button')).toBeNull();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(listed()).toEqual([]);
  });

  it.each([
    { which: 'undo', label: '', expected: '되돌리기' } as const,
    { which: 'undo', label: '  \t', expected: '되돌리기' } as const,
    { which: 'open', label: '', expected: '열기' } as const,
    { which: 'open', label: ' ', expected: '열기' } as const,
  ])('a blank $which label falls back to «$expected»', ({ which, label, expected }) => {
    mount();
    act(() => {
      outcome.report(ok(1), which === 'undo'
        ? { success: '숨겼습니다.', undo: { label, run: async () => ok(null) }, onError: vi.fn() }
        : { success: '요청을 만들었습니다.', open: { label, run: vi.fn() }, onError: vi.fn() });
    });
    expect(screen.getByRole('button', { name: expected })).toBeInTheDocument();
  });

  it('open: one 4 s toast with «열기» whose click runs the opener', () => {
    mount();
    const run = vi.fn();
    act(() => { outcome.report(ok(1), { success: '요청을 만들었습니다.', open: { run }, onError: vi.fn() }); });
    expect(listed()).toEqual(['요청을 만들었습니다.열기']);
    act(() => { vi.advanceTimersByTime(3900); });
    fireEvent.click(screen.getByRole('button', { name: '열기' }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('default labels follow the language', () => {
    mount(true);
    fireEvent.click(screen.getByRole('button', { name: 'to english' }));
    act(() => { outcome.report(ok(1), { success: 'Hidden.', undo: { run: async () => ok(null) }, onError: vi.fn() }); });
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    act(() => { outcome.report(ok(1), { success: 'Created.', open: { run: vi.fn() }, onError: vi.fn() }); });
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
  });

  it('after a session change (Provider still mounted) an action kept from the old toast neither runs nor speaks', async () => {
    const { adapter, change } = sessionAdapter();
    render(tree(adapter));
    const undo = vi.fn(async () => ok(null));
    const open = vi.fn();
    act(() => {
      outcome.report(ok(1), undoSpec(undo));
      outcome.report(ok(1), { success: '요청을 만들었습니다.', open: { run: open }, onError: vi.fn() });
    });
    const [first, second] = live;
    await change();
    await act(async () => { first!.action!.onAction(); second!.action!.onAction(); });
    expect(undo).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(listed()).toEqual([]);
  });

  it('the screen unmounts while the Provider and the toast stay: after the session change its action neither runs nor speaks', async () => {
    const run = vi.fn(async () => ok(null));
    const { adapter, change } = sessionAdapter();
    const view = render(tree(adapter));
    act(() => { outcome.report(ok(1), undoSpec(run)); });
    const action = live[0]!.action!.onAction;
    view.rerender(tree(adapter, false));
    // The hook's screen is gone; the observer still draws the toast, so the Provider kept it.
    expect(screenGone).toBe(true);
    expect(listed()).toEqual(['숨겼습니다.되돌리기']);
    expect(live).toHaveLength(1);
    await change();
    expect(listed()).toEqual([]);
    await act(async () => { action(); });
    expect(run).not.toHaveBeenCalled();
    expect(listed()).toEqual([]);
  });

  it('the screen unmounts while the Provider and the toast stay: in the same session its «되돌리기» still runs once and says «되돌렸습니다»', async () => {
    const run = vi.fn(async () => ok(null));
    const { adapter } = sessionAdapter();
    const view = render(tree(adapter));
    act(() => { outcome.report(ok(1), undoSpec(run)); });
    view.rerender(tree(adapter, false));
    // The hook's screen is gone; the observer still draws the toast, so the Provider kept it.
    expect(screenGone).toBe(true);
    expect(listed()).toEqual(['숨겼습니다.되돌리기']);
    expect(live).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    expect(run).toHaveBeenCalledTimes(1);
    expect(listed()).toEqual(['되돌렸습니다']);
    expect(screen.queryByRole('button')).toBeNull();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(listed()).toEqual([]);
  });

  it('a failed write raises no toast and goes to onError with the failure', () => {
    mount();
    const onError = vi.fn();
    const failure: Result<unknown> = { ok: false, reason: 'invalid', detail: '제목을 입력하세요.' };
    act(() => { outcome.report(failure, { success: '저장했습니다.', undo: { run: async () => ok(null) }, onError }); });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(failure);
    expect(listed()).toEqual([]);
  });

  it('is safe to unmount while an undo is running: the late answer raises nothing', async () => {
    let finish!: (result: Result<unknown>) => void;
    const run = vi.fn(() => new Promise<Result<unknown>>(resolve => { finish = resolve; }));
    const view = mount();
    act(() => { outcome.report(ok(1), { success: '숨겼습니다.', undo: { run }, onError: vi.fn() }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    view.unmount();
    // A toast raised on the unmounted provider would arm one Kernel timer.
    const timers = vi.getTimerCount();
    await act(async () => { finish(ok(null)); });
    expect(vi.getTimerCount()).toBe(timers);
  });

  it('settled, then the Provider unmounts before the answer is read: the answer raises nothing', async () => {
    let finish!: (result: Result<unknown>) => void;
    const run = vi.fn(() => new Promise<Result<unknown>>(resolve => { finish = resolve; }));
    const view = mount();
    act(() => { outcome.report(ok(1), undoSpec(run)); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    finish(ok(null));
    // One microtask: the answer's reader is queued, and the Provider unmounts before it runs.
    await Promise.resolve();
    view.unmount();
    const timers = vi.getTimerCount();
    await act(async () => { await Promise.resolve(); });
    expect(vi.getTimerCount()).toBe(timers);
  });

  it('the type refuses a spec without onError, and one with both undo and open', () => {
    type Undo = { run: () => Promise<Result<unknown>> };
    type Open = { run: () => void };
    type WithoutOnError = { success: string; undo: Undo };
    type WithBoth = { success: string; undo: Undo; open: Open; onError: (error: ActionOutcomeError) => void };
    expectTypeOf<WithoutOnError extends ActionOutcomeSpec<number> ? true : false>().toEqualTypeOf<false>();
    expectTypeOf<WithBoth extends ActionOutcomeSpec<number> ? true : false>().toEqualTypeOf<false>();
  });

  // Checked by the package typecheck (a `@ts-expect-error` that no longer errors fails it), not at run time.
  it('at the call boundary: a valid spec passes, a spec without onError and one with both actions are refused', () => {
    const accept = (_spec: ActionOutcomeSpec<number>) => {};
    const onError = (error: ActionOutcomeError) => { void error; };
    accept({ success: '숨겼습니다.', undo: { run: async () => ok<unknown>(null) }, onError });
    accept({ success: '만들었습니다.', open: { run: () => {} }, onError });
    // @ts-expect-error onError is required
    accept({ success: '숨겼습니다.', undo: { run: async () => ok<unknown>(null) } });
    // @ts-expect-error undo and open are mutually exclusive
    accept({ success: '숨겼습니다.', undo: { run: async () => ok<unknown>(null) }, open: { run: () => {} }, onError });
    // @ts-expect-error the error handler takes ActionOutcomeError
    accept({ success: '숨겼습니다.', onError: (error: string) => { void error; } });
  });
});
