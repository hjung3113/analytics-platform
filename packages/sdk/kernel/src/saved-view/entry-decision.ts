import type { SavedViewStore, Session } from '@ap/contracts';
import type { ScopeState } from '../platform/platform';
import type { LeaveRequest } from '../platform/navigationGuard';

export type EntryKey = {
  path: string;
  route: object | null;
  pane: string | null;
  address: string;
  session: Session;
  revision: number;
  scope: ScopeState;
  store: SavedViewStore | undefined;
};
type Candidate = 'bare' | 'legacy' | 'explicit';
export type EntryArrival = {
  key: EntryKey;
  candidate: Candidate;
  mode: 'main' | 'pane';
  admission: 'allowed' | 'denied';
  scope: 'ready' | 'checking' | 'failed';
  savedViews: 'requested' | 'bypassed';
  pathStatus: 'canonical' | 'alias';
};
type ArrivalState = {
  input: EntryArrival;
  kind: Candidate;
  scope: 'open' | 'failed';
  eligibility: 'closed' | 'pane' | 'main-checking' | 'main-ready';
  traversal: number;
};
type Work =
  | { kind: 'idle' }
  | { kind: 'default-id'; generation: object; source: 'shared' | 'standalone' }
  | { kind: 'view'; intent: number }
  | { kind: 'guard'; intent: number; request: LeaveRequest };
type Outcome = 'view' | 'period' | 'none' | 'expired';
type Phase =
  | { kind: 'none' }
  | { kind: 'waiting'; budget: 'unstarted' | 'running'; work: Work }
  | { kind: 'done'; outcome: Outcome };
export type EntryDecision = {
  key: EntryKey | null;
  phase: Phase;
  content: 'loading' | 'ready';
  arrival: ArrivalState | null;
  traversal: number;
};
export const emptyEntryDecision: EntryDecision = { key: null, phase: { kind: 'none' }, content: 'ready', arrival: null, traversal: 0 };

type KeyedEvent =
  | { type: 'prepare'; generation: object; support: 'waiting' | 'unavailable' | 'shared' | 'read' }
  | { type: 'default-id'; id: string | null; generation: object; source: 'shared' | 'standalone' }
  | { type: 'restore-started'; intent: number }
  | { type: 'restore-released'; intent: number }
  | { type: 'view-ready'; intent: number; href: string }
  | { type: 'write'; intent: number; outcome: 'view' | 'none'; delivery?: 'slots' }
  | { type: 'guard-held'; intent: number; request: LeaveRequest }
  | { type: 'guard-changed'; request: LeaveRequest | null }
  | { type: 'period-ready'; href: string }
  | { type: 'period-written' }
  | { type: 'deadline' };
export type EntryEvent =
  | { type: 'activate'; key: EntryKey | null }
  | { type: 'arrival'; arrival: EntryArrival }
  | { type: 'traversal' }
  | { type: 'content'; content: EntryDecision['content'] }
  | (KeyedEvent & { key: EntryKey });

export type EntryCommand =
  | { type: 'clear-deadline' | 'start-deadline' | 'toast'; key: EntryKey }
  | { type: 'read-default'; key: EntryKey; generation: object; source: 'shared' | 'standalone' }
  | { type: 'read-view'; key: EntryKey; id: string }
  | { type: 'replace-period'; key: EntryKey; href: string }
  | { type: 'replace-address'; key: EntryKey; intent: number; href: string }
  | { type: 'deliver-slots'; key: EntryKey };

type Transition = { state: EntryDecision; commands: readonly EntryCommand[] };
const idle: Work = { kind: 'idle' };

function activate(state: EntryDecision, key: EntryKey | null): Transition {
  if (key === state.key) return { state, commands: [] };
  const phase: Phase = key === null ? { kind: 'none' } : { kind: 'waiting', budget: 'unstarted', work: idle };
  const commands: EntryCommand[] = state.key === null ? [] : [{ type: 'clear-deadline', key: state.key }];
  return { state: { ...state, key, phase }, commands };
}

export function waitsForSavedView(state: EntryDecision): boolean {
  const { arrival, key, phase } = state;
  if (!arrival || arrival.kind !== 'bare' || arrival.input.savedViews !== 'requested') return false;
  if (arrival.eligibility === 'main-checking' || (arrival.eligibility === 'main-ready' && arrival.input.pathStatus === 'alias')) return true;
  return key === arrival.input.key && (phase.kind === 'waiting' || (phase.kind === 'done' && phase.outcome === 'view'));
}

export function canMaterializeEntryPeriod(state: EntryDecision): boolean {
  return state.arrival?.eligibility === 'main-ready' && !waitsForSavedView(state)
    && !(state.phase.kind === 'done' && state.phase.outcome === 'period');
}

export function ownsEntryRestore(state: EntryDecision, key: EntryKey, intent: number): boolean {
  if (state.key !== key || state.phase.kind !== 'waiting') return false;
  const { work } = state.phase;
  return (work.kind === 'view' || work.kind === 'guard') && work.intent === intent;
}

function arrive(state: EntryDecision, input: EntryArrival): Transition {
  const previous = state.arrival;
  if (input.key.route === null) {
    const next = activate(state, null);
    if (previous === null) return next;
    return { ...next, state: { ...next.state, phase: { kind: 'none' }, arrival: null } };
  }
  const sameRoute = previous !== null && previous.input.key.route === input.key.route && previous.input.key.pane === input.key.pane;
  const sameAddress = sameRoute && previous.input.key.address === input.key.address && previous.input.key.session === input.key.session;
  // A live edit can turn a pending bare arrival into a legacy one. An accepted traversal keeps the history address exact.
  const becomingLegacy = sameRoute && previous.kind === 'bare' && input.candidate === 'legacy'
    && waitsForSavedView(state) && previous.traversal === state.traversal;
  const kind = !sameRoute || previous.kind === input.candidate || becomingLegacy ? input.candidate : 'explicit';
  const allowed = kind !== 'explicit' && input.admission === 'allowed';
  const failed = (sameAddress && previous.scope === 'failed') || (input.mode === 'main' && allowed && input.scope === 'failed');
  let eligibility: ArrivalState['eligibility'] = 'closed';
  if (allowed && input.mode === 'pane') eligibility = 'pane';
  else if (allowed && !failed) eligibility = input.scope === 'ready' ? 'main-ready' : 'main-checking';
  const wantsView = (eligibility === 'main-ready' || eligibility === 'main-checking') && kind === 'bare' && input.savedViews === 'requested';
  const next = activate(state, wantsView && eligibility === 'main-ready' && input.pathStatus === 'canonical' ? input.key : null);
  let phase = next.state.phase;
  if (previous?.input.key !== input.key && next.state.key === null && phase.kind === 'done') phase = { kind: 'none' };
  const scope = failed ? 'failed' : 'open';
  if (previous?.input === input && previous.kind === kind && previous.scope === scope && previous.eligibility === eligibility
    && previous.traversal === state.traversal) return next;
  return { ...next, state: { ...next.state, phase, arrival: { input, kind, scope, eligibility, traversal: state.traversal } } };
}

export function decideEntry(state: EntryDecision, event: EntryEvent): Transition {
  const unchanged = { state, commands: [] };
  if (event.type === 'content') {
    if (event.content === state.content) return unchanged;
    return { state: { ...state, content: event.content }, commands: [] };
  }
  if (event.type === 'activate') return activate(state, event.key);
  if (event.type === 'arrival') return arrive(state, event.arrival);
  if (event.type === 'traversal') return { state: { ...state, traversal: state.traversal + 1 }, commands: [] };
  const { key } = event;
  if (event.type === 'period-ready' || event.type === 'period-written') {
    if (state.arrival?.input.key !== key || !canMaterializeEntryPeriod(state)) return unchanged;
    if (event.type === 'period-ready') return { state, commands: [{ type: 'replace-period', key, href: event.href }] };
    return { state: { ...state, phase: { kind: 'done', outcome: 'period' } }, commands: [] };
  }
  if (key !== state.key) return unchanged;
  if (state.phase.kind !== 'waiting') return unchanged;
  const phase = state.phase;
  const wait = (work: Work): Transition => ({ state: { ...state, phase: { ...phase, work } }, commands: [] });
  const finish = (outcome: Outcome): Transition => {
    const commands: EntryCommand[] = [{ type: 'clear-deadline', key }];
    if (outcome === 'expired') commands.push({ type: 'toast', key });
    return { state: { ...state, phase: { kind: 'done', outcome } }, commands };
  };
  const ownsRestore = (intent: number) => ownsEntryRestore(state, key, intent);
  switch (event.type) {
    case 'prepare': {
      if (event.support === 'waiting') {
        if (phase.budget === 'unstarted') return unchanged;
        return {
          state: { ...state, phase: { ...phase, budget: 'unstarted', work: idle } },
          commands: [{ type: 'clear-deadline', key }],
        };
      }
      if (event.support === 'unavailable') return finish('none');
      let work = phase.work;
      const commands: EntryCommand[] = [];
      if (phase.budget === 'unstarted') commands.push({ type: 'start-deadline', key });
      const source = event.support === 'shared' ? 'shared' : 'standalone';
      if (work.kind === 'idle' || (work.kind === 'default-id' && (work.source !== source || work.generation !== event.generation))) {
        work = { kind: 'default-id', source, generation: event.generation };
        commands.push({ type: 'read-default', key, source, generation: event.generation });
      }
      if (phase.budget === 'running' && work === phase.work) return unchanged;
      return { state: { ...state, phase: { kind: 'waiting', budget: 'running', work } }, commands };
    }
    case 'default-id':
      if (phase.work.kind !== 'default-id' || event.generation !== phase.work.generation || event.source !== phase.work.source) return unchanged;
      if (event.id === null) return finish('none');
      return { state, commands: [{ type: 'read-view', key, id: event.id }] };
    case 'restore-started':
      return wait({ kind: 'view', intent: event.intent });
    case 'restore-released':
      return ownsRestore(event.intent) ? wait(idle) : unchanged;
    case 'guard-held':
      return ownsRestore(event.intent) ? wait({ kind: 'guard', intent: event.intent, request: event.request }) : unchanged;
    case 'guard-changed':
      return phase.work.kind === 'guard' && phase.work.request !== event.request ? wait(idle) : unchanged;
    case 'view-ready':
      if (!ownsRestore(event.intent)) return unchanged;
      return { state, commands: [{ type: 'replace-address', key, intent: event.intent, href: event.href }] };
    case 'write': {
      if (!ownsRestore(event.intent)) return unchanged;
      const result = finish(event.outcome);
      if (event.delivery === 'slots') return { ...result, commands: [...result.commands, { type: 'deliver-slots', key }] };
      return result;
    }
    case 'deadline':
      return finish('expired');
  }
}
