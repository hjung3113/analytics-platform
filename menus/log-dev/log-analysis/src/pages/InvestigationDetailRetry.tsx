import { createContext, useContext } from 'react';
import type { ApiResponse } from '@ap/contracts';
import { useMessages } from '@ap/kernel';
import { OutcomeView } from '@ap/components';
import { EXPLORER_MESSAGES } from '../messages';

type DetailRetry = { response: ApiResponse<unknown>; refetch: () => void; refreshing: boolean };
export const InvestigationDetailRetryContext = createContext<DetailRetry | null>(null);

export function useInvestigationDetailRetry() {
  return useContext(InvestigationDetailRetryContext);
}

export function InvestigationDetailRetryNotice() {
  const retry = useInvestigationDetailRetry();
  const t = useMessages(EXPLORER_MESSAGES);
  if (!retry) return null;
  return <div aria-busy={retry.refreshing} className="grid gap-1">
    <p role="status" className="text-xs text-text-secondary">{t('detailSavePaused')}</p>
    <OutcomeView compact response={retry.response} onRetry={retry.refetch}>{() => null}</OutcomeView>
  </div>;
}
