import { useState, type ReactNode } from 'react';
import { errorGuidance, useI18n } from '@ap/kernel';
import type { ActionResponse } from '@ap/contracts';
import { Callout, type CalloutTone } from '@ap/ui';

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

export type SaveFailure = { title: string; body: ReactNode; fieldsOnly?: boolean };

/** The failure on show. `attempt` changes with every `fail`, also for the same words; it is the `key` of the notice, so each finished attempt is a new alert. */
export function useSaveFailure() {
  const [state, setState] = useState<{ failure: SaveFailure | null; attempt: number }>({ failure: null, attempt: 0 });
  return {
    ...state,
    fail: (failure: SaveFailure | null) => setState(now => ({ failure, attempt: now.attempt + 1 })),
    clear: () => setState(now => ({ ...now, failure: null })),
  };
}

/** The title is part of the alert: the body alone names only the next step. */
export function SaveFailureNotice({ tone, title, children }: { tone: CalloutTone; title: string; children: ReactNode }) {
  return <div role="alert"><Callout tone={tone} title={title}>{children}</Callout></div>;
}
