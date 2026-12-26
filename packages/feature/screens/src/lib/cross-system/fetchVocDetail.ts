import { apiRequest } from '../api/client';
import { apiPath, withRequestedId } from '../api/path';
import { type VocDetailResult, vocDetailResultSchema } from './vocDetailSchema';

export async function fetchVocDetail(
  id: string,
  signal?: AbortSignal,
): Promise<VocDetailResult> {
  const res = await apiRequest(
    'GET',
    apiPath`/vocs/${id}`,
    withRequestedId(vocDetailResultSchema, id),
    { ...(signal !== undefined && { signal }) },
  );
  return res.data;
}
