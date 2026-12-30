import { Activity, StrictMode, useLayoutEffect, useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { buildQuery, defineEndpoint, emptyGlobal, groupId, spaceId, type QueryHistoryEntry, type QueryHistoryStore } from '@ap/contracts';
import { useMenuQuery } from '../query';
import { PaneQueryDraftProvider, PaneScreenProvider, PlatformProvider, useHostPlatform } from '../../platform/platform';
import { historyChanged, useQueryHistory, type QueryHistory } from '../query-history';
import { createRegistry } from '../../registry/registry';
import { noContext, resolvesEveryEquipment, testAdapter, testSession, testSpace } from '../../testing';
import { I18nProvider } from '../../i18n';

const menu = { id: 'home', group: groupId('overview'), primary: true, path: '/', icon: House, label: { ko: '조회', en: 'Query' }, description: { ko: '', en: '' }, permission: 'platform:view' as const, requiresScope: true, context: { ...noContext, time: 'apply' as const }, pageType: 'analysis' as const, features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: ['filter'], query: { mode: 'apply' as const } };
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }], menus: [menu] });
const endpoint = defineEndpoint<{}, null>({ id: 'fixture.history', menuId: 'home', permission: 'platform:view', requiresScope: true, context: { time: 'apply' }, paramKeys: {}, kinds: [], mergeTimeDomain: false });
const global = (scopeId: string) => ({ ...emptyGlobal, scopeId, from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' });
const saved = (scopeId: string, id: string, lastAppliedAt = 1, roomNames: string[] | null = null): QueryHistoryEntry => ({ id, query: buildQuery({ ...global(scopeId), roomNames }, [['filter', id]]), schemaVersion: 1, count: 1, lastAppliedAt });

let history: ReturnType<typeof useQueryHistory>;
let screen: ReturnType<typeof useHostPlatform>;
function Probe() { history = useQueryHistory(); screen = useHostPlatform(); useMenuQuery(endpoint, {}); return null; }
afterEach(cleanup);

type Call = { scope: string | null; settle: (how: 'ok' | 'fail') => Promise<void> };
/** A store whose answers come one at a time, in the order a case asks for. `free` answers every read at once. */
async function open(scope = 'MEM', mem = [saved('MEM', 'mem-1', 2), saved('MEM', 'mem-2')]) {
  const lists: Record<string, QueryHistoryEntry[]> = { MEM: mem, DIE: [saved('DIE', 'die-1', 2), saved('DIE', 'die-2')] };
  const held = { reads: [] as Call[], records: [] as Call[], removes: [] as Call[], clears: [] as Call[] };
  let free = true;
  let scopeAnswer: Promise<void> | null = null;
  let checks = 0;
  const grant: { rooms: string[]; ask?: () => Promise<string[]> } = { rooms: ['PHOTO'] };
  const listeners = new Set<() => void>();
  let session = testSession(['platform:view']);
  const hold = <T,>(calls: Call[], scopeId: string | null, answer: () => T) => new Promise<T>((resolve, reject) => {
    calls.push({ scope: scopeId, settle: how => act(async () => { if (how === 'ok') resolve(answer()); else reject(new Error('refused')); }) });
  });
  const store: QueryHistoryStore = {
    list: ({ scopeId }) => { const now = lists[scopeId ?? ''] ?? []; return free ? Promise.resolve(now) : hold(held.reads, scopeId, () => now); },
    record: ({ scopeId }) => hold(held.records, scopeId, () => undefined),
    remove: ({ scopeId }) => hold(held.removes, scopeId, () => undefined),
    clear: ({ scopeId }) => hold(held.clears, scopeId, () => undefined),
  };
  window.history.replaceState(null, '', '/' + buildQuery(global(scope)));
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, validateScope: async () => { checks++; await scopeAnswer; return { status: 'valid', grantedRooms: grant.ask ? await grant.ask() : grant.rooms }; } })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(screen.scope.status).toBe('valid'));
  await act(async () => { history.open(); });
  await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: (lists[scope] ?? []).map(row => row.id) }));
  free = false;
  return {
    held, grant,
    checked: () => checks,
    /** The same Scope is validated again; the answer waits for the returned function. */
    recheck: async () => {
      let answer!: () => void;
      scopeAnswer = new Promise(resolve => { answer = resolve; });
      await act(async () => { screen.retryScope(); });
      expect(screen.scope.status).toBe('validating');
      return async () => { scopeAnswer = null; await act(async () => { answer(); }); await waitFor(() => expect(screen.scope.status).toBe('valid')); };
    },
    /** Every check of the Scope waits for the returned function. */
    holdChecks: () => { let answer!: () => void; scopeAnswer = new Promise(resolve => { answer = resolve; }); return () => { scopeAnswer = null; answer(); }; },
    replaceSession: async () => { await act(async () => { session = { ...session }; listeners.forEach(listener => { listener(); }); }); await waitFor(() => expect(screen.scope.status).toBe('valid')); },
    /** Another screen changed the list of MEM, so this one reads it again. */
    reread: async (now: QueryHistoryEntry[]) => { lists.MEM = now; await act(async () => { historyChanged(store, { userId: session.user.id, menuId: 'home', scopeId: 'MEM' }); }); },
    apply: async (filter: string) => { act(() => screen.queryDraft.setDraftPage({ filter })); await act(async () => { screen.queryDraft.apply(); }); await waitFor(() => expect(held.records).toHaveLength(1)); },
    go: async (to: string) => { await act(async () => { screen.setGlobal({ scopeId: to }); }); await waitFor(() => expect(screen.scope.status).toBe('valid')); },
  };
}
/** What the person can read: the values of the rows whose condition is shown, or the state of a row that shows none. */
const shown = () => ({ status: history.status, rows: history.entries.map(row => row.status === 'ready' ? row.candidate.page[0]?.[1] : row.status) });
const last = (calls: Call[]) => { const call = calls.at(-1); if (!call) throw new Error('nothing was asked'); return call; };

/** Every order of the steps that keeps each pair of `before` in its order. */
function orders<T extends string>(steps: readonly T[], before: readonly (readonly [T, T])[]): T[][] {
  if (steps.length === 0) return [[]];
  return steps.filter(step => !before.some(([first, then]) => then === step && steps.includes(first)))
    .flatMap(step => orders(steps.filter(other => other !== step), before).map(rest => [step, ...rest]));
}

type Write = 'record' | 'remove' | 'clear';
async function start(page: Awaited<ReturnType<typeof open>>, write: Write): Promise<Call> {
  if (write === 'record') { await page.apply('new'); return last(page.held.records); }
  await act(async () => { void (write === 'remove' ? history.remove('mem-1') : history.clear()); });
  return last(write === 'remove' ? page.held.removes : page.held.clears);
}

describe.each(['record', 'remove', 'clear'] as const)('a %s that is answered late (#5092)', write => {
  const moves = orders(['answer', 'switch', 'read'] as const, [['switch', 'read']]);
  it.each((['ok', 'fail'] as const).flatMap(how => moves.map(order => [how, order.join(' → '), order] as const)))('leaves the list of the Scope the person changed to (%s: %s)', async (how, _name, order) => {
    const page = await open();
    const call = await start(page, write);
    const steps = { answer: () => call.settle(how), switch: () => page.go('DIE'), read: () => last(page.held.reads).settle('ok') };
    for (const step of order) await steps[step]();
    expect(history.status).toBe('ready');
    expect(history.entries.map(row => row.id)).toEqual(['die-1', 'die-2']);
    expect(page.held.reads.filter(read => read.scope === 'DIE')).toHaveLength(1);
  });

  const rereads = orders(['fail', 'reread', 'read'] as const, [['reread', 'read']]);
  it.each(rereads.map(order => [order.join(' → '), order] as const))('that fails keeps the rows, and is told until a later read (%s)', async (_name, order) => {
    const page = await open();
    const call = await start(page, write);
    const steps = {
      fail: async () => { await call.settle('fail'); expect(history.status).toBe('unavailable'); expect(history.entries).not.toHaveLength(0); },
      reread: () => page.reread([saved('MEM', 'mem-2')]),
      read: () => last(page.held.reads).settle('ok'),
    };
    for (const step of order) await steps[step]();
    expect(shown()).toEqual({ status: order[0] === 'fail' ? 'ready' : 'unavailable', rows: ['mem-2'] });
  });
});

it('a read that fails leaves no rows, and the next one brings the current list (#5092)', async () => {
  const page = await open();
  await page.reread([saved('MEM', 'mem-2')]);
  expect(shown()).toEqual({ status: 'loading', rows: ['loading', 'loading'] });
  await last(page.held.reads).settle('fail');
  expect(shown()).toEqual({ status: 'unavailable', rows: [] });
  await page.reread([saved('MEM', 'mem-2')]);
  await last(page.held.reads).settle('ok');
  expect(shown()).toEqual({ status: 'ready', rows: ['mem-2'] });
});

it.each([[0, 1], [1, 0]])('the newest of two reads decides when they are answered in the order %i, %i (#5092)', async (...order) => {
  const page = await open();
  await page.reread([saved('MEM', 'mem-1')]);
  await page.reread([saved('MEM', 'mem-2')]);
  for (const at of order) await page.held.reads[at]?.settle(at === 0 ? 'fail' : 'ok');
  expect(shown()).toEqual({ status: 'ready', rows: ['mem-2'] });
});

describe.each(['record', 'remove', 'clear'] as const)('a %s of an earlier visit of the same Scope (#5092)', write => {
  it('that fails says nothing in the list of the new visit', async () => {
    const page = await open();
    const call = await start(page, write);
    await page.go('DIE');
    await page.go('MEM');
    await last(page.held.reads).settle('ok');
    await call.settle('fail');
    expect(history.status).toBe('ready');
    expect(history.entries.map(row => row.id)).toEqual(['mem-1', 'mem-2']);
  });

  it.each(['a new visit', 'a new session'] as const)('that succeeds is read by the list of %s, because the stored rows changed', async owner => {
    const page = await open();
    const call = await start(page, write);
    if (owner === 'a new visit') { await page.go('DIE'); await page.go('MEM'); } else await page.replaceSession();
    await last(page.held.reads).settle('ok');
    const reads = page.held.reads.length;
    await call.settle('ok');
    expect(page.held.reads).toHaveLength(reads + 1);
  });
});

describe('the Scope is validated again while the list is open (#5092)', () => {
  it('checks the rows for the new answer without reading the list again, and shows no value of a room that was taken away', async () => {
    const page = await open('MEM', [saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')]);
    const answer = await page.recheck();
    page.grant.rooms = [];
    await answer();
    await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['unavailable', 'plain'] }));
    page.grant.rooms = ['PHOTO'];
    await (await page.recheck())();
    await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['photo', 'plain'] }));
    expect(page.held.reads).toHaveLength(0);
  });

  it('checks the rows of a read that ended meanwhile, also when a failure is told', async () => {
    const page = await open();
    const call = await start(page, 'remove');
    const answer = await page.recheck();
    await page.reread([saved('MEM', 'mem-2')]);
    await call.settle('fail');
    await last(page.held.reads).settle('ok');
    expect(shown()).toEqual({ status: 'unavailable', rows: ['loading'] });
    await answer();
    await waitFor(() => expect(shown()).toEqual({ status: 'unavailable', rows: ['mem-2'] }));
  });

  it('refuses a restore that was held from before', async () => {
    const page = await open();
    const { restore, entries } = history;
    const [row] = entries;
    if (!row) throw new Error('no row');
    const answer = await page.recheck();
    await act(async () => { expect(await restore(row)).toBe(false); });
    await answer();
    expect(screen.queryDraft.draft.page).toEqual([]);
  });
});

it.each(['before', 'after'] as const)('refuses to restore a row when the list is read again %s the person asked (#5092)', async when => {
  const page = await open();
  const { restore, entries } = history;
  const [row] = entries;
  if (!row) throw new Error('no row');
  const answer = page.holdChecks();
  let restored!: Promise<boolean>;
  const ask = async () => { await act(async () => { restored = restore(row); }); };
  const reread = () => page.reread([saved('MEM', 'mem-2')]);
  if (when === 'before') { await reread(); await ask(); await last(page.held.reads).settle('fail'); } else { await ask(); await reread(); }
  await act(async () => { answer(); });
  expect(await restored).toBe(false);
  expect(screen.queryDraft.draft.page).toEqual([]);
});

it.each(['remove', 'clear'] as const)('a restore that waits for its check brings no row back after a %s succeeded and the read after it failed (#5092)', async write => {
  const page = await open();
  const { restore, entries } = history;
  const [row] = entries;
  if (!row) throw new Error('no row');
  const answer = page.holdChecks();
  let restored!: Promise<boolean>;
  await act(async () => { restored = restore(row); });
  await act(async () => { void (write === 'remove' ? history.remove(row.id) : history.clear()); });
  await last(write === 'remove' ? page.held.removes : page.held.clears).settle('ok');
  await last(page.held.reads).settle('fail');
  await act(async () => { answer(); });
  expect(await restored).toBe(false);
  expect(screen.queryDraft.draft.page).toEqual([]);
});

it('a failure told while a row is being restored does not stop it (#5092)', async () => {
  const page = await open();
  const call = await start(page, 'remove');
  const [row] = history.entries;
  if (!row) throw new Error('no row');
  let restored!: Promise<boolean>;
  act(() => { restored = history.restore(row); });
  await call.settle('fail');
  expect(await restored).toBe(true);
});

describe('an action and its failure belong to the visit they came from (#5092)', () => {
  it.each(['record', 'remove', 'clear'] as const)('a refused %s is not told after Back to the same address', async write => {
    const page = await open();
    // An Apply writes its own entry; the others need one more entry of this address to come back from.
    if (write !== 'record') await act(async () => { window.history.pushState(window.history.state, '', window.location.href); window.dispatchEvent(new PopStateEvent('popstate')); });
    const call = await start(page, write);
    const { visit } = screen;
    await act(async () => {
      if (write === 'record') window.dispatchEvent(new PopStateEvent('popstate'));
      else await new Promise<void>(resolve => { window.addEventListener('popstate', () => { resolve(); }, { once: true }); window.history.back(); });
    });
    expect(visit.isCurrent()).toBe(false);
    await call.settle('fail');
    expect(shown()).toEqual({ status: 'ready', rows: ['mem-1', 'mem-2'] });
  });

  it.each(['remove', 'clear'] as const)('a held %s of an earlier visit sends nothing', async write => {
    const page = await open();
    const old = history;
    await page.go('DIE');
    await page.go('MEM');
    await last(page.held.reads).settle('ok');
    await act(async () => { void (write === 'remove' ? old.remove('mem-1') : old.clear()); });
    expect(write === 'remove' ? page.held.removes : page.held.clears).toHaveLength(0);
  });

  it('a held restore takes no row of the next answer about the Scope, and asks nothing for it', async () => {
    const page = await open('MEM', [saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')]);
    const { restore } = history;
    const answer = await page.recheck();
    const [row] = history.entries;
    if (!row) throw new Error('no row');
    const asked = page.checked();
    await act(async () => { expect(await restore(row)).toBe(false); });
    expect(page.checked()).toBe(asked);
    await answer();
    expect(screen.queryDraft.draft.page).toEqual([]);
  });
});

it('a held open of an earlier visit sets no mark: the rows stay unchecked after the next read of the key (#5092)', async () => {
  const rows = [saved('MEM', 'mem-1', 2), saved('MEM', 'mem-2')];
  let hold = false;
  let answer!: () => void;
  let reads = 0;
  const session = testSession(['platform:view']);
  const store: QueryHistoryStore = { list: () => { reads++; return hold ? new Promise<QueryHistoryEntry[]>(resolve => { answer = () => resolve(rows); }) : Promise.resolve(rows); }, record: async () => {}, remove: async () => {}, clear: async () => {} };
  window.history.replaceState(null, '', '/' + buildQuery(global('MEM')));
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  // A provider that has not opened checks none of its rows.
  await waitFor(() => expect(history.status).toBe('ready'));
  expect(shown()).toEqual({ status: 'ready', rows: ['loading', 'loading'] });
  const held = history;
  // Back to the same address is another visit.
  await act(async () => { window.history.pushState(window.history.state, '', window.location.href); window.dispatchEvent(new PopStateEvent('popstate')); });
  hold = true;
  const before = reads;
  await act(async () => { held.open(); });
  expect(reads).toBe(before);
  await act(async () => { historyChanged(store, { userId: session.user.id, menuId: 'home', scopeId: 'MEM' }); });
  expect(reads).toBe(before + 1);
  await act(async () => { answer(); });
  await waitFor(() => expect(history.status).toBe('ready'));
  expect(shown()).toEqual({ status: 'ready', rows: ['loading', 'loading'] });
});

describe('a refusal of a row stands until the list or the Scope answer is new (#5092)', () => {
  /** Each check of the Scope waits; `answer` gives the rooms to the check with that number, counted from the call. */
  async function asked() {
    const page = await open('MEM', [saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')]);
    const waiting: ((rooms: string[]) => void)[] = [];
    page.grant.ask = () => new Promise(resolve => { waiting.push(resolve); });
    const [row] = history.entries;
    if (!row) throw new Error('no row');
    return { page, waiting, begin: async () => { let done!: Promise<boolean>; await act(async () => { done = history.restore(row); }); return { done }; }, answer: (at: number, rooms: string[]) => act(async () => { waiting[at]?.(rooms); }) };
  }

  it('two restores of one row: the late allowance of the first does not pass the refusal of the second', async () => {
    const { begin, answer } = await asked();
    const first = await begin();
    const second = await begin();
    await answer(1, []);
    expect(await second.done).toBe(false);
    await answer(0, ['PHOTO']);
    expect(await first.done).toBe(false);
    expect(shown().rows).toEqual(['unavailable', 'plain']);
    expect(screen.queryDraft.draft.page).toEqual([]);
  });

  it('a refusal that comes after the person edited the draft stays in the list, and the edit stays', async () => {
    const { begin, answer } = await asked();
    const { done } = await begin();
    act(() => screen.queryDraft.setDraftPage({ filter: 'person-edit' }));
    await answer(0, []);
    expect(await done).toBe(false);
    expect(screen.queryDraft.draft.page).toEqual([['filter', 'person-edit']]);
    expect(history.entries[0]).toMatchObject({ status: 'unavailable', reason: 'permission' });
    expect(history.entries[0]).not.toHaveProperty('candidate');
    expect(shown()).toEqual({ status: 'ready', rows: ['unavailable', 'plain'] });
  });

  it.each(['the check of the list', 'the restore'] as const)('a restore during the check of a new list: %s is refused first', async refused => {
    const { page, begin, answer, waiting } = await asked();
    await page.reread([saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')]);
    await last(page.held.reads).settle('ok');
    expect(waiting).toHaveLength(1);
    const { done } = await begin();
    expect(waiting).toHaveLength(2);
    const [first, second] = refused === 'the restore' ? [1, 0] : [0, 1];
    await answer(first, []);
    await answer(second, ['PHOTO']);
    expect(await done).toBe(false);
    expect(shown().rows).toEqual(['unavailable', 'plain']);
    expect(screen.queryDraft.draft.page).toEqual([]);
  });
});

it('opening joins the first read, and opening again tries a failed one again (#5092)', async () => {
  const reads: ((how: 'ok' | 'fail') => void)[] = [];
  const session = testSession(['platform:view']);
  const store: QueryHistoryStore = { list: () => new Promise((resolve, reject) => { reads.push(how => { if (how === 'ok') resolve([saved('MEM', 'a', 2), saved('MEM', 'b')]); else reject(new Error('refused')); }); }), record: async () => {}, remove: async () => {}, clear: async () => {} };
  window.history.replaceState(null, '', '/' + buildQuery(global('MEM')));
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: [] }) })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(screen.scope.status).toBe('valid'));
  const before = reads.length;
  await act(async () => { history.open(); });
  expect(reads).toHaveLength(before);
  await act(async () => { reads.forEach(answer => { answer('fail'); }); });
  expect(shown()).toEqual({ status: 'unavailable', rows: [] });
  await act(async () => { history.open(); });
  expect(reads).toHaveLength(before + 1);
  await act(async () => { reads.at(-1)?.('ok'); });
  await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['a', 'b'] }));
});

it('opening again reads the list again, and no row shows a value until the check that began after that read answered (#5092)', async () => {
  const page = await open('MEM', [saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')]);
  const answer = page.holdChecks();
  page.grant.rooms = [];
  await act(async () => { history.open(); });
  expect(shown()).toEqual({ status: 'loading', rows: ['loading', 'loading'] });
  expect(history.entries.filter(row => 'candidate' in row)).toEqual([]);
  await last(page.held.reads).settle('ok');
  expect(shown()).toEqual({ status: 'ready', rows: ['loading', 'loading'] });
  expect(history.entries.filter(row => 'candidate' in row)).toEqual([]);
  await act(async () => { answer(); });
  await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['unavailable', 'plain'] }));
});

it('a check of an earlier opening that answers after the list was read again changes nothing (#5092)', async () => {
  const page = await open('MEM', [saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')]);
  const waiting: ((rooms: string[]) => void)[] = [];
  page.grant.ask = () => new Promise(resolve => { waiting.push(resolve); });
  await act(async () => { history.open(); });
  expect(page.held.reads).toHaveLength(1);
  await last(page.held.reads).settle('ok');
  expect(waiting).toHaveLength(1);
  await act(async () => { history.open(); });
  expect(page.held.reads).toHaveLength(2);
  await last(page.held.reads).settle('ok');
  expect(waiting).toHaveLength(2);
  await act(async () => { waiting[0]?.(['PHOTO']); });
  expect(history.entries.filter(row => 'candidate' in row)).toEqual([]);
  await act(async () => { waiting[1]?.([]); });
  await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['unavailable', 'plain'] }));
});

it('a check whose list was replaced while it waited for the Scope asks nothing about the equipment (#5092)', async () => {
  const fixed = (id: string, equipment: string): QueryHistoryEntry => ({ id, query: buildQuery({ ...global('MEM'), roomNames: ['PHOTO'], selection: [equipment] }, [['filter', id]]), schemaVersion: 1, count: 1, lastAppliedAt: 2 });
  let rows = [fixed('a', 'EQ-A')];
  let free = true;
  /** From then on every check of the Scope waits for `waiting`; the Scope of the screen itself is answered at once. */
  let hold = false;
  const reads: (() => void)[] = [];
  const waiting: ((rooms: string[]) => void)[] = [];
  const asked: string[][] = [];
  const session = testSession(['platform:view']);
  const store: QueryHistoryStore = { list: () => free ? Promise.resolve(rows) : new Promise<QueryHistoryEntry[]>(resolve => { reads.push(() => resolve(rows)); }), record: async () => {}, remove: async () => {}, clear: async () => {} };
  window.history.replaceState(null, '', '/' + buildQuery(global('MEM')));
  const rooms = (): Promise<string[]> => hold ? new Promise<string[]>(resolve => { waiting.push(resolve); }) : Promise.resolve(['PHOTO']);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: await rooms() }), resolveSelection: async input => { asked.push([...input.ids]); return resolvesEveryEquipment(input); } })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(screen.scope.status).toBe('valid'));
  hold = true;
  await waitFor(() => expect(history.status).toBe('ready'));
  // List A is open, and its check of the Scope waits.
  await act(async () => { history.open(); });
  expect(waiting).toHaveLength(1);
  // Opened again: list B is read and checked while the check of A still waits.
  rows = [fixed('b', 'EQ-B')];
  free = false;
  await act(async () => { history.open(); });
  await act(async () => { reads.at(-1)?.(); });
  expect(waiting).toHaveLength(2);
  await act(async () => { waiting[1]?.(['PHOTO']); });
  await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['b'] }));
  expect(asked).toEqual([['EQ-B']]);
  // The answer about the Scope that A waited for comes last: A is not the list any more, so nothing is asked about its equipment.
  await act(async () => { waiting[0]?.(['PHOTO']); });
  expect(asked).toEqual([['EQ-B']]);
  expect(shown()).toEqual({ status: 'ready', rows: ['b'] });
});

it('a list whose tag was replaced checks nothing again until it is opened (#5092)', async () => {
  const page = await open();
  await page.go('DIE');
  await last(page.held.reads).settle('ok');
  expect(shown()).toEqual({ status: 'ready', rows: ['loading', 'loading'] });
  await act(async () => { history.open(); });
  await last(page.held.reads).settle('ok');
  await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['die-1', 'die-2'] }));
});

it('opening twice while a read is under way sends one read (#5092)', async () => {
  const page = await open();
  await act(async () => { history.open(); history.open(); });
  expect(page.held.reads).toHaveLength(1);
  await last(page.held.reads).settle('ok');
  await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['mem-1', 'mem-2'] }));
});

describe('an opening ends with the function `open()` returns (#5092)', () => {
  const list = [saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')];
  const checked = { status: 'ready', rows: ['photo', 'plain'] };
  const unchecked = { status: 'ready', rows: ['loading', 'loading'] };

  it('ending it removes what its checks found, keeps the rows and checks nothing again', async () => {
    const page = await open('MEM', list);
    let end!: () => void;
    await act(async () => { end = history.open(); });
    await last(page.held.reads).settle('ok');
    await waitFor(() => expect(shown()).toEqual(checked));
    const checks = page.checked();
    await act(async () => { end(); });
    expect(shown()).toEqual(unchecked);
    expect(history.entries.map(row => row.id)).toEqual(['photo', 'plain']);
    expect(page.checked()).toBe(checks);
  });

  it('an end of an earlier opening, called again, does not end the present one', async () => {
    const page = await open('MEM', list);
    let endEarlier!: () => void;
    await act(async () => { endEarlier = history.open(); });
    await act(async () => { endEarlier(); });
    let endPresent!: () => void;
    await act(async () => { endPresent = history.open(); });
    await last(page.held.reads).settle('ok');
    await waitFor(() => expect(shown()).toEqual(checked));
    const checks = page.checked();
    await act(async () => { endEarlier(); endEarlier(); });
    expect(shown()).toEqual(checked);
    expect(page.checked()).toBe(checks);
    await act(async () => { endPresent(); });
    expect(shown()).toEqual(unchecked);
  });

  it('an end held from before the Scope changed does nothing to the opening of the new Scope', async () => {
    const page = await open('MEM', list);
    let end!: () => void;
    await act(async () => { end = history.open(); });
    await page.go('DIE');
    await last(page.held.reads).settle('ok');
    await act(async () => { history.open(); });
    await last(page.held.reads).settle('ok');
    await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['die-1', 'die-2'] }));
    const checks = page.checked();
    await act(async () => { end(); });
    expect(shown()).toEqual({ status: 'ready', rows: ['die-1', 'die-2'] });
    expect(page.checked()).toBe(checks);
  });

  /** A screen with no condition, so its newest row is restored by itself once a check found it. Every read of the list waits, and no room is granted. */
  function empty(rows: QueryHistoryEntry[]) {
    const reads: (() => void)[] = [];
    let checks = 0;
    const session = testSession(['platform:view']);
    const store: QueryHistoryStore = { list: () => new Promise<QueryHistoryEntry[]>(resolve => { reads.push(() => resolve(rows)); }), record: async () => {}, remove: async () => {}, clear: async () => {} };
    window.history.replaceState(null, '', '/' + buildQuery({ ...emptyGlobal, scopeId: 'MEM' }));
    render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, validateScope: async () => { checks++; return { status: 'valid', grantedRooms: [] }; } })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
    return { reads, checked: () => checks, answer: () => act(async () => { reads.at(-1)?.(); }) };
  }

  it('a provider that opened and closed before the first read answered still restores the newest row by itself', async () => {
    const page = empty([saved('MEM', 'a', 2), saved('MEM', 'b')]);
    // The read under way is not sent again: the opening joins it.
    await waitFor(() => expect(page.reads.length).toBeGreaterThan(0));
    await act(async () => {});
    const reads = page.reads.length;
    let end!: () => void;
    await act(async () => { end = history.open(); });
    expect(page.reads).toHaveLength(reads);
    await act(async () => { end(); });
    await page.answer();
    await waitFor(() => expect(screen.queryDraft.draft.page).toEqual([['filter', 'a']]));
    expect(shown()).toEqual({ status: 'ready', rows: ['a', 'loading'] });
  });

  it('after an ended opening no row is checked in advance once the draft is initialized', async () => {
    // The newest row asks for a room that is not granted: the address stays empty, and the draft is initialized without a restore.
    const page = empty(list);
    let end!: () => void;
    await act(async () => { end = history.open(); });
    await page.answer();
    await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['unavailable', 'plain'] }));
    expect(screen.queryDraft.draft.page).toEqual([]);
    const checks = page.checked();
    await act(async () => { end(); });
    expect(shown()).toEqual(unchecked);
    expect(page.checked()).toBe(checks);
  });
});

it('one accepted write makes each list of its key read once, however many providers of a pane listen (#5092)', async () => {
  let reads = 0;
  let rows = [saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')];
  const seen: (QueryHistory | undefined)[] = [];
  const session = testSession(['platform:view']);
  const store: QueryHistoryStore = { list: async () => { reads++; return rows; }, record: async () => {}, remove: async (_, id) => { rows = rows.filter(row => row.id !== id); }, clear: async () => {} };
  const shownScreen = { menuId: 'home', params: {}, query: buildQuery(global('MEM')) };
  function One({ at }: { at: number }) { seen[at] = useQueryHistory(); return null; }
  /** One pane with `providers` providers; each pane has its own list state. */
  function Pane({ pane, providers }: { pane: string; providers: number }) {
    return <PaneQueryDraftProvider screens={{ [pane]: shownScreen }}>{Array.from({ length: providers }, (_, at) => <PaneScreenProvider key={at} paneId={pane} screen={shownScreen} onChange={() => {}} onLeave={() => {}}><One at={pane === 'p' ? at : 2} /></PaneScreenProvider>)}</PaneQueryDraftProvider>;
  }
  // The main screen behind the panes has a list of another Scope, so it does not read for this key.
  window.history.replaceState(null, '', '/' + buildQuery(global('DIE')));
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO'] }) })} queryHistory={store}><Pane pane="p" providers={2} /><Pane pane="q" providers={1} /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(seen.map(now => now?.entries.map(row => row.id))).toEqual([['photo', 'plain'], ['photo', 'plain'], ['photo', 'plain']]));
  await act(async () => {});
  const before = reads;
  await act(async () => { await seen[0]?.remove('photo'); });
  await waitFor(() => expect(seen.map(now => now?.entries.map(row => row.id))).toEqual([['plain'], ['plain'], ['plain']]));
  await act(async () => {});
  // One read for the pane of two providers, one for the other pane.
  expect(reads).toBe(before + 2);
});

type Seen = { history: ReturnType<typeof useQueryHistory>; screen: ReturnType<typeof useHostPlatform> };
type Side = 'first' | 'second';
const statuses = (seen: Seen) => seen.history.entries.map(row => row.status);

describe('two providers of one pane share the stored rows and nothing else (#5092)', () => {
  /** The body of a board pane and its Context bar: one draft store, two answers about the Scope. `validate` gets the number of the call. */
  async function pane(validate: (call: number) => Promise<string[]>, remove: () => Promise<void> = async () => {}) {
    let calls = 0;
    let reads = 0;
    const seen: Partial<Record<Side, Seen>> = {};
    let show!: (first: boolean) => void;
    let setMode!: (mode: 'visible' | 'hidden') => void;
    const committed: string[][] = [];
    const session = testSession(['platform:view']);
    const store: QueryHistoryStore = { list: async () => { reads++; return [saved('MEM', 'photo', 2, ['PHOTO']), saved('MEM', 'plain')]; }, record: async () => {}, remove, clear: async () => {} };
    const shownScreen = { menuId: 'home', params: {}, query: buildQuery(global('MEM')) };
    function Watch({ side }: { side: Side }) {
      const now = { history: useQueryHistory(), screen: useHostPlatform() };
      seen[side] = now;
      useLayoutEffect(() => { if (side === 'first') committed.push(statuses(now)); });
      return null;
    }
    function Two() {
      const [first, setFirst] = useState(true);
      const [mode, set] = useState<'visible' | 'hidden'>('visible');
      show = setFirst;
      setMode = set;
      const one = (side: Side) => <PaneScreenProvider paneId="p" screen={shownScreen} onChange={() => {}} onLeave={() => {}}><Watch side={side} /></PaneScreenProvider>;
      return <PaneQueryDraftProvider screens={{ p: shownScreen }}>{first && <Activity mode={mode}>{one('first')}</Activity>}{one('second')}</PaneQueryDraftProvider>;
    }
    window.history.replaceState(null, '', '/' + buildQuery(global('MEM')));
    render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: await validate(++calls) }) })} queryHistory={store}><Two /></PlatformProvider></I18nProvider>);
    const of = (side: Side) => { const now = seen[side]; if (!now) throw new Error(`no ${side}`); return now; };
    const scopes = () => [of('first').screen.scope.status, of('second').screen.scope.status];
    await waitFor(() => { expect(scopes()).not.toContain('validating'); expect(of('second').history.status).toBe('ready'); });
    return {
      of, scopes, committed,
      reads: () => reads,
      mode: (mode: 'visible' | 'hidden') => act(async () => { setMode(mode); }),
      open: (side: Side) => act(async () => { of(side).history.open(); }),
      show: (first: boolean) => act(async () => { show(first); }),
    };
  }
  const refuseFirst = async (call: number) => { if (call === 1) throw new Error('network'); return ['PHOTO']; };
  const sides = (page: Awaited<ReturnType<typeof pane>>): { valid: Side; refused: Side } => page.scopes()[0] === 'valid' ? { valid: 'first', refused: 'second' } : { valid: 'second', refused: 'first' };

  it('a provider whose Scope was refused does not decide for the other', async () => {
    const page = await pane(refuseFirst);
    expect(page.scopes().sort()).toEqual(['error', 'valid']);
    const { valid } = sides(page);
    await page.open(valid);
    await waitFor(() => expect(statuses(page.of(valid))).toEqual(['ready', 'ready']));
  });

  it('each keeps what its own answer found when both check', async () => {
    const page = await pane(refuseFirst);
    const { valid, refused } = sides(page);
    await page.open(refused);
    await waitFor(() => expect(statuses(page.of(refused))).toEqual(['unavailable', 'unavailable']));
    await page.open(valid);
    await waitFor(() => expect(statuses(page.of(valid))).toEqual(['ready', 'ready']));
    expect(statuses(page.of(refused))).toEqual(['unavailable', 'unavailable']);
  });

  it('one that leaves during a check that never ends does not stop the other', async () => {
    let hold = false;
    const page = await pane(async () => { if (hold) await new Promise(() => {}); return ['PHOTO']; });
    hold = true;
    await page.open('first');
    hold = false;
    await page.show(false);
    await page.open('second');
    await waitFor(() => expect(statuses(page.of('second'))).toEqual(['ready', 'ready']));
  });

  it('tells a refused removal only where it was sent', async () => {
    const page = await pane(async () => ['PHOTO'], async () => { throw new Error('refused'); });
    await page.open('first');
    await page.open('second');
    await waitFor(() => expect([...statuses(page.of('first')), ...statuses(page.of('second'))]).toEqual(['ready', 'ready', 'ready', 'ready']));
    const [row] = page.of('first').history.entries;
    await act(async () => { await page.of('first').history.remove(row?.id ?? ''); });
    expect([page.of('first').history.status, page.of('second').history.status]).toEqual(['unavailable', 'ready']);
  });

  it('the second one that opens reads the list again and checks its rows', async () => {
    const page = await pane(async () => ['PHOTO']);
    await page.open('first');
    await waitFor(() => expect(statuses(page.of('first'))).toEqual(['ready', 'ready']));
    // Until it opens, a provider checks none of its rows.
    expect(statuses(page.of('second'))).toEqual(['loading', 'loading']);
    const before = page.reads();
    await page.open('second');
    await waitFor(() => expect(statuses(page.of('second'))).toEqual(['ready', 'ready']));
    expect(page.reads()).toBe(before + 1);
    expect(statuses(page.of('first'))).toEqual(['ready', 'ready']);
  });

  it('a provider that opened and left four times leaves nothing that the next opening of the other has to carry', async () => {
    const page = await pane(async () => ['PHOTO']);
    for (let at = 0; at < 4; at++) {
      await page.open('first');
      await waitFor(() => expect(statuses(page.of('first'))).toEqual(['ready', 'ready']));
      await page.show(false);
      await page.show(true);
    }
    await page.open('second');
    await waitFor(() => expect(statuses(page.of('second'))).toEqual(['ready', 'ready']));
    expect(statuses(page.of('first'))).toEqual(['loading', 'loading']);
  });

  it('one that was hidden shows nothing of its ended check, from the first commit on', async () => {
    let rooms = ['PHOTO'];
    let hold: Promise<void> | null = null;
    const page = await pane(async () => { await hold; return rooms; });
    await page.open('first');
    await waitFor(() => expect(statuses(page.of('first'))).toEqual(['ready', 'ready']));
    await page.mode('hidden');
    rooms = [];
    let answer!: () => void;
    hold = new Promise(resolve => { answer = resolve; });
    page.committed.length = 0;
    await page.mode('visible');
    expect(page.committed.length).toBeGreaterThan(0);
    expect(page.committed.flat()).not.toContain('ready');
    await act(async () => { answer(); });
    await waitFor(() => expect(statuses(page.of('first'))).toEqual(['unavailable', 'ready']));
  });

  it('one that comes back after a room was taken away shows no value of that room', async () => {
    let rooms = ['PHOTO'];
    const page = await pane(async () => rooms);
    await page.open('first');
    await waitFor(() => expect(statuses(page.of('first'))).toEqual(['ready', 'ready']));
    await page.show(false);
    rooms = [];
    await page.show(true);
    await waitFor(() => expect(page.of('first').screen.scope).toMatchObject({ status: 'valid', grantedRooms: [] }));
    await page.open('first');
    await waitFor(() => expect(statuses(page.of('first'))).toEqual(['unavailable', 'ready']));
  });
});

it.each(['Strict Mode', 'a hidden screen shown again'] as const)('a menu without a Scope checks and restores its rows under %s (#5092)', async how => {
  const session = testSession(['platform:view']);
  let setMode!: (mode: 'visible' | 'hidden') => void;
  const free = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }], menus: [{ ...menu, requiresScope: false }] });
  const values = { ...global('MEM'), scopeId: null };
  const row = (id: string, lastAppliedAt: number): QueryHistoryEntry => ({ id, query: buildQuery(values, [['filter', id]]), schemaVersion: 1, count: 1, lastAppliedAt });
  const store: QueryHistoryStore = { list: async () => [row('a', 2), row('b', 1)], record: async () => {}, remove: async () => {}, clear: async () => {} };
  const shownScreen = { menuId: 'home', params: {}, query: buildQuery(values) };
  function One() {
    const [mode, set] = useState<'visible' | 'hidden'>('visible');
    setMode = set;
    return <Activity mode={mode}><PaneQueryDraftProvider screens={{ p: shownScreen }}><PaneScreenProvider paneId="p" screen={shownScreen} onChange={() => {}} onLeave={() => {}}><Probe /></PaneScreenProvider></PaneQueryDraftProvider></Activity>;
  }
  window.history.replaceState(null, '', '/' + buildQuery(values));
  const tree = <I18nProvider><PlatformProvider registry={free} adapter={testAdapter({ session: () => session })} queryHistory={store}><One /></PlatformProvider></I18nProvider>;
  render(how === 'Strict Mode' ? <StrictMode>{tree}</StrictMode> : tree);
  const openRows = async () => { await act(async () => { history.open(); }); await waitFor(() => expect(shown()).toEqual({ status: 'ready', rows: ['a', 'b'] })); };
  await act(async () => {});
  await openRows();
  if (how !== 'Strict Mode') {
    await act(async () => { setMode('hidden'); });
    await act(async () => { setMode('visible'); });
    await openRows();
  }
  const [first] = history.entries;
  if (!first) throw new Error('no row');
  await act(async () => { expect(await history.restore(first)).toBe(true); });
});
