import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { useQueryReadResult } from '../query/use-read';
import { meBridgeQueryOptions, type MeResponse } from './me-query';

export {
  fetchMeViaClient,
  ME_QUERY_KEY,
  ME_STALE_TIME,
  meBridgeQueryOptions,
  meCanOpenGrantedScreen,
  MeRequestError,
  parseMeResponse,
  type MeResponse,
} from './me-query';

export function useMeBridge(withConfirmation = false): UseQueryResult<MeResponse> & { readonly confirmed?: MeResponse | undefined } {
  const options = meBridgeQueryOptions();
  const query = useQuery<MeResponse>(options);
  const read = useQueryReadResult(query, options, withConfirmation);
  return withConfirmation ? Object.create(query, { confirmed: { get: () => read.confirmed } }) : query;
}
