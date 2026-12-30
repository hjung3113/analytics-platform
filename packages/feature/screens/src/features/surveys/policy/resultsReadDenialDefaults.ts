import type { QueryClient } from '@tanstack/react-query';

/** Per-Survey marker keys. The marker carries no response data. */
export const surveyResultsReadDenialKeys = {
  prefix: ['surveys', 'results-read-denial'] as const,
  bySurvey: (surveyId: string) => ['surveys', 'results-read-denial', surveyId] as const,
};

export function registerSurveyQueryDefaults(queryClient: QueryClient): void {
  queryClient.setQueryDefaults(surveyResultsReadDenialKeys.prefix, {
    gcTime: Number.POSITIVE_INFINITY,
  });
}
