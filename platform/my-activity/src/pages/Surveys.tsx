import { PlatformPage } from '@ap/components';
import { SurveyParticipationScreen } from '@ap/feature-screens/global-screens';
import { FeatureBridge, FeaturePrimaryActionTargetProvider, hostLinks, surveysRoute, surveyTarget } from '@ap/feature-bridge';
import { usePlatform } from '@ap/kernel';
import { useState } from 'react';

const participationLinks = hostLinks(surveyTarget, to => to === '/surveys' ? surveysRoute.target(to) : null);

/** 설문 (ADR-0070 decision 6, ADR-0071): the feature screens' participation list through the bridge; the title is the manifest label. */
export default function Surveys() {
  const { canOpen } = usePlatform();
  const canOpenManagement = canOpen('survey-management');
  const [actionTarget, setActionTarget] = useState<HTMLSpanElement | null>(null);
  return <PlatformPage primaryAction={canOpenManagement ? <span ref={setActionTarget} className="contents" /> : undefined}>
    <FeaturePrimaryActionTargetProvider value={canOpenManagement ? actionTarget : null}>
      <FeatureBridge targetOf={participationLinks.targetOf} Link={participationLinks.Link}>
        <SurveyParticipationScreen variant="embedded" />
      </FeatureBridge>
    </FeaturePrimaryActionTargetProvider>
  </PlatformPage>;
}
