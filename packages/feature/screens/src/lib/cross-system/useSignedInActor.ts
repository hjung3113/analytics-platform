// Use the bridge-safe session read and project just the fields this consumer needs.
import { type UseQueryResult } from '@tanstack/react-query';
import { useContentQuery } from '../query/use-read';

import { meBridgeQueryOptions, type MeResponse } from '../api/me';

export interface SignedInActor {
  id: string;
  display_name: string;
}

function selectActor({ actor: { id, display_name } }: MeResponse): SignedInActor {
  return { id, display_name };
}

export function useSignedInActor(): UseQueryResult<SignedInActor> {
  return useContentQuery<MeResponse, Error, SignedInActor>({ ...meBridgeQueryOptions(), select: selectActor });
}
