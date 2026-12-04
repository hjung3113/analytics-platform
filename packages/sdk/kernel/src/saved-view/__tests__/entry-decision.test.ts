import { expect, it } from 'vitest';
import { decideEntry, emptyEntryDecision, type EntryArrival, type EntryDecision, type EntryEvent, type EntryKey } from '../entry-decision';
import { testSession } from '../../testing';

const session = testSession([]);
const key: EntryKey = {
  path: '/home', route: {}, pane: null, address: '/home', session, revision: 1,
  scope: { scopeId: null, status: 'none', validatedFor: session, grantedRooms: [] }, store: undefined,
};
const generation = {};
const replacement = { ...key, revision: 2 };
function send(state: EntryDecision, ...events: EntryEvent[]) {
  return events.reduce((last, event) => decideEntry(last.state, event), { state, commands: [] } as ReturnType<typeof decideEntry>);
}
const arm = (target = key) => send(emptyEntryDecision, { type: 'activate', key: target }, { type: 'prepare', key: target, generation, support: 'read' }).state;

it('drops a late default-id answer from a replaced decision', () => {
  const current = send(arm(), { type: 'activate', key: replacement }, { type: 'prepare', key: replacement, generation, support: 'read' }).state;
  expect(decideEntry(current, { type: 'default-id', key, generation, source: 'standalone', id: 'old' })).toEqual({ state: current, commands: [] });
});

it('starts one deadline even when support is reconciled again', () => {
  const activated = send(emptyEntryDecision, { type: 'activate', key }).state;
  const first = decideEntry(activated, { type: 'prepare', key, generation, support: 'read' });
  expect(first.commands.map(command => command.type)).toEqual(['start-deadline', 'read-default']);
  expect(decideEntry(first.state, { type: 'prepare', key, generation, support: 'read' }).commands).toEqual([]);
});

it('clears the deadline on no default and ignores expiry after settlement', () => {
  const settled = decideEntry(arm(), { type: 'default-id', key, generation, source: 'standalone', id: null });
  expect(settled.state.phase).toMatchObject({ kind: 'done', outcome: 'none' });
  expect(settled.commands.map(command => command.type)).toContain('clear-deadline');
  expect(decideEntry(settled.state, { type: 'deadline', key }).commands).toEqual([]);
});

it('expires pending work once and ignores the late view', () => {
  const reading = decideEntry(arm(), { type: 'default-id', key, generation, source: 'standalone', id: 'view' });
  expect(reading.commands).toEqual([{ type: 'read-view', key, id: 'view' }]);
  const expired = decideEntry(reading.state, { type: 'deadline', key });
  expect(expired.state.phase).toMatchObject({ kind: 'done', outcome: 'expired' });
  expect(expired.commands.map(command => command.type)).toContain('toast');
  expect(decideEntry(expired.state, { type: 'deadline', key }).commands).toEqual([]);
  expect(decideEntry(expired.state, { type: 'view-ready', key, intent: 1, href: '/home?filter=old' }).commands).toEqual([]);
});

const arrival: EntryArrival = {
  key, candidate: 'bare', mode: 'main', admission: 'allowed',
  scope: 'ready', savedViews: 'requested', pathStatus: 'canonical',
};

it('keeps a failed Scope closed when the same arrival is validated again', () => {
  const result = send(emptyEntryDecision,
    { type: 'arrival', arrival: { ...arrival, scope: 'failed' } },
    { type: 'arrival', arrival: { ...arrival, scope: 'checking' } },
    { type: 'arrival', arrival: { ...arrival, key: replacement } },
  );
  expect(result.state.key).toBeNull();
  expect(result.state.arrival?.eligibility).toBe('closed');
});

it.each([
  { source: 'edit', events: [] as EntryEvent[], eligibility: 'main-ready' },
  { source: 'traversal', events: [{ type: 'traversal' }] satisfies EntryEvent[], eligibility: 'closed' },
])('handles a legacy candidate that overtakes a bare entry by $source', ({ events, eligibility }) => {
  const legacy = { ...arrival, key: { ...key, address: '/home?filter=old' }, candidate: 'legacy' } satisfies EntryArrival;
  const result = send(emptyEntryDecision, { type: 'arrival', arrival }, ...events, { type: 'arrival', arrival: legacy });
  expect(result.state.arrival?.eligibility).toBe(eligibility);
  expect(result.state.key).toBeNull();
});

it('replaces a restored view before delivering slots and retires the deadline', () => {
  const state = send(arm(),
    { type: 'default-id', key, generation, source: 'standalone', id: 'view' },
    { type: 'restore-started', key, intent: 1 },
  ).state;
  expect(decideEntry(state, { type: 'view-ready', key, intent: 1, href: '/home?filter=restored' }).commands).toEqual([
    { type: 'replace-address', key, intent: 1, href: '/home?filter=restored' },
  ]);
  const written = decideEntry(state, { type: 'write', key, intent: 1, outcome: 'view', delivery: 'slots' });
  expect(written.state.phase).toEqual({ kind: 'done', outcome: 'view' });
  expect(written.commands.map(command => command.type)).toEqual(['clear-deadline', 'deliver-slots']);
});

it('emits the combined period proposal only after the entry settles', () => {
  const waiting = send(emptyEntryDecision,
    { type: 'arrival', arrival },
    { type: 'prepare', key, generation, support: 'read' },
  ).state;
  const proposal = { type: 'period-ready', key, href: '/home?v=1&from=start&to=end&metricVersion=2' } as const;
  expect(decideEntry(waiting, proposal).commands).toEqual([]);
  const settled = decideEntry(waiting, { type: 'default-id', key, generation, source: 'standalone', id: null }).state;
  expect(decideEntry(settled, proposal).commands).toEqual([{ type: 'replace-period', key, href: proposal.href }]);
  const written = decideEntry(settled, { type: 'period-written', key }).state;
  expect(decideEntry(written, proposal).commands).toEqual([]);
});
