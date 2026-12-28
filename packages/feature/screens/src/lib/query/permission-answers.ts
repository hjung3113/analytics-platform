import { notifyManager, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query';

import type { CapabilityScope, PermissionCheckResponse } from '../api/permission-reads';
import { ApiError } from '../api/types';
import { notifyVocListChange } from '../../features/voc/hooks/withdrawVocLists';
import { permissionAnswerTable, systemId, taskDependentKeys, vocListAuthorities } from './permission-answer-table';
import { clearAnswer, dropAnswer, withdrawsRecord } from './refused-read';

type Change = 'lost' | 'gained' | 'verify';
interface Changes {
  at: (system: string | undefined) => Change | undefined;
  systems: ReadonlySet<string>;
  otherwise: Change | undefined;
}

type SystemMatches = (system: string) => boolean;
type LossListener = (capability: string, matches: SystemMatches) => void;
const lossListeners = new WeakMap<QueryClient, Set<LossListener>>();

export function subscribePermissionLoss(client: QueryClient, listener: LossListener): () => void {
  const listeners = lossListeners.get(client) ?? new Set<LossListener>();
  lossListeners.set(client, listeners);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

interface Issue {
  order: number;
  pass: number;
}

interface Point {
  allowed: boolean;
  order: number;
}

interface Scope {
  all: boolean;
  systems: ReadonlySet<string>;
  order: number;
}

interface Decisions {
  workspace?: Point;
  scope?: Scope;
  points: Map<string, Point>;
}

function current(scope: Scope | undefined, point: Point | undefined, system: string): Point | undefined {
  if (!scope || (point && point.order > scope.order)) return point;
  return { order: scope.order, allowed: scope.all || scope.systems.has(system) };
}

function difference(previous: boolean | undefined, next: boolean): Change | undefined {
  if (previous === next || (previous === undefined && next)) return undefined;
  return next ? 'gained' : previous === undefined ? 'verify' : 'lost';
}

function acceptScope(decisions: Decisions, answer: CapabilityScope, order: number): Changes | undefined {
  const previous = decisions.scope;
  if (previous && previous.order >= order) return undefined;
  const next = {
    order,
    all: answer.kind === 'all',
    systems: new Set(answer.kind === 'scoped' ? answer.managed_system_ids.map((id) => id.toLowerCase()) : []),
  };
  decisions.scope = next;
  const systems = new Set([...(previous?.systems ?? []), ...next.systems, ...decisions.points.keys()]);
  const otherwise = previous ? difference(previous.all, next.all) : undefined;
  const changes = new Map<string, Change | undefined>();
  let mixed = otherwise;
  for (const system of systems) {
    const point = decisions.points.get(system);
    const before = current(previous, point, system);
    const after = current(next, point, system);
    const change = before && after ? difference(before.allowed, after.allowed) : undefined;
    changes.set(system, change);
    if (change === 'lost' || mixed === undefined) mixed = change;
  }
  return {
    at: (system) => system === undefined ? mixed : changes.has(system) ? changes.get(system) : otherwise,
    systems,
    otherwise,
  };
}

function acceptPoint(decisions: Decisions, system: string | undefined, allowed: boolean, order: number): Changes | undefined {
  const previous = system === undefined
    ? decisions.workspace
    : current(decisions.scope, decisions.points.get(system), system);
  if (previous && previous.order >= order) return undefined;
  const point = { allowed, order };
  if (system === undefined) {
    decisions.workspace = point;
    const change = previous && difference(previous.allowed, allowed);
    const workspaceChange = change === 'lost' ? 'verify' : change;
    return { at: () => workspaceChange, systems: new Set(), otherwise: workspaceChange };
  }
  decisions.points.set(system, point);
  const change = difference(previous?.allowed, allowed);
  return {
    at: (candidate) => candidate === undefined || candidate === system ? change : undefined,
    systems: new Set([system]),
    otherwise: undefined,
  };
}

function ask(query: Query): void {
  if (query.isActive()) void query.fetch().catch(() => undefined);
}

function reconcile(
  client: QueryClient,
  capability: string,
  { at, systems, otherwise }: Changes,
  keepRead: (query: Query) => boolean,
): void {
  const mixedChange = at(undefined);
  if (mixedChange === undefined) return;
  const cache = client.getQueryCache();
  const read = client.getQueryData.bind(client);
  const affected = cache.getAll().flatMap((query) => {
    const owner = permissionAnswerTable.find((row) => row.capabilities.includes(capability) && row.matches(query.queryKey));
    if (!owner) return [];
    const change = at(systemId(owner.system(query, read)));
    return change ? [{ query, owner, change }] : [];
  });
  const projected = new Map(affected.map(({ query }) => [query.queryHash, query.state.data]));
  const previousRead = (key: readonly unknown[]) => {
    const query = cache.find({ queryKey: key, exact: true });
    return query ? projected.get(query.queryHash) ?? query.state.data : undefined;
  };
  const restart = new Set<Query>();
  notifyManager.batch(() => {
    if (mixedChange === 'lost') {
      const matches = (system: string) => at(systemId(system)) === 'lost';
      for (const listener of lossListeners.get(client) ?? []) listener(capability, matches);
    }
    for (const { query, owner, change } of affected) {
      const [family, view, part] = query.queryKey;
      const laterPage = family === 'vocs' && view === 'triage' && part === 'more';
      const stillObserved = query.getObserversCount() > 0;
      if (change === 'verify' && stillObserved && query.state.data === undefined &&
          query.state.fetchStatus === 'idle' && withdrawsRecord(query.state.error)) continue;
      if (change === 'gained' && keepRead(query)) {
        query.invalidate();
        continue;
      }
      const withdraw = change === 'lost' || (change === 'verify' && !stillObserved);
      if (laterPage || (withdraw && !owner.verifyOnLoss)) {
        if (change === 'lost' && owner.withdraw) owner.withdraw(client, query, previousRead, capability);
        else clearAnswer(client, query);
      } else {
        void query.cancel({ silent: true });
        query.setState({ fetchStatus: 'idle' });
        query.invalidate();
      }
      if (stillObserved && !laterPage) restart.add(query);
    }
    for (const [family, authorities] of vocListAuthorities) {
      if (authorities.includes(capability)) {
        notifyVocListChange(client, family, systems, (system) => system === undefined
          ? otherwise !== undefined : at(system) !== undefined);
      }
    }
    for (const query of restart) ask(query);
  });
}

export function watchPermissionAnswers(client: QueryClient): () => void {
  const decisionsByCapability = new Map<string, Decisions>();
  const taskDependencies = new WeakMap<Query, QueryKey[]>();
  const cache = client.getQueryCache();
  const issues = new WeakMap<Query, Issue>();
  let order = 0;
  let pass = 0;
  let advanceScheduled = false;
  const issue = (): Issue => {
    if (!advanceScheduled) {
      advanceScheduled = true;
      queueMicrotask(() => {
        pass += 1;
        advanceScheduled = false;
      });
    }
    return { order: ++order, pass };
  };
  cache.subscribe((event) => {
    if (event.type !== 'updated') return;
    const { query, action } = event;
    if (action.type === 'fetch') {
      issues.set(query, issue());
      return;
    }
    if (action.type !== 'success' && action.type !== 'error') return;
    const [family, target, system] = query.queryKey;
    const isScope = family === 'permission-scope' || family === 'managed-system-scope';
    const capability = family === 'managed-system-scope' ? system : target;
    if (isScope || family === 'permission-check') {
      if (typeof capability !== 'string' || !permissionAnswerTable.some((row) => row.capabilities.includes(capability))) return;
      const request = action.type === 'success' && action.manual ? issue() : issues.get(query);
      if (!request) return;
      const decisions = decisionsByCapability.get(capability) ?? { points: new Map<string, Point>() };
      decisionsByCapability.set(capability, decisions);
      let changes: Changes | undefined;
      if (isScope) {
        const answer = action.type === 'success'
          ? (query.state.data as { scope?: CapabilityScope } | undefined)?.scope
          : withdrawsRecord(action.error) ? { kind: 'scoped' as const, managed_system_ids: [] } : undefined;
        if (answer) changes = acceptScope(decisions, answer, request.order);
      } else {
        const answer = query.state.data as PermissionCheckResponse | undefined;
        if (action.type === 'success' && answer) {
          changes = acceptPoint(decisions, systemId(system), answer.state === 'approved', request.order);
        } else if (action.type === 'error' && withdrawsRecord(action.error)) {
          changes = acceptPoint(decisions, systemId(system), false, request.order);
        }
      }
      if (changes) {
        reconcile(client, capability, changes, (candidate) =>
          candidate.state.fetchStatus !== 'idle' && (issues.get(candidate)?.pass ?? -1) >= request.pass);
      }
      return;
    }

    if (family === 'task' && action.type === 'success' && query.state.data !== undefined) {
      taskDependencies.set(query, taskDependentKeys(query.queryKey, query.state.data));
    }
    if (action.type !== 'error' || !(action.error instanceof ApiError) ||
        (action.error.status !== 403 && action.error.status !== 404)) return;
    const owner = permissionAnswerTable.find((row) => row.matches(query.queryKey));
    if (!owner) return;
    const handled = owner.withdraw !== undefined || owner.refusal === 'own' ||
      (owner.refusal === 'forbidden' && action.error.status === 403);
    notifyManager.batch(() => {
      if (query.state.data !== undefined && !handled) dropAnswer(query);
      if (family !== 'task') return;
      for (const key of taskDependencies.get(query) ?? taskDependentKeys(query.queryKey, undefined)) {
        const dependent = cache.find({ queryKey: key, exact: true });
        if (dependent) clearAnswer(client, dependent);
      }
    });
  });
  return () => decisionsByCapability.clear();
}
