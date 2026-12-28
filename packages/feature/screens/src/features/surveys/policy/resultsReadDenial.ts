import { ApiError, isPermissionDenied } from '../../../lib/api/types';
import {
  matchQuery,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type QueryFunctionContext,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query';
import { clearAnswer } from '../../../lib/query/refused-read';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

// Order starts and denials even when TanStack records them in the same millisecond.
let readOrder = 0;
const denialOrder = new WeakMap<ApiError, number>();

export interface SurveyRead<T> {
  data: T;
  readStartedAt: number;
}

export function nextSurveyReadOrder(): number {
  return ++readOrder;
}

function recordDenialOrder(error: unknown): number | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const existing = denialOrder.get(error);
  if (existing !== undefined) return existing;
  const next = ++readOrder;
  denialOrder.set(error, next);
  return next;
}

async function trackSurveyRead<T>(read: () => Promise<T>): Promise<SurveyRead<T>> {
  const readStartedAt = ++readOrder;
  try {
    return { data: await read(), readStartedAt };
  } catch (error) {
    recordDenialOrder(error);
    throw error;
  }
}

export function quarantinedSurveyStaleTime<T>(
  queryClient: QueryClient,
  surveyId: string,
  baseStaleTime: UseQueryOptions<SurveyRead<T>, Error, unknown>['staleTime'],
  options?: { includePersonalLoss: boolean },
) {
  return (query: Parameters<Extract<typeof baseStaleTime, (...args: never[]) => unknown>>[0]) => {
    const denial = queryClient.getQueryData<SurveyReadDenial>(
      surveyResultsReadDenialKeys.bySurvey(surveyId),
    );
    const readStartedAt = query.state.data?.readStartedAt;
    if (
      hasCurrentSurveyReadDenial(denial, readStartedAt) ||
      hasCurrentSurveyReadDisagreement(denial, readStartedAt) ||
      (options?.includePersonalLoss && hasNewerSurveyPersonalLoss(denial, readStartedAt))
    ) {
      return 0;
    }
    return typeof baseStaleTime === 'function' ? baseStaleTime(query) : (baseStaleTime ?? 0);
  };
}

export function useTrackedSurveyRead<T, TSelected = SurveyRead<T>>(surveyId: string, {
  queryFn,
  ...options
}: Omit<UseQueryOptions<SurveyRead<T>, Error, TSelected>, 'queryFn'> & {
  queryFn: (context: QueryFunctionContext) => Promise<T>;
}) {
  const queryClient = useQueryClient();
  const { staleTime } = queryClient.defaultQueryOptions(options);
  return useQuery({
    ...options,
    // Let enabled observers recheck quarantined data on mount or when their gate opens.
    staleTime: quarantinedSurveyStaleTime(queryClient, surveyId, staleTime),
    queryFn: (context) => trackSurveyRead(() => queryFn(context)),
  });
}

export function unwrapSurveyRead<T>(query: UseQueryResult<SurveyRead<T>>) {
  // Keep the start with its own cached success through refetches and cancellations.
  if (query.isSuccess || query.isRefetchError) {
    return { ...query, data: query.data.data, readStartedAt: query.data.readStartedAt };
  }
  return { ...query, data: undefined, readStartedAt: undefined };
}

export interface SurveyReadDenial {
  at?: number;
  blocked?: boolean;
  disagreementAt?: number;
  personalLossAt?: number;
}

export function hasCurrentSurveyReadDenial(
  denial: SurveyReadDenial | null | undefined,
  readStartedAt: number | undefined,
): boolean {
  return denial?.at !== undefined && (readStartedAt === undefined || readStartedAt <= denial.at);
}

export function hasCurrentSurveyReadDisagreement(
  denial: SurveyReadDenial | null | undefined,
  readStartedAt: number | undefined,
): boolean {
  return (
    denial?.disagreementAt !== undefined &&
    (readStartedAt === undefined || readStartedAt <= denial.disagreementAt)
  );
}

/** A pair can publish its own safe result. Any earlier read remains withheld. */
export function hasNewerSurveyPersonalLoss(
  denial: SurveyReadDenial | null | undefined,
  readStartedAt: number | undefined,
): boolean {
  return denial?.personalLossAt !== undefined && (readStartedAt === undefined || readStartedAt < denial.personalLossAt);
}

export function surveyReadSecurityEpoch(denial: SurveyReadDenial | null | undefined): number {
  return Math.max(denial?.at ?? 0, denial?.disagreementAt ?? 0, denial?.personalLossAt ?? 0);
}

function publishSurveyReadMarker(
  queryClient: QueryClient,
  surveyId: string,
  next: SurveyReadDenial,
): void {
  const key = surveyResultsReadDenialKeys.bySurvey(surveyId);
  const current = queryClient.getQueryData<SurveyReadDenial>(key) ?? null;
  const merged = mergeSurveyReadDenial(current, next);
  if (merged !== current) queryClient.setQueryData(key, merged);
}

export function clearSurveyPermissionAnswer(client: QueryClient, query: Query): void {
  const surveyId = query.queryKey[1];
  if (typeof surveyId === 'string') {
    const marker = client.getQueryData<SurveyReadDenial>(surveyResultsReadDenialKeys.bySurvey(surveyId));
    const answer = query.state.data as SurveyRead<unknown> | undefined;
    if (!marker?.blocked || !hasCurrentSurveyReadDenial(marker, answer?.readStartedAt)) {
      publishSurveyReadMarker(client, surveyId, { at: nextSurveyReadOrder(), blocked: true });
    }
  }
  clearAnswer(client, query);
}

export function recordSurveyReadDenialError(
  queryClient: QueryClient,
  surveyId: string,
  error: unknown,
): SurveyReadDenial | undefined {
  const order = recordDenialOrder(error);
  const denial = projectSurveyReadDenial(error, order ?? 0);
  if (denial) publishSurveyReadMarker(queryClient, surveyId, denial);
  return denial;
}

export function publishSurveyReadDisagreement(queryClient: QueryClient, surveyId: string): number {
  const disagreementAt = ++readOrder;
  publishSurveyReadMarker(queryClient, surveyId, { disagreementAt });
  return disagreementAt;
}

export function publishSurveyPersonalLoss(queryClient: QueryClient, surveyId: string, attemptStartedAt: number): void {
  publishSurveyReadMarker(queryClient, surveyId, { personalLossAt: attemptStartedAt });
}

/** Per-Survey marker keys; the marker carries no response data. */
export const surveyResultsReadDenialKeys = {
  prefix: ['surveys', 'results-read-denial'] as const,
  bySurvey: (surveyId: string) => ['surveys', 'results-read-denial', surveyId] as const,
};

export function registerSurveyQueryDefaults(queryClient: QueryClient): void {
  queryClient.setQueryDefaults(surveyResultsReadDenialKeys.prefix, {
    gcTime: Number.POSITIVE_INFINITY,
  });
}

type ReadError = Pick<SurveyReadQuery<unknown>, 'error' | 'errorUpdatedAt'>;

export function useSurveyReadDenial(id: string, read?: ReadError) {
  const queryClient = useQueryClient();
  const key = surveyResultsReadDenialKeys.bySurvey(id);
  const subscribe = useCallback((onChange: () => void) => {
    const queryKey = surveyResultsReadDenialKeys.bySurvey(id);
    // Subscribing directly keeps empty markers out of the sticky cache.
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        (event.type === 'updated' || event.type === 'removed') &&
        matchQuery({ queryKey, exact: true }, event.query)
      ) onChange();
    });
  }, [id, queryClient]);
  const readDenial = () => queryClient.getQueryData<SurveyReadDenial>(key) ?? null;
  const stored = useSyncExternalStore(subscribe, readDenial, readDenial);
  // Project synchronously for the first denial frame. Persist only after render.
  const observed = projectSurveyReadDenial(read?.error, read?.errorUpdatedAt ?? 0);
  useEffect(() => {
    if (!observed) return;
    const latest = readDenial();
    const merged = mergeSurveyReadDenial(latest, observed);
    if (merged !== latest) queryClient.setQueryData(key, merged);
  });
  return observed ? mergeSurveyReadDenial(stored, observed) : stored;
}

/** Only authoritative denials enter the sticky barrier; ordinary errors do not. */
export function projectSurveyReadDenial(
  error: unknown,
  errorUpdatedAt: number,
): SurveyReadDenial | undefined {
  // The query timestamp is a fallback for observers without transport provenance.
  if (isPermissionDenied(error)) {
    return { at: denialOrder.get(error) ?? errorUpdatedAt, blocked: true };
  }
  if (error instanceof ApiError && error.status === 404 && error.code === 'not_found.record') {
    return { at: denialOrder.get(error) ?? errorUpdatedAt, blocked: false };
  }
  return undefined;
}

/** Keeps denial and disagreement order monotonic and preserves stronger 403 copy over 404. */
function mergeSurveyReadDenial(
  stored: SurveyReadDenial | null,
  next: SurveyReadDenial,
): SurveyReadDenial | null {
  const denialChanged =
    next.at !== undefined &&
    (stored?.at === undefined || next.at > stored.at || (next.blocked === true && !stored.blocked));
  const disagreementChanged =
    next.disagreementAt !== undefined &&
    (stored?.disagreementAt === undefined || next.disagreementAt > stored.disagreementAt);
  const lossChanged =
    next.personalLossAt !== undefined &&
    (stored?.personalLossAt === undefined || next.personalLossAt > stored.personalLossAt);
  if (!denialChanged && !disagreementChanged && !lossChanged) return stored;
  const personalLossAt = lossChanged ? next.personalLossAt : stored?.personalLossAt;
  const at = next.at !== undefined ? Math.max(stored?.at ?? next.at, next.at) : stored?.at;
  const disagreementAt =
    next.disagreementAt !== undefined
      ? Math.max(stored?.disagreementAt ?? next.disagreementAt, next.disagreementAt)
      : stored?.disagreementAt;
  return {
    ...(at !== undefined ? { at, blocked: (stored?.blocked ?? false) || next.blocked === true } : {}),
    ...(disagreementAt !== undefined ? { disagreementAt } : {}),
    ...(personalLossAt !== undefined ? { personalLossAt } : {}),
  };
}

export interface SurveyReadQuery<T> {
  data: T | undefined;
  readStartedAt: number | undefined;
  error: unknown;
  errorUpdatedAt: number;
  isError: boolean;
  isLoading: boolean;
}

type SurveyDeniedContent =
  | { kind: 'permission-denied' }
  | { kind: 'not-found' };

export function classifySurveyReadDenial(
  read: Pick<SurveyReadQuery<unknown>, 'error' | 'readStartedAt'>,
  denial: SurveyReadDenial | null,
): SurveyDeniedContent | undefined {
  const blockedByDenial = hasCurrentSurveyReadDenial(denial, read.readStartedAt);
  if ((blockedByDenial && denial?.blocked) || isPermissionDenied(read.error)) {
    return { kind: 'permission-denied' };
  }
  if (blockedByDenial || (read.error instanceof ApiError && read.error.status === 404)) {
    return { kind: 'not-found' };
  }
  return undefined;
}

export type SurveyResultsReadContent<T> =
  | SurveyDeniedContent
  | { kind: 'loading' }
  | { kind: 'error'; error: unknown }
  | { kind: 'ready'; results: T };

/** Hides retained Discovery results until a read started after the denial succeeds. */
export function projectDiscoveryResultsRead<TResults>({
  denial,
  results,
}: {
  denial: SurveyReadDenial | null;
  results: SurveyReadQuery<TResults>;
}): SurveyResultsReadContent<TResults> {
  const denied = classifySurveyReadDenial(results, denial);
  if (denied) return denied;
  if (results.isLoading) return { kind: 'loading' };
  if (results.isError || !results.data) return { kind: 'error', error: results.error };
  return { kind: 'ready', results: results.data };
}
