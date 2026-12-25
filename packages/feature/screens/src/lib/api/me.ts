import { grantOpensScreensFor, ROLE_LEVEL_VALUES, type RoleLevel } from '@ap/feature-shared';
// The caller's session read (`GET /me`) on `apiRequest`, so the platform bridge reaches it through `client.ts`
// (`/api/features` base path, 401 hook — platform ADR-0071). This module imports neither `auth.ts`, the `.` barrel nor
// `lib/auth/`: `auth.ts` re-exports `MeResponse` and `MeRequestError` from here, and `lib/auth/useMe.ts` shares the
// query options with this module. The legacy `fetchMe` export in `auth.ts` stays raw `fetch`.

import { useQuery } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';

import { apiRequest } from './client';
import { ApiError, ApiParseError, retryAfterSeconds } from './types';
import { UnauthenticatedError } from './unauthenticated';
import { withdrawOnRefusal } from '../query/refused-read';
import { queryRetryDelay, shouldRetryRateLimit } from '../query/retry-policy';

export interface MeResponse {
  actor: {
    id: string;
    external_id: string;
    email: string;
    display_name: string;
    role_level: string;
  };
  workspace_id: string;
}

export class MeRequestError extends ApiError {
  constructor(status: number, waitSeconds?: number) {
    super(
      status,
      { code: 'internal.unexpected', message: 'Unable to load the current session.' },
      undefined,
      undefined,
      waitSeconds,
    );
    this.name = 'MeRequestError';
  }
}

export const ME_QUERY_KEY = ['me'] as const;

export const ME_STALE_TIME = 5 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Narrow runtime parser (no `@ap/feature-shared` schema exists for /me): the fields the shell reads must have the declared type.
export function parseMeResponse(data: unknown): MeResponse {
  if (!isRecord(data) || !isRecord(data.actor) || typeof data.workspace_id !== 'string') {
    throw new TypeError('Malformed /me response');
  }
  const { actor } = data;
  for (const key of ['id', 'external_id', 'email', 'display_name', 'role_level']) {
    if (typeof actor[key] !== 'string') throw new TypeError('Malformed /me response');
  }
  if (actor.id === '') throw new TypeError('Malformed /me response');
  return data as unknown as MeResponse;
}

// 401 → UnauthenticatedError (after `client.ts` ran `onUnauthorized`); any other failure → MeRequestError so the 429
// retry rule above keeps working. A malformed 2xx body surfaces as the client's ApiParseError.
export async function fetchMeViaClient(signal?: AbortSignal): Promise<MeResponse> {
  try {
    const response = await apiRequest('GET', '/me', parseMeResponse, signal ? { signal } : {});
    return response.data;
  } catch (error) {
    if (error instanceof ApiError && !(error instanceof ApiParseError)) {
      if (error.status === 401) throw new UnauthenticatedError();
      throw new MeRequestError(error.status, retryAfterSeconds(error));
    }
    throw error;
  }
}

const meQueryFn = ({ signal }: { signal: AbortSignal }) => fetchMeViaClient(signal);

export function meBridgeQueryOptions() {
  return {
    queryKey: ME_QUERY_KEY,
    queryFn: meQueryFn,
    staleTime: ME_STALE_TIME,
    retry: shouldRetryRateLimit,
    retryDelay: queryRetryDelay,
    // Only an ended session takes the identity away: after any other failure the screens offer a retry on the one they have.
    behavior: withdrawOnRefusal<MeResponse>((error) => error instanceof UnauthenticatedError),
  } as const;
}

export function useMeBridge(): UseQueryResult<MeResponse> {
  return useQuery<MeResponse>(meBridgeQueryOptions());
}

export function meCanOpenGrantedScreen(capability: string, role: string): boolean {
  return (ROLE_LEVEL_VALUES as readonly string[]).includes(role) && grantOpensScreensFor(capability, role as RoleLevel);
}
