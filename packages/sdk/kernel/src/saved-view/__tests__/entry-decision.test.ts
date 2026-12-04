import { expect, it } from 'vitest';
import { classifyArrival, decideEntry, emptyEntryDecision, entryKeyForStage, type ArrivalInput, type ArrivalState, type EntryStage, type EntryDecision, type EntryEvent, type EntryKey } from '../entry-decision';
import { testSession } from '../../testing';

const session = testSession([]);
const key: EntryKey = {
  path: '/home', route: {}, pane: null, address: '/home', session, revision: 1,
  scope: { scopeId: null, status: 'none', validatedFor: session, grantedRooms: [] }, store: undefined,
};
const generation = {};
const read = {};
const replacement = { ...key, revision: 2 };
function send(state: EntryDecision, ...events: EntryEvent[]) {
  return events.reduce((last, event) => decideEntry(last.state, event), { state, commands: [] } as ReturnType<typeof decideEntry>);
}
const arm = (target = key) => send(emptyEntryDecision, { type: 'activate', key: target, generation }, { type: 'prepare', key: target, generation, support: 'read', read }).state;

it('drops a late default-id answer from a replaced decision', () => {
  const current = send(arm(), { type: 'activate', key: replacement, generation }, { type: 'prepare', key: replacement, generation, support: 'read', read }).state;
  expect(decideEntry(current, { type: 'default-id', key, read, id: 'old' })).toEqual({ state: current, commands: [] });
});

it('starts one deadline even when support is reconciled again', () => {
  const activated = send(emptyEntryDecision, { type: 'activate', key, generation }).state;
  const first = decideEntry(activated, { type: 'prepare', key, generation, support: 'read', read });
  expect(first.commands.map(command => command.type)).toEqual(['start-deadline', 'read-default']);
  expect(decideEntry(first.state, { type: 'prepare', key, generation, support: 'read', read }).commands).toEqual([]);
});

it('clears the deadline on no default and ignores expiry after settlement', () => {
  const settled = decideEntry(arm(), { type: 'default-id', key, read, id: null });
  expect(settled.state.phase).toMatchObject({ kind: 'done', outcome: 'none' });
  expect(settled.commands.map(command => command.type)).toContain('clear-deadline');
  expect(decideEntry(settled.state, { type: 'deadline', key }).commands).toEqual([]);
});

it('expires pending work once and ignores the late view', () => {
  const reading = decideEntry(arm(), { type: 'default-id', key, read, id: 'view' });
  expect(reading.commands).toEqual([{ type: 'read-view', key, id: 'view' }]);
  const expired = decideEntry(reading.state, { type: 'deadline', key });
  expect(expired.state.phase).toMatchObject({ kind: 'done', outcome: 'expired' });
  expect(expired.commands.map(command => command.type)).toContain('toast');
  expect(decideEntry(expired.state, { type: 'deadline', key }).commands).toEqual([]);
  expect(decideEntry(expired.state, { type: 'view-ready', key, intent: 1, href: '/home?filter=old' }).commands).toEqual([]);
});

it('replaces a restored view before delivering slots and retires the deadline', () => {
  const state = send(arm(),
    { type: 'default-id', key, read, id: 'view' },
    { type: 'restore-started', key, intent: 1 },
  ).state;
  expect(decideEntry(state, { type: 'view-ready', key, intent: 1, href: '/home?filter=restored' }).commands).toEqual([
    { type: 'replace-address', key, intent: 1, href: '/home?filter=restored' },
  ]);
  const written = decideEntry(state, { type: 'write', key, intent: 1, outcome: 'view', delivery: 'slots' });
  expect(written.state.phase).toEqual({ kind: 'done', outcome: 'view' });
  expect(written.commands.map(command => command.type)).toEqual(['clear-deadline', 'deliver-slots']);
});

const route = {};
const arrival: ArrivalInput = {
  route, pane: null, arrival: {}, candidate: 'bare', mode: 'main', admission: 'allowed',
  scope: 'ready', savedViews: 'requested', pathStatus: 'canonical', traversal: 0, settled: false,
};
const previous: ArrivalState = { route, pane: null, kind: 'bare', waited: true, traversal: 0, failed: null };
const legacy: ArrivalInput = { ...arrival, candidate: 'legacy', arrival: {} };

it('classifies each arrival candidate and stage to a fixpoint', () => {
  const cases: [Partial<ArrivalInput>, EntryStage][] = [
    [{ candidate: 'explicit' }, 'closed'],
    [{ mode: 'pane' }, 'pane'],
    [{ pathStatus: 'alias' }, 'held'],
    [{}, 'deciding'],
    [{ settled: true }, 'settled'],
    [{ candidate: 'legacy', scope: 'checking' }, 'checking'],
    [{ candidate: 'legacy' }, 'period'],
  ];
  for (const [overrides, stage] of cases) {
    const input = { ...arrival, ...overrides };
    const result = classifyArrival(previous, input);
    expect(result.stage).toBe(stage);
    expect(classifyArrival(result.state, input)).toEqual(result);
  }
});

it('uses the previous render to allow a legacy edit while waiting or settling, except on traversal', () => {
  expect(classifyArrival(previous, legacy).stage).toBe('period');
  expect(classifyArrival(previous, { ...legacy, settled: true }).stage).toBe('period');
  expect(classifyArrival(previous, { ...legacy, traversal: 1 }).stage).toBe('closed');
});

it('closes a same-route legacy edit after a render that was not waiting', () => {
  expect(classifyArrival({ ...previous, waited: false }, legacy).stage).toBe('closed');
});

it('latches a Scope failure through recovery for the same arrival identity', () => {
  const failed = classifyArrival(previous, { ...arrival, scope: 'failed' });
  const checking = classifyArrival(failed.state, { ...arrival, scope: 'checking' });
  const ready = classifyArrival(checking.state, arrival);
  expect([failed.stage, checking.stage, ready.stage]).toEqual(['closed', 'closed', 'closed']);
  expect(classifyArrival(ready.state, { ...arrival, arrival: {} }).stage).toBe('deciding');
});

it('keeps a settled bare keyed arrival settled across renders', () => {
  const input = { ...arrival, settled: true };
  const settled = classifyArrival(previous, input);
  expect(settled.stage).toBe('settled');
  expect(entryKeyForStage(settled.stage, key)).toBe(key);
  expect(classifyArrival(settled.state, input).stage).toBe('settled');
});

it('holds the decision during Scope validation and on an alias', () => {
  expect(classifyArrival(previous, { ...arrival, scope: 'checking' }).stage).toBe('held');
  expect(classifyArrival(previous, { ...arrival, pathStatus: 'alias' }).stage).toBe('held');
});

it('restarts work under a new declaration without restarting the budget', () => {
  const working = send(arm(), { type: 'restore-started', key, intent: 1 }).state;
  const nextGeneration = {};
  const activated = decideEntry(working, { type: 'activate', key, generation: nextGeneration });
  expect(activated.commands).toEqual([]);
  expect(activated.state.phase).toEqual({ kind: 'waiting', budget: 'running', generation: nextGeneration, work: { kind: 'idle' } });
  expect(decideEntry(activated.state, { type: 'view-ready', key, intent: 1, href: '/home?filter=old' }).commands).toEqual([]);
  expect(decideEntry(activated.state, { type: 'write', key, intent: 1, outcome: 'view' }).commands).toEqual([]);
  expect(decideEntry(activated.state, { type: 'prepare', key, generation: nextGeneration, support: 'read', read }).commands)
    .toEqual([{ type: 'read-default', key, read, source: 'standalone' }]);
});

it('clears the old deadline and starts an unstarted budget for another key', () => {
  const activated = decideEntry(arm(), { type: 'activate', key: replacement, generation });
  expect(activated.commands).toEqual([{ type: 'clear-deadline', key }]);
  expect(activated.state.key).toBe(replacement);
  expect(activated.state.phase).toEqual({ kind: 'waiting', budget: 'unstarted', generation, work: { kind: 'idle' } });
});

it('suspends pending work and keeps a finished decision across layout replay', () => {
  const working = send(arm(), { type: 'restore-started', key, intent: 1 }).state;
  const suspended = decideEntry(working, { type: 'suspend' });
  expect(suspended.commands).toEqual([{ type: 'clear-deadline', key }]);
  expect(suspended.state.phase).toEqual({ kind: 'waiting', budget: 'unstarted', generation, work: { kind: 'idle' } });
  const done = decideEntry(working, { type: 'deadline', key }).state;
  expect(decideEntry(done, { type: 'suspend' })).toEqual({ state: done, commands: [] });
  expect(decideEntry(done, { type: 'activate', key, generation })).toEqual({ state: done, commands: [] });
});

it('ignores preparation from an old declaration', () => {
  const state = send(emptyEntryDecision, { type: 'activate', key, generation }).state;
  expect(decideEntry(state, { type: 'prepare', key, generation: {}, read, support: 'read' })).toEqual({ state, commands: [] });
});

it('refuses new restore work after the decision is done', () => {
  const done = decideEntry(arm(), { type: 'deadline', key }).state;
  expect(decideEntry(done, { type: 'restore-started', key, intent: 1 })).toEqual({ state: done, commands: [] });
});
