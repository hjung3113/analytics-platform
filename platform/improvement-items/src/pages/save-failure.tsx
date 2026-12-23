import type { ReactNode } from 'react';
import { errorGuidance, useI18n } from '@ap/kernel';
import type { ActionResponse } from '@ap/contracts';

/** What a refused save shows when the platform knows the cause: cause, next step and trace number. Null for any other answer. */
export function useKnownSaveFailure(): (result: Pick<ActionResponse<unknown>, 'outcome' | 'message' | 'correlationId'>) => ReactNode {
  const { t } = useI18n();
  return ({ outcome, message, correlationId }) => {
    if (outcome !== 'error') return null;
    const { code, cause, action } = errorGuidance(message);
    // A null code is a general failure; the generic cause means the message named nothing known.
    if (code !== null || cause === 'stateErrorCause') return null;
    return <>{t(cause)} {t(action)} <span className="t-mono block break-all text-xs">{t('correlationId')}: {correlationId}</span></>;
  };
}
