// Use the bridge-safe session read and project just the fields this consumer needs.
import { type UseQueryResult, useQuery } from '@tanstack/react-query';

import { meBridgeQueryOptions, type MeResponse } from '../api/me';

export interface SignedInActor {
  id: string;
  display_name: string;
}

function selectActor({ actor: { id, display_name } }: MeResponse): SignedInActor {
  return { id, display_name };
}

export function useSignedInActor(): UseQueryResult<SignedInActor> {
  return useQuery<MeResponse, Error, SignedInActor>({ ...meBridgeQueryOptions(), select: selectActor });
}
