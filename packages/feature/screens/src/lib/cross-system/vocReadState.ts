import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { type Query, type QueryClient, type QueryKey, hashKey, skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/types';
import { dropAnswer } from '../query/refused-read';
import { isListForbidden } from './useListDenial';

export interface VocConversationRefusal {
  error: unknown;
}

export type VocConversationKind = 'public_update' | 'reporter_reply' | 'internal_comment' | undefined;

export type VocListFamily = 'triage' | 'inbox' | 'my';

export interface VocListRefusal {
  error: unknown;
}

interface VocReadStateEntry {
  generation: number;
  refusal?: VocConversationRefusal | undefined;
  /** Sequence floor bumped on every refusal within this generation; detail reads and conversation reads started before it are superseded. */
  inlineBlockedBeforeSeq: number;
  /** Sequence number of the latest detail read committed in this generation. */
  lastDetailSeq: number;
}

interface VocListReadStateEntry {
  generation: number;
  refusal?: VocListRefusal | undefined;
  /** Sequence floor bumped on every refusal within this generation; list reads started before it are superseded. */
  refusedAtSeq: number;
}

type VocReadStates = Record<string, VocReadStateEntry | undefined>;
type VocListReadStates = Partial<Record<VocListFamily, VocListReadStateEntry>>;

// Own top-level keys so no prefix removal (`vocQueryPrefix()`, `vocConversationPrefix()`, `['vocs']`) matches them.
const readStateKey = ['voc-read-state'] as const;
const listReadStateKey = ['voc-list-read-state'] as const;

let nextGeneration = 1;
let nextReadSeq = 1;

const persistedGenerations = new WeakMap<QueryClient, Map<string, number>>();
const persistedListGenerations = new WeakMap<QueryClient, Map<VocListFamily, number>>();
const seededListRefusals = new WeakMap<QueryClient, Map<string, { family: VocListFamily; error: unknown }>>();
const trackedClients = new WeakSet<QueryClient>();

function normalizeVocId(vocId: string): string {
  return vocId.toLowerCase();
}

function ensureClientCacheSubscription(client: QueryClient): void {
  if (trackedClients.has(client)) return;
  trackedClients.add(client);
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'removed') return;
    const head = event.query.queryKey[0];
    if (head === readStateKey[0]) {
      const clientMap = persistedGenerations.get(client);
      if (clientMap) {
        for (const id of clientMap.keys()) clientMap.set(id, nextGeneration++);
      }
    } else if (head === listReadStateKey[0]) {
      const listMap = persistedListGenerations.get(client);
      if (listMap) {
        for (const family of listMap.keys()) listMap.set(family, nextGeneration++);
      }
      seededListRefusals.get(client)?.clear();
    }
  });
}

function ensureClientTracking(client: QueryClient): Map<string, number> {
  let map = persistedGenerations.get(client);
  if (!map) {
    map = new Map();
    persistedGenerations.set(client, map);
  }
  ensureClientCacheSubscription(client);
  return map;
}

function ensureListClientTracking(client: QueryClient): Map<VocListFamily, number> {
  let map = persistedListGenerations.get(client);
  if (!map) {
    map = new Map();
    persistedListGenerations.set(client, map);
  }
  ensureClientCacheSubscription(client);
  return map;
}

function clearSeededRefusalsForFamily(client: QueryClient, family: VocListFamily): void {
  const map = seededListRefusals.get(client);
  if (!map) return;
  for (const [key, entry] of map.entries()) {
    if (entry.family === family) map.delete(key);
  }
}

/**
 * Drops answers of observed queries and removes unobserved queries from the cache so late responses
 * to unobserved queries land on detached query objects and reach no screen.
 */
function dropOrRemoveQueries(client: QueryClient, queries: readonly Query[]): Query[] {
  const cache = client.getQueryCache();
  const observed: Query[] = [];
  for (const query of queries) {
    if (query.getObserversCount() === 0) {
      dropAnswer(query);
      cache.remove(query);
    } else {
      observed.push(query);
    }
  }
  return observed;
}

/** A 403 or 404 refuses this VOC's conversation; other 4xx statuses (such as 400) and transient failures do not. */
function isConversationRefused(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

function getReadStateEntry(client: QueryClient, id: string): VocReadStateEntry | undefined {
  return client.getQueryData<VocReadStates>(readStateKey)?.[id];
}

export function getVocReadGeneration(client: QueryClient, vocId: string): number {
  const id = normalizeVocId(vocId);
  const entryGen = getReadStateEntry(client, id)?.generation ?? 0;
  const floorGen = persistedGenerations.get(client)?.get(id) ?? 0;
  return Math.max(entryGen, floorGen);
}

export function vocQueryPrefix(): readonly ['voc'] {
  return ['voc'] as const;
}

export function vocPrefix(vocId: string): readonly ['voc', string] {
  return ['voc', normalizeVocId(vocId)] as const;
}

export function vocDetailKeyForGeneration(vocId: string, generation: number): readonly ['voc', string, number] {
  return ['voc', normalizeVocId(vocId), generation] as const;
}

export function vocDetailKey(client: QueryClient, vocId: string): readonly ['voc', string, number] {
  return vocDetailKeyForGeneration(vocId, getVocReadGeneration(client, vocId));
}

export function vocOwnerCandidatesKey(vocId: string): readonly ['voc', string, 'owner-candidates'] {
  return ['voc', normalizeVocId(vocId), 'owner-candidates'] as const;
}

export function vocEvidenceRefKey(vocId: string): readonly ['voc', string, 'evidence-ref'] {
  return ['voc', normalizeVocId(vocId), 'evidence-ref'] as const;
}

export function vocConversationPrefix(): readonly ['voc-conversation'];
export function vocConversationPrefix(vocId: string): readonly ['voc-conversation', string];
export function vocConversationPrefix(vocId?: string): readonly ['voc-conversation'] | readonly ['voc-conversation', string] {
  return vocId === undefined ? (['voc-conversation'] as const) : (['voc-conversation', normalizeVocId(vocId)] as const);
}

export function vocConversationGenerationPrefix(
  vocId: string,
  generation: number,
): readonly ['voc-conversation', string, number] {
  return ['voc-conversation', normalizeVocId(vocId), generation] as const;
}

export function vocConversationKeyForGeneration(
  vocId: string,
  generation: number,
  kind?: VocConversationKind,
): readonly ['voc-conversation', string, number, VocConversationKind] {
  return ['voc-conversation', normalizeVocId(vocId), generation, kind] as const;
}

export function vocConversationKey(
  client: QueryClient,
  vocId: string,
  kind?: VocConversationKind,
): readonly ['voc-conversation', string, number, VocConversationKind] {
  return vocConversationKeyForGeneration(vocId, getVocReadGeneration(client, vocId), kind);
}

export function nextVocReadSeq(): number {
  return nextReadSeq++;
}

export function nextVocDetailReadSeq(): number {
  return nextVocReadSeq();
}

export interface VocReadView {
  generation: number;
  refusal: VocConversationRefusal | undefined;
  inlineSuppressed: boolean;
}

export function useVocReadState(vocId: string): VocReadView {
  const client = useQueryClient();
  const id = normalizeVocId(vocId);
  const states = useQuery<VocReadStates>({ queryKey: readStateKey, queryFn: skipToken, gcTime: Infinity }).data;
  const entry = states?.[id];
  const floorGen = persistedGenerations.get(client)?.get(id) ?? 0;
  const generation = Math.max(entry?.generation ?? 0, floorGen);
  return {
    generation,
    refusal: entry?.refusal,
    inlineSuppressed: entry !== undefined && entry.lastDetailSeq < entry.inlineBlockedBeforeSeq,
  };
}

export function useVocConversationRefusal(vocId: string): VocConversationRefusal | undefined {
  return useVocReadState(vocId).refusal;
}

/**
 * Settles a successful conversation read for `generation`. Only a read started at or after the latest
 * refusal clears it; a read started before the latest refusal returns the standing refusal so the caller
 * rejects without storing its page.
 */
export function clearVocConversationRefusal(
  client: QueryClient,
  vocId: string,
  generation: number,
  readSeq?: number,
): VocConversationRefusal | undefined {
  const id = normalizeVocId(vocId);
  if (generation !== getVocReadGeneration(client, id)) return undefined;
  const existing = getReadStateEntry(client, id);
  if (!existing?.refusal) return undefined;
  if (readSeq !== undefined && readSeq < existing.inlineBlockedBeforeSeq) {
    return existing.refusal;
  }
  client.setQueryData<VocReadStates>(readStateKey, (states) => {
    const current = states?.[id];
    if (!current?.refusal || current.generation !== generation) return states;
    if (readSeq !== undefined && readSeq < current.inlineBlockedBeforeSeq) return states;
    return { ...states, [id]: { ...current, refusal: undefined } };
  });
  return undefined;
}

/**
 * Handles a conversation 403/404 for one VOC at `generation`.
 * - Older generation: ignored.
 * - No refusal stands: raises the generation (the one place it rises), records the refusal, and removes
 *   the old generation's cached detail and conversation queries so screens move to fresh keys.
 * - Refusal already stands: keeps the generation and detail untouched, blocks inline entries and earlier
 *   conversation reads of this generation, removes unobserved conversation queries, and returns observed ones
 *   so their answers are dropped.
 */
export function recordVocConversationRefusal(
  client: QueryClient,
  vocId: string,
  generation: number,
  error: unknown,
): Query[] {
  if (!isConversationRefused(error)) return [];
  const id = normalizeVocId(vocId);
  const currentGen = getVocReadGeneration(client, id);
  if (generation !== currentGen) return [];

  const existing = getReadStateEntry(client, id);
  if (existing?.refusal === undefined) {
    const nextGen = nextGeneration++;
    ensureClientTracking(client).set(id, nextGen);
    client.setQueryData<VocReadStates>(readStateKey, (states) => ({
      ...states,
      [id]: {
        generation: nextGen,
        refusal: { error },
        inlineBlockedBeforeSeq: 0,
        lastDetailSeq: 0,
      },
    }));
    client.removeQueries({ queryKey: vocDetailKeyForGeneration(id, generation), exact: true });
    client.removeQueries({ queryKey: vocConversationGenerationPrefix(id, generation) });
    return [];
  }

  const inlineBlockedBeforeSeq = nextReadSeq++;
  client.setQueryData<VocReadStates>(readStateKey, (states) => {
    const current = states?.[id];
    if (!current || current.generation !== currentGen) return states;
    return {
      ...states,
      [id]: {
        ...current,
        refusal: { error },
        inlineBlockedBeforeSeq,
      },
    };
  });
  return dropOrRemoveQueries(
    client,
    client.getQueryCache().findAll({ queryKey: vocConversationGenerationPrefix(id, currentGen) }),
  );
}

/**
 * Records a successful detail read for `generation`. When a refusal still stands, the read started after
 * the latest refusal, and the response carries `conversation_timeline`, revalidates this generation's
 * conversation queries so recovery can clear the refusal.
 */
export function onVocDetailRead(
  client: QueryClient,
  vocId: string,
  generation: number,
  readSeq: number,
  data: VocDetailEnvelope | VocSummaryEnvelope,
): void {
  const id = normalizeVocId(vocId);
  if (generation !== getVocReadGeneration(client, id)) return;
  const existing = getReadStateEntry(client, id);
  if (!existing) return;

  if (readSeq > existing.lastDetailSeq) {
    client.setQueryData<VocReadStates>(readStateKey, (states) => {
      const current = states?.[id];
      if (!current || current.generation !== generation || readSeq <= current.lastDetailSeq) return states;
      return { ...states, [id]: { ...current, lastDetailSeq: readSeq } };
    });
  }

  if (existing.refusal !== undefined && readSeq >= existing.inlineBlockedBeforeSeq && 'conversation_timeline' in data) {
    void client.invalidateQueries({ queryKey: vocConversationGenerationPrefix(id, generation) });
  }
}

// ── Operator VOC list read state ──────────────────────────────────────────────

export interface VocListKeyParams {
  view: VocListFamily;
  managedSystemId?: string | undefined;
  tab?: string | undefined;
  q?: string | undefined;
  filters?: Record<string, string[]> | undefined;
  sort?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
  pinVocId?: string | undefined;
}

export interface VocListPagesKeyParams {
  managedSystemId?: string | undefined;
  tab?: string | undefined;
  q?: string | undefined;
  filters?: Record<string, string[]> | undefined;
  sort?: string | undefined;
}

function getListReadStateEntry(client: QueryClient, family: VocListFamily): VocListReadStateEntry | undefined {
  return client.getQueryData<VocListReadStates>(listReadStateKey)?.[family];
}

export function getVocListReadGeneration(client: QueryClient, family: VocListFamily): number {
  const entryGen = getListReadStateEntry(client, family)?.generation ?? 0;
  const floorGen = persistedListGenerations.get(client)?.get(family) ?? 0;
  return Math.max(entryGen, floorGen);
}

export function vocListKeyForGeneration(params: VocListKeyParams, generation: number) {
  return [
    'vocs',
    params.view,
    generation,
    params.managedSystemId,
    params.tab,
    params.q,
    params.filters,
    params.sort,
    params.cursor,
    ...(params.limit === undefined ? [] : [params.limit]),
    params.pinVocId,
  ] as const;
}

export function vocListKey(client: QueryClient, params: VocListKeyParams) {
  return vocListKeyForGeneration(params, getVocListReadGeneration(client, params.view));
}

export function vocTriageMoreKeyForGeneration(
  generation: number,
  scope: {
    managedSystemId?: string | undefined;
    tab?: string | undefined;
    filters?: Record<string, string[]> | undefined;
    cursor?: string | undefined;
  },
  instance: string,
  chain: number,
) {
  return ['vocs', 'triage', generation, 'more', scope, instance, chain] as const;
}

export function vocListPagesKeyForGeneration(
  view: 'inbox' | 'my',
  params: VocListPagesKeyParams,
  generation: number,
) {
  return ['vocs', view, 'pages', params, generation] as const;
}

export function useVocListReadState(family: VocListFamily): {
  generation: number;
  refusal: VocListRefusal | undefined;
} {
  const client = useQueryClient();
  const states = useQuery<VocListReadStates>({ queryKey: listReadStateKey, queryFn: skipToken, gcTime: Infinity }).data;
  const entry = states?.[family];
  const floorGen = persistedListGenerations.get(client)?.get(family) ?? 0;
  return {
    generation: Math.max(entry?.generation ?? 0, floorGen),
    refusal: entry?.refusal,
  };
}

function findListQueriesForGeneration(client: QueryClient, family: VocListFamily, generation: number): Query[] {
  return client.getQueryCache().findAll({ queryKey: ['vocs', family] }).filter((query) => {
    const key = query.queryKey;
    return key[2] === 'pages' ? key[4] === generation : key[2] === generation;
  });
}

function replaceListQueryGeneration(queryKey: QueryKey, nextGen: number): QueryKey | null {
  if (queryKey[2] === 'pages') {
    return [queryKey[0], queryKey[1], queryKey[2], queryKey[3], nextGen];
  }
  if (queryKey[3] === 'more') return null;
  return [queryKey[0], queryKey[1], nextGen, ...queryKey.slice(3)];
}

/** Consumes a one-shot refusal carried onto the new generation's key for a query that was observed at the first refusal. */
export function consumeSeededListRefusal(client: QueryClient, queryKey: QueryKey): unknown {
  const map = seededListRefusals.get(client);
  if (!map) return undefined;
  const key = hashKey(queryKey);
  const entry = map.get(key);
  if (!entry) return undefined;
  map.delete(key);
  return entry.error;
}

/**
 * Settles a successful list read for `family` at `generation`. Only a read started at or after the latest
 * refusal clears it; a read started before the latest refusal returns the standing refusal so the caller
 * rejects without storing its page.
 */
export function clearVocListRefusal(
  client: QueryClient,
  family: VocListFamily,
  generation: number,
  readSeq: number,
): VocListRefusal | undefined {
  if (generation !== getVocListReadGeneration(client, family)) return undefined;
  const existing = getListReadStateEntry(client, family);
  if (!existing?.refusal) return undefined;
  if (readSeq < existing.refusedAtSeq) return existing.refusal;
  clearSeededRefusalsForFamily(client, family);
  client.setQueryData<VocListReadStates>(listReadStateKey, (states) => {
    const current = states?.[family];
    if (!current?.refusal || current.generation !== generation) return states;
    if (readSeq < current.refusedAtSeq) return states;
    return { ...states, [family]: { ...current, refusal: undefined } };
  });
  return undefined;
}

/**
 * Handles a 403 refusal for an operator VOC list family at `generation`.
 * - Non-403 or older generation: ignored (returns `[]`).
 * - First refusal (none standing): raises the family's generation, records the refusal, carries the refusal
 *   once to any currently observed list key on the new generation (so the visible list settles in error state
 *   without issuing an extra request), and drops + removes all queries of the old generation.
 * - Repeated refusal (refusal already stands): keeps the generation untouched, bumps the refusal sequence floor,
 *   removes unobserved queries of this generation, and returns observed queries so their answers are dropped.
 */
export function recordVocListRefusal(
  client: QueryClient,
  family: VocListFamily,
  generation: number,
  error: unknown,
): Query[] {
  if (!isListForbidden(error)) return [];
  const currentGen = getVocListReadGeneration(client, family);
  if (generation !== currentGen) return [];

  const existing = getListReadStateEntry(client, family);
  if (existing?.refusal === undefined) {
    const nextGen = nextGeneration++;
    const refusedAtSeq = nextReadSeq++;
    ensureListClientTracking(client).set(family, nextGen);
    clearSeededRefusalsForFamily(client, family);
    let seeded = seededListRefusals.get(client);
    if (!seeded) {
      seeded = new Map();
      seededListRefusals.set(client, seeded);
    }

    const cache = client.getQueryCache();
    const errorUpdatedAt = Date.now();
    const oldQueries = findListQueriesForGeneration(client, family, generation);
    for (const oldQuery of oldQueries) {
      if (oldQuery.getObserversCount() > 0) {
        const nextKey = replaceListQueryGeneration(oldQuery.queryKey, nextGen);
        if (nextKey !== null) {
          seeded.set(hashKey(nextKey), { family, error });
          const nextQuery = cache.build(client, { queryKey: nextKey });
          nextQuery.setState({
            data: undefined,
            status: 'error',
            error,
            errorUpdatedAt,
            errorUpdateCount: 1,
            fetchStatus: 'idle',
            fetchFailureCount: 0,
            fetchFailureReason: null,
          });
        }
      }
      dropAnswer(oldQuery);
      cache.remove(oldQuery);
    }

    client.setQueryData<VocListReadStates>(listReadStateKey, (states) => ({
      ...states,
      [family]: {
        generation: nextGen,
        refusal: { error },
        refusedAtSeq,
      },
    }));
    return [];
  }

  const refusedAtSeq = nextReadSeq++;
  clearSeededRefusalsForFamily(client, family);
  client.setQueryData<VocListReadStates>(listReadStateKey, (states) => {
    const current = states?.[family];
    if (!current || current.generation !== currentGen) return states;
    return {
      ...states,
      [family]: {
        ...current,
        refusal: { error },
        refusedAtSeq,
      },
    };
  });
  return dropOrRemoveQueries(client, findListQueriesForGeneration(client, family, currentGen));
}
