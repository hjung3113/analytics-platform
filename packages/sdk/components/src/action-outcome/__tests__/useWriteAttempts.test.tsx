import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, type ActionOutcome, type ActionResponse, type PlatformAdapter, type Result, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, LentPanel, PlatformProvider } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { registerLentPanel, testAdapter, testMenu, testSession, testSpace, useToastsForTest } from '@ap/kernel/testing';
import { useWriteAttempts, type WriteAttemptSpec, type WriteAttempts } from '../useWriteAttempts';

const kind = 'delete';
const source = 'source/rows';
const home = testMenu({ path: '/overview', lentPanels: [{ source, context: {} }] });
const owner = testMenu({
  id: 'source', path: '/source', primary: false,
  panels: [{
    id: 'rows', title: { ko: '목록', en: 'Rows' }, queryInputs: {}, displayInputs: {}, grain: 'dailyStat', outputs: [],
    endpoints: [defineEndpoint<Record<string, never>, string>({
      id: 'source.rows', menuId: 'source', paramKeys: {}, permission: 'platform:view',
      context: {}, requiresScope: false, kinds: [], mergeTimeDomain: false,
    })],
  }],
});
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: home.label, icon: home.icon, space: testSpace().id }],
  menus: [home, owner],
});
const response = (outcome: ActionOutcome): ActionResponse<string> => ({
  outcome, data: outcome === 'ok' ? 'written' : null, version: 'v2',
  fieldErrors: [], replayed: false, correlationId: 'test',
});
const attempt = (send: WriteAttemptSpec<string>['send'], fingerprint = 'v1'): WriteAttemptSpec<string> => ({ send, fingerprint, success: data => 'Saved ' + data });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function reader() {
  let current!: WriteAttempts;
  return {
    get current() { return current; },
    Probe({ onCommit }: { onCommit?: (writes: WriteAttempts, host: ReturnType<typeof useHostPlatform>) => void }) {
      const writes = useWriteAttempts(kind);
      const host = useHostPlatform();
      useLayoutEffect(() => {
        current = writes;
        onCommit?.(writes, host);
      });
      return null;
    },
  };
}
const regular = reader();
const second = reader();
const lent = reader();
registerLentPanel(source, () => <lent.Probe />);

function Toasts() {
  const toasts = useToastsForTest();
  return <ul aria-label="toasts">{toasts.map(toast => <li key={toast.id}>{toast.text}
    {toast.action && <button type="button" onClick={toast.action.onAction}>{toast.action.label}</button>}
  </li>)}</ul>;
}
const listed = () => [...screen.getByRole('list', { name: 'toasts' }).children].map(li => li.textContent);
function tree(adapter: PlatformAdapter, children: React.ReactNode) {
  return <StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{children}<Toasts /></PlatformProvider></I18nProvider></StrictMode>;
}
beforeEach(() => {
  // The real LentPanel resolves its receiver from the current route.
  window.history.replaceState(null, '', registry.menuById(home.id).path + '?v=1');
});
afterEach(cleanup);

describe('S2 Provider-owned write attempts', () => {
  // A screen-local lock would lose track of a write still in flight after remount.
  it('shares a lock across instances and remounts, while another id may send', async () => {
    const held = deferred<ActionResponse<string>>();
    const send = vi.fn(() => held.promise);
    const duplicate = vi.fn(async () => response('ok'));
    const another = vi.fn(async () => response('conflict'));
    const adapter = testAdapter();
    const view = render(tree(adapter, <><regular.Probe /><second.Probe /></>));
    act(() => { void regular.current.run('a', attempt(send)); });
    expect(second.current.of('a', 'v2')).toEqual({ phase: 'sending', prior: null });

    view.rerender(tree(adapter, <second.Probe key="reopened" />));
    expect(second.current.of('a')).toEqual({ phase: 'sending', prior: null });
    await act(async () => {
      second.current.dismiss('a');
      await second.current.run('a', attempt(duplicate, 'v2'));
      await second.current.run('b', attempt(another));
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(duplicate).not.toHaveBeenCalled();
    expect(second.current.failed).toEqual(['b']);
    expect(listed()).toEqual([]);

    await act(async () => { held.resolve(response('ok')); });
    expect(second.current.of('a', 'v1')).toBeUndefined();
    expect(second.current.done).toEqual({ id: 'a', seq: 1 });
    expect(second.current.epoch).toBe(1);
    expect(listed()).toEqual(['Saved written']);
  });

  it.each(['conflict', 'unknown'] as const)('draws %s only for the matching row fingerprint', async outcome => {
    render(tree(testAdapter(), <regular.Probe />));
    const spec = attempt(async () => response(outcome));
    await act(() => regular.current.run('a', spec));
    const failed = outcome === 'conflict' ? { phase: 'refused', outcome } : { phase: 'unknown' };
    expect(regular.current.of('a', 'v1')).toEqual(failed);
    expect(regular.current.of('a', 'v2')).toBeUndefined();
    expect(regular.current.of('a')).toBeUndefined();
    expect(regular.current.failed).toEqual(['a']);

    const pending = deferred<ActionResponse<string>>();
    act(() => { void regular.current.run('a', attempt(() => pending.promise)); });
    expect(regular.current.of('a', 'v2')).toEqual({ phase: 'sending', prior: outcome });
    expect(regular.current.failed).toEqual([]);
    await act(async () => { pending.resolve(response('ok')); });
  });

  it('masks records during the generation commit, drops old settles and keeps both counters rising', async () => {
    let session: Session = testSession(['platform:view']);
    const listeners = new Set<() => void>();
    const adapter = testAdapter({
      session: () => session,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    });
    const oldSend = deferred<ActionResponse<string>>();
    const committed = vi.fn<(visible: unknown, stored: boolean) => void>();
    render(tree(adapter, <regular.Probe onCommit={(writes, host) => {
      if (host.user?.id === 'new') committed(writes.of('failed', 'v1'), host.writeAttempts.snapshot(kind).records.has('failed'));
    }} />));
    await act(() => regular.current.run('first', attempt(async () => response('ok'))));
    await act(() => regular.current.run('failed', attempt(async () => response('conflict'))));
    act(() => { void regular.current.run('late', attempt(() => oldSend.promise)); });
    const retainedDone = regular.current.done;
    await act(async () => {
      session = testSession(['platform:view'], { user: { id: 'new', name: 'New' } });
      listeners.forEach(listener => listener());
    });
    expect(committed.mock.calls[0]).toEqual([undefined, true]);
    expect(committed).toHaveBeenLastCalledWith(undefined, false);
    expect(regular.current.failed).toEqual([]);
    expect(regular.current.of('late')).toBeUndefined();
    expect(regular.current.epoch).toBe(1);
    expect(regular.current.done).toBe(retainedDone);
    await act(async () => { oldSend.resolve(response('ok')); });
    expect(regular.current.epoch).toBe(1);
    expect(regular.current.done).toBe(retainedDone);
    expect(listed()).toEqual([]);
    await act(() => regular.current.run('late', attempt(async () => response('ok'))));
    expect(regular.current.done).toEqual({ id: 'late', seq: 2 });
    expect(regular.current.epoch).toBe(2);
  });

  it('allows a lent list to read epoch with no writes or records', async () => {
    const session = testSession(['platform:view']);
    render(tree(testAdapter({ session: () => session }), <><regular.Probe /><LentPanel source={source} /></>));
    const send = vi.fn(async () => response('ok'));
    await act(() => regular.current.run('first', attempt(send)));
    await act(() => regular.current.run('failed', attempt(async () => response('conflict'))));
    expect(lent.current.epoch).toBe(1);
    expect(lent.current.failed).toEqual([]);
    expect(lent.current.of('failed', 'v1')).toBeUndefined();
    act(() => { lent.current.dismiss('failed'); });
    expect(regular.current.failed).toEqual(['failed']);
    await act(() => lent.current.run('other', attempt(send)));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('memoizes record readers and failure ids when the snapshot is unchanged', async () => {
    const adapter = testAdapter();
    const view = render(tree(adapter, <><regular.Probe /></>));
    await act(() => regular.current.run('a', attempt(async () => response('conflict'))));
    const before = regular.current;
    view.rerender(tree(adapter, <><regular.Probe /><second.Probe /></>));
    expect(regular.current.of).toBe(before.of);
    expect(regular.current.failed).toBe(before.failed);
  });
});

describe('S3 Undo confirmation', () => {
  it.each(['ok', 'refusal', 'unconfirmed'] as const)('advances epoch only after an Undo %s', async outcome => {
    render(tree(testAdapter(), <regular.Probe />));
    const undo = deferred<Result<unknown>>();
    const run = vi.fn(() => undo.promise);
    await act(() => regular.current.run('a', {
      ...attempt(async () => response('ok')),
      undo: answer => {
        expect(answer.version).toBe('v2');
        return { run };
      },
    }));
    const done = regular.current.done;
    act(() => { fireEvent.click(screen.getByRole('button', { name: '되돌리기' })); });
    expect(run).toHaveBeenCalledTimes(1);
    expect(regular.current.epoch).toBe(1);
    await act(async () => {
      if (outcome === 'unconfirmed') undo.reject(new Error('offline'));
      else undo.resolve(outcome === 'ok' ? { ok: true, value: null } : { ok: false, reason: 'conflict' });
    });
    expect(regular.current.epoch).toBe(outcome === 'ok' ? 2 : 1);
    expect(regular.current.done).toBe(done);
    expect(listed()).toHaveLength(1);
  });
});
