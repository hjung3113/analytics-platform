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
  known: boolean;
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
  listed: Set<string>;
  points: Map<string, Point>;
}

function scopeOmitsArchived(capability: string): boolean {
  return capability.startsWith('finding.') || capability.startsWith('survey.');
}

function isPermissionQuery([family]: QueryKey): boolean {
  return family === 'permission-check' || family === 'permission-scope' || family === 'managed-system-scope';
}

function current(
  scope: Scope | undefined,
  point: Point | undefined,
  system: string,
  listed: ReadonlySet<string>,
  omitsArchived: boolean,
): Point | undefined {
  if (!scope || (point && point.order > scope.order)) return point;
  if (scope.all || scope.systems.has(system)) return { order: scope.order, allowed: true };
  if (omitsArchived && !listed.has(system)) return point;
  return { order: scope.order, allowed: false };
}

function difference(previous: boolean | undefined, next: boolean): Change | undefined {
  if (previous === next || (previous === undefined && next)) return undefined;
  return next ? 'gained' : previous === undefined ? 'verify' : 'lost';
}

function acceptScope(
  decisions: Decisions,
  answer: CapabilityScope,
  order: number,
  omitsArchived: boolean,
): Changes | undefined {
  const previous = decisions.scope;
  if (previous && previous.order >= order) return undefined;
  const next: Scope = {
    order,
    all: answer.kind === 'all',
    systems: new Set(answer.kind === 'scoped' ? answer.managed_system_ids.map((id) => id.toLowerCase()) : []),
  };
  decisions.scope = next;
  for (const id of next.systems) decisions.listed.add(id);
  const systems = new Set([...(previous?.systems ?? []), ...next.systems, ...decisions.points.keys()]);
  const rawOtherwise = previous ? difference(previous.all, next.all) : undefined;
  const otherwise = omitsArchived && rawOtherwise === 'lost' ? 'verify' : rawOtherwise;
  const changes = new Map<string, Change | undefined>();
  let mixed = rawOtherwise;
  for (const system of systems) {
    const point = decisions.points.get(system);
    const before = current(previous, point, system, decisions.listed, omitsArchived);
    const after = current(next, point, system, decisions.listed, omitsArchived);
    let change = before && after ? difference(before.allowed, after.allowed) : undefined;
    if (change === undefined && otherwise === 'verify' && omitsArchived && !decisions.listed.has(system) && before?.allowed !== false) {
      change = 'verify';
    }
    changes.set(system, change);
    if (change === 'lost' || mixed === undefined) mixed = change;
  }
  return {
    at: (system) => system === undefined ? mixed : changes.has(system) ? changes.get(system) : otherwise,
    systems,
    otherwise,
    known: mixed !== undefined,
  };
}

function acceptPoint(
  decisions: Decisions,
  system: string | undefined,
  allowed: boolean,
  order: number,
  omitsArchived: boolean,
): Changes | undefined {
  const previous = system === undefined
    ? decisions.workspace
    : current(decisions.scope, decisions.points.get(system), system, decisions.listed, omitsArchived);
  if (previous && previous.order >= order) return undefined;
  const point = { allowed, order };
  if (system === undefined) {
    decisions.workspace = point;
    const change = previous && difference(previous.allowed, allowed);
    const workspaceChange = change === 'lost' ? 'verify' : change;
    return {
      at: () => workspaceChange,
      systems: new Set(),
      otherwise: workspaceChange,
      known: previous !== undefined,
    };
  }
  decisions.points.set(system, point);
  const change = difference(previous?.allowed, allowed);
  return {
    at: (candidate) => candidate === undefined || candidate === system ? change : undefined,
    systems: new Set([system]),
    otherwise: undefined,
    known: previous !== undefined,
  };
}

function ask(query: Query): void {
  if (query.isActive()) void query.fetch().catch(() => undefined);
}

function reconcile(
  client: QueryClient,
  capability: string,
  { at, systems, otherwise, known }: Changes,
): void {
  const mixedChange = at(undefined);
  if (mixedChange === undefined) return;
  const cache = client.getQueryCache();
  const read = client.getQueryData.bind(client);
  const unclaimed = new Set<Query>();
  const affected = cache.getAll().flatMap((query) => {
    const owner = permissionAnswerTable.find((row) => row.capabilities.includes(capability) && row.matches(query.queryKey));
    if (!owner) {
      if (known && !isPermissionQuery(query.queryKey)) unclaimed.add(query);
      return [];
    }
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
      const withdraw = change === 'lost' || (change === 'verify' && !stillObserved);
      if (laterPage || withdraw) {
        if (change === 'lost' && owner.withdraw) owner.withdraw(client, query, previousRead, capability);
        else clearAnswer(client, query);
      } else {
        void query.cancel({ silent: true });
        query.setState({ fetchStatus: 'idle' });
        query.invalidate();
      }
      if (stillObserved && !laterPage) restart.add(query);
    }
    if (unclaimed.size > 0) {
      void client.invalidateQueries({ predicate: (query) => unclaimed.has(query) });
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
  const issues = new WeakMap<Query, number>();
  let order = 0;
  const issue = (): number => ++order;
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
      const requestOrder = action.type === 'success' && action.manual ? issue() : issues.get(query);
      if (requestOrder === undefined) return;
      const decisions = decisionsByCapability.get(capability) ?? { listed: new Set<string>(), points: new Map<string, Point>() };
      decisionsByCapability.set(capability, decisions);
      const omitsArchived = scopeOmitsArchived(capability);
      let changes: Changes | undefined;
      if (isScope) {
        const answer = action.type === 'success'
          ? (query.state.data as { scope?: CapabilityScope } | undefined)?.scope
          : withdrawsRecord(action.error) ? { kind: 'scoped' as const, managed_system_ids: [] } : undefined;
        if (answer) changes = acceptScope(decisions, answer, requestOrder, omitsArchived);
      } else {
        const answer = query.state.data as PermissionCheckResponse | undefined;
        if (action.type === 'success' && answer) {
          changes = acceptPoint(decisions, systemId(system), answer.state === 'approved', requestOrder, omitsArchived);
        } else if (action.type === 'error' && withdrawsRecord(action.error)) {
          changes = acceptPoint(decisions, systemId(system), false, requestOrder, omitsArchived);
        }
      }
      if (changes) reconcile(client, capability, changes);
      return;
    }

    if (family === 'task' && action.type === 'success' && query.state.data !== undefined) {
      taskDependencies.set(query, taskDependentKeys(query.queryKey, query.state.data));
    }
    if (action.type !== 'error' || !(action.error instanceof ApiError) ||
        (action.error.status !== 403 && action.error.status !== 404)) return;
    const owner = permissionAnswerTable.find((row) => row.matches(query.queryKey));
    if (!owner) return;
    const handled = owner.refusal === 'own' ||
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
