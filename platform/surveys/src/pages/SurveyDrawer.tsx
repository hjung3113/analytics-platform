import { useState, type RefObject } from 'react';
import { FeatureDetailDrawer } from '@ap/feature-bridge';
import { useSurveyDetailParts } from '@ap/feature-screens/operator-screens/survey-detail';

/**
 * The Survey detail in the shell detail slot. It renders inside `FeatureBridge` (the feature providers) and portals into the slot through `FeatureDetailDrawer`;
 * `onClose` drops `focus` (it is also the not-found button's action). Key it on the Survey.
 */
export function SurveyDetailDrawer({ surveyId, surveyRows, onClose }: {
  surveyId: string;
  surveyRows: ReadonlyMap<string, HTMLElement>;
  onClose: () => void;
}) {
  // The drawer is keyed by the validated survey UUID. Resolve its row or card
  // when the shared drawer reads the ref, including after the list switches view.
  const [returnFocusRef] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return surveyRows.get(surveyId) ?? null;
    },
  }));
  const parts = useSurveyDetailParts({ surveyId, onClose });
  return <FeatureDetailDrawer parts={{ ...parts, returnFocusRef }} onClose={onClose} />;
}
