import { apiClient } from '../../../lib/api/client';
import { apiPath } from '../../../lib/api/path';
import { type SurveyResultDto, surveyResultDtoSchema } from '@ap/feature-shared';
import { useQuery } from '@tanstack/react-query';

export const surveyResultsQueryKey = (id: string) => ['surveys', id, 'results'] as const;

export function useSurveyResults(id: string, enabled = true) {
  return useQuery({
    queryKey: surveyResultsQueryKey(id),
    queryFn: async ({ signal }): Promise<SurveyResultDto> =>
      surveyResultDtoSchema.parse((await apiClient<unknown>('GET', apiPath`/surveys/${id}/results`, { signal })).data),
    enabled: Boolean(id) && enabled,
    retry: false,
  });
}
