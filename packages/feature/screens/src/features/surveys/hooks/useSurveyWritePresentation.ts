import { useState } from 'react';

export type HoldSurveyWritePresentation = () => () => void;

type ReadStatus = 'authorized' | 'withheld' | 'unavailable';

/** Hold presentation only. The query keeps reading and owns the latest eligible data. */
export function useSurveyWritePresentation<T>(identity: string | null, status: ReadStatus, latest: T) {
  const [hold, setHold] = useState<{
    identity: string | null;
    token: symbol;
    presentation: T;
    withheld: boolean;
  } | null>(null);

  let current = hold;
  if (hold && (hold.identity !== identity || status === 'unavailable')) {
    current = null;
    setHold(null);
  } else if (hold && status === 'withheld' && !hold.withheld) {
    // Drop the personal read as soon as an ordinary failure withholds it.
    current = { ...hold, presentation: latest, withheld: true };
    setHold(current);
  }

  const holdPresentation: HoldSurveyWritePresentation = () => {
    const token = Symbol();
    setHold({ identity, token, presentation: latest, withheld: false });
    return () => setHold((active) => active?.token === token ? null : active);
  };

  return {
    presentation: current ? current.presentation : latest,
    writePending: current !== null,
    holdPresentation,
  };
}
