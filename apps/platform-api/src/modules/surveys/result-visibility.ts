import type { SurveyResponseState } from '@ap/feature-shared';

export function resolveSurveyResultVisibility({
  responseCount,
  anonymityThreshold,
  identityProtected,
  holder,
}: {
  responseCount: number;
  anonymityThreshold: number;
  identityProtected: boolean;
  holder: boolean;
}) {
  const cohortBelowThreshold = responseCount < anonymityThreshold;
  const hideSmallAggregates = identityProtected && !holder;
  let responseState: SurveyResponseState = 'visible';
  if (responseCount === 0) responseState = 'none';
  else if (hideSmallAggregates && cohortBelowThreshold) responseState = 'below_threshold';

  return { responseState, hideSmallAggregates, cohortBelowThreshold };
}
