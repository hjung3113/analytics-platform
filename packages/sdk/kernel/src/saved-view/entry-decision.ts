import type { SavedViewStore, Session } from '@ap/contracts';
import type { ScopeState } from '../platform/platform';
import type { LeaveRequest } from '../platform/navigationGuard';

const AUTO_APPLY_DEFAULT_WAIT_MS = 3000;
const LEGACY_DEFAULT_RETRIES = 3;

export type EntryPolicy =
  | { defaultSource: 'screen'; deadlineMs: number; retries: 0 }
  | { defaultSource: 'picker'; deadlineMs: null; retries: number };

export const OWNER_ENTRY_POLICY: EntryPolicy = { defaultSource: 'screen', deadlineMs: AUTO_APPLY_DEFAULT_WAIT_MS, retries: 0 };
export const LEGACY_ENTRY_POLICY: EntryPolicy = { defaultSource: 'picker', deadlineMs: null, retries: LEGACY_DEFAULT_RETRIES };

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
export type EntryCandidate = 'bare' | 'legacy' | 'explicit';
export type ArrivalInput = {
  route: object | null;
  pane: string | null;
  arrival: object;
  candidate: EntryCandidate;
  mode: 'main' | 'pane';
  admission: 'allowed' | 'denied';
  scope: 'ready' | 'checking' | 'failed';
  savedViews: 'requested' | 'bypassed';
  pathStatus: 'canonical' | 'alias';
  traversal: number;
  settled: boolean;
};
export type ArrivalState = {
  route: object | null;
  pane: string | null;
  kind: EntryCandidate;
  waited: boolean;
  traversal: number;
  failed: object | null;
};

export function sameArrivalState(a: ArrivalState, b: ArrivalState): boolean {
  return a.route === b.route && a.pane === b.pane && a.kind === b.kind
    && a.waited === b.waited && a.traversal === b.traversal && a.failed === b.failed;
}

export type EntryStage = 'closed' | 'pane' | 'held' | 'deciding' | 'settled' | 'checking' | 'period';

export function entryKeyForStage(stage: EntryStage, key: EntryKey): EntryKey | null {
  return stage === 'deciding' || stage === 'settled' ? key : null;
}

export function classifyArrival(previous: ArrivalState, input: ArrivalInput): { state: ArrivalState; stage: EntryStage } {
  const newEntry = previous.route !== input.route || previous.pane !== input.pane;
  // Only an edit seen while the previous render waited can turn a bare arrival into a legacy one.
  const switching = !newEntry && previous.kind === 'bare' && input.candidate === 'legacy'
    && previous.waited && previous.traversal === input.traversal;
  const kind = newEntry || previous.kind === input.candidate || switching ? input.candidate : 'explicit';
  const allowed = input.route !== null && kind !== 'explicit' && input.admission === 'allowed';
  const failed = input.mode === 'main' && allowed && input.scope === 'failed' ? input.arrival : previous.failed;
  const eligible = input.mode === 'main' && allowed && input.scope !== 'failed' && failed !== input.arrival;
  const wants = eligible && kind === 'bare' && input.savedViews === 'requested';
  const waiting = wants && !input.settled;
  const keyed = wants && input.scope === 'ready' && input.pathStatus === 'canonical';
  const state: ArrivalState = { route: input.route, pane: input.pane, kind, waited: waiting, traversal: input.traversal, failed };

  if (input.mode === 'pane' && allowed) return { state, stage: 'pane' };
  if (!eligible) return { state, stage: 'closed' };
  if (waiting) return { state, stage: keyed ? 'deciding' : 'held' };
  if (wants) return { state, stage: 'settled' };
  return { state, stage: input.scope === 'ready' ? 'period' : 'checking' };
}

type Work =
  | { kind: 'idle' }
  | { kind: 'default-id'; read: object }
  | { kind: 'view'; intent: number };
type Outcome = 'view' | 'none' | 'expired';
type Phase =
  | { kind: 'none' }
  | { kind: 'waiting'; budget: 'unstarted' | 'running'; generation: object | null; work: Work }
  | { kind: 'done'; outcome: Outcome };
export type SelectionKey = {
  generation: object;
  intent: number;
  address: string | null;
  revision: number | null;
};
export function sameSelectionKey(a: SelectionKey, b: SelectionKey | null): boolean {
  return b !== null && a.generation === b.generation && a.intent === b.intent
    && a.address === b.address && a.revision === b.revision;
}
export type SelectionWrite = {
  arrival: SelectionKey;
  entry: { key: EntryKey; intent: number } | null;
  fromPick?: boolean;
  write: () => void;
  select: () => void;
};
type SelectionPhase =
  | { kind: 'idle' }
  | { kind: 'held'; stage: 'confirmation'; request: LeaveRequest; owned: boolean; work: SelectionWrite }
  | { kind: 'held'; stage: 'arrival'; work: SelectionWrite };
const idleSelection: SelectionPhase = { kind: 'idle' };

export type EntryDecision = {
  key: EntryKey | null;
  phase: Phase;
  content: 'loading' | 'ready';
  selection: SelectionPhase;
  retry: { entry: object; count: number } | null;
};
export const emptyEntryDecision: EntryDecision = { key: null, phase: { kind: 'none' }, content: 'ready', selection: idleSelection, retry: null };

type KeyedEvent =
  | { type: 'prepare'; generation: object; support: 'waiting' | 'unavailable' | 'shared' | 'read'; read: object }
  | { type: 'default-id'; id: string | null; read: object }
  | { type: 'restore-started'; intent: number }
  | { type: 'restore-released'; intent: number }
  | { type: 'view-ready'; intent: number; href: string }
  | { type: 'write'; intent: number; outcome: 'view' | 'none'; delivery?: 'slots' }
  | { type: 'deadline' };
type SelectionEvent =
  | { type: 'selection-started' }
  | { type: 'guard-held'; request: LeaveRequest; owned: boolean; work: SelectionWrite }
  | { type: 'guard-confirmed'; work: SelectionWrite }
  | { type: 'selection-observed'; releasedRequest: LeaveRequest | null; arrival: SelectionKey };

export type EntryEvent =
  | { type: 'activate'; key: EntryKey | null; generation: object | null }
  | { type: 'suspend' }
  | { type: 'content'; content: EntryDecision['content'] }
  | SelectionEvent
  | { type: 'listed-default'; id: string }
  | { type: 'default-overtaken'; entry: object; rearm: () => void }
  | (KeyedEvent & { key: EntryKey });

export type EntryCommand =
  | { type: 'clear-deadline' | 'toast'; key: EntryKey }
  | { type: 'start-deadline'; key: EntryKey; afterMs: number }
  | { type: 'read-default'; key: EntryKey; read: object; source: 'shared' | 'standalone' }
  | { type: 'read-view'; key: EntryKey | null; id: string }
  | { type: 'replace-address'; key: EntryKey; intent: number; href: string }
  | { type: 'deliver-slots'; key: EntryKey }
  | { type: 'rearm-default'; rearm: () => void }
  | { type: 'drop-guard'; request: LeaveRequest }
  | { type: 'write-held' | 'select-held'; work: SelectionWrite };

type Transition = { state: EntryDecision; commands: readonly EntryCommand[] };
const idle: Work = { kind: 'idle' };

function activate(state: EntryDecision, key: EntryKey | null, generation: object | null): Transition {
  if (key === state.key) {
    const { phase } = state;
    if (phase.kind === 'waiting' && phase.generation !== generation) {
      return { state: { ...state, phase: { ...phase, generation, work: idle } }, commands: [] };
    }
    return { state, commands: [] };
  }
  const phase: Phase = key === null ? { kind: 'none' } : { kind: 'waiting', budget: 'unstarted', generation, work: idle };
  const commands: EntryCommand[] = state.key === null ? [] : [{ type: 'clear-deadline', key: state.key }];
  return { state: { ...state, key, phase }, commands };
}

export function entrySettled({ phase, key }: EntryDecision): EntryKey | null {
  return phase.kind === 'done' && phase.outcome !== 'view' ? key : null;
}

export function decideEntry(state: EntryDecision, event: EntryEvent, policy: EntryPolicy = OWNER_ENTRY_POLICY): Transition {
  const unchanged = { state, commands: [] };
  if (event.type === 'content') {
    if (event.content === state.content) return unchanged;
    return { state: { ...state, content: event.content }, commands: [] };
  }
  if (event.type === 'activate') return activate(state, event.key, event.generation);
  const { selection } = state;
  switch (event.type) {
    case 'listed-default':
      return policy.defaultSource === 'picker' ? { state, commands: [{ type: 'read-view', key: null, id: event.id }] } : unchanged;
    case 'default-overtaken': {
      const count = state.retry?.entry === event.entry ? state.retry.count : 0;
      if (count >= policy.retries) return unchanged;
      return {
        state: { ...state, retry: { entry: event.entry, count: count + 1 } },
        commands: [{ type: 'rearm-default', rearm: event.rearm }],
      };
    }
    case 'selection-started': {
      if (selection.kind === 'idle') return unchanged;
      const commands: EntryCommand[] = [];
      if (selection.stage === 'confirmation' && selection.owned) commands.push({ type: 'drop-guard', request: selection.request });
      return { state: { ...state, selection: idleSelection }, commands };
    }
    case 'guard-held':
      return { state: { ...state, selection: { kind: 'held', stage: 'confirmation', request: event.request, owned: event.owned, work: event.work } }, commands: [] };
    case 'guard-confirmed':
      if (selection.kind !== 'held' || selection.stage !== 'confirmation' || selection.work !== event.work) return unchanged;
      return {
        state: { ...state, selection: { kind: 'held', stage: 'arrival', work: selection.work } },
        commands: [{ type: 'write-held', work: selection.work }],
      };
    case 'selection-observed': {
      if (selection.kind === 'idle') return unchanged;
      const next = { ...state, selection: idleSelection };
      const { work } = selection;
      if (selection.stage === 'arrival') {
        return { state: next, commands: sameSelectionKey(work.arrival, event.arrival) ? [{ type: 'select-held', work }] : [] };
      }
      if (selection.request !== event.releasedRequest) return unchanged;
      return work.entry ? decideEntry(next, { type: 'restore-released', ...work.entry }, policy) : { state: next, commands: [] };
    }
    case 'suspend': {
      const next = selection.kind === 'idle' ? state : { ...state, selection: idleSelection };
      const { key, phase } = state;
      if (key === null || phase.kind !== 'waiting') return { state: next, commands: [] };
      return {
        state: { ...next, phase: { ...phase, budget: 'unstarted', work: idle } },
        commands: [{ type: 'clear-deadline', key }],
      };
    }
    case 'deadline':
    case 'default-id':
    case 'prepare':
    case 'restore-released':
    case 'restore-started':
    case 'view-ready':
    case 'write': break;
  }
  const { key } = event;
  if (key !== state.key) return unchanged;
  if (state.phase.kind !== 'waiting') return unchanged;
  const phase = state.phase;
  const wait = (work: Work): Transition => ({ state: { ...state, phase: { ...phase, work } }, commands: [] });
  const finish = (outcome: Outcome): Transition => {
    const commands: EntryCommand[] = [{ type: 'clear-deadline', key }];
    if (outcome === 'expired') commands.push({ type: 'toast', key });
    return { state: { ...state, phase: { kind: 'done', outcome } }, commands };
  };
  const ownsRestore = (intent: number) => phase.work.kind === 'view' && phase.work.intent === intent;
  switch (event.type) {
    case 'prepare': {
      if (phase.generation !== event.generation) return unchanged;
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
      if (phase.budget === 'unstarted' && policy.deadlineMs !== null) commands.push({ type: 'start-deadline', key, afterMs: policy.deadlineMs });
      const source = event.support === 'shared' ? 'shared' : 'standalone';
      if (work.kind === 'idle' || (work.kind === 'default-id' && work.read !== event.read)) {
        work = { kind: 'default-id', read: event.read };
        commands.push({ type: 'read-default', key, source, read: event.read });
      }
      if (phase.budget === 'running' && work === phase.work) return unchanged;
      return { state: { ...state, phase: { ...phase, budget: 'running', work } }, commands };
    }
    case 'default-id':
      if (phase.work.kind !== 'default-id' || event.read !== phase.work.read) return unchanged;
      if (event.id === null) return finish('none');
      return { state, commands: [{ type: 'read-view', key, id: event.id }] };
    case 'restore-started':
      return wait({ kind: 'view', intent: event.intent });
    case 'restore-released':
      return ownsRestore(event.intent) ? wait(idle) : unchanged;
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
