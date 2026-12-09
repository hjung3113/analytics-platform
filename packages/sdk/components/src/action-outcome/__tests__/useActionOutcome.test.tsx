// useActionOutcome (ADR-0183 rules 8–9): one success toast per write, «되돌리기» or «열기» as its one action, and an error never carried by a toast alone.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { groupId, type Result } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, UNDO_WINDOW_MS, useI18n, type Toast } from '@ap/kernel';
import { noContext, testAdapter, testSpace, useToastsForTest } from '@ap/kernel/testing';
import { useActionOutcome, type ActionOutcome, type ActionOutcomeSpec } from '../useActionOutcome';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'main' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'Group' }, icon: House, space: testSpace().id }],
  menus: [{ id: 'main', group: groupId('g'), primary: true, label: { ko: 'main', en: 'main' }, description: { ko: '', en: '' }, path: '/main', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

let outcome!: ActionOutcome;
let live: readonly Toast[] = [];
function Driver() {
  outcome = useActionOutcome();
  const toasts = useToastsForTest();
  live = toasts;
  return <ul aria-label="toasts">{toasts.map(toast => <li key={toast.id} data-tone={toast.tone}>{toast.text}{toast.action && <button type="button" onClick={toast.action.onAction}>{toast.action.label}</button>}</li>)}</ul>;
}
function English() {
  const { setLang } = useI18n();
  return <button type="button" onClick={() => setLang('en')}>to english</button>;
}
const mount = (english = false) => render(<I18nProvider><PlatformProvider adapter={testAdapter()} registry={registry}><Driver />{english && <English />}</PlatformProvider></I18nProvider>);
const listed = () => [...screen.getByRole('list', { name: 'toasts' }).children].map(li => li.textContent);
const ok = <T,>(value: T): Result<T> => ({ ok: true, value });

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

  it('the type refuses a spec without onError, and one with both undo and open', () => {
    type Undo = { run: () => Promise<Result<unknown>> };
    type WithoutOnError = { success: string; undo: Undo };
    type WithBoth = { success: string; undo: Undo; open: { run: () => void }; onError: (error: never) => void };
    expectTypeOf<WithoutOnError extends ActionOutcomeSpec<number> ? true : false>().toEqualTypeOf<false>();
    expectTypeOf<WithBoth extends ActionOutcomeSpec<number> ? true : false>().toEqualTypeOf<false>();
  });
});
