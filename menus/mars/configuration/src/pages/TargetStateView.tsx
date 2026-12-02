import { Users } from 'lucide-react';
import { useI18n } from '@ap/kernel';
import type { ApiResponse } from '@ap/contracts';
import { OUTCOME_OPEN_CONDITIONS, OutcomeView, StateMessage, useFocusContextEditor } from '@ap/components';
import { Button } from '@ap/ui';
import type { Message } from './comparison';
import type { TargetState } from './target-state';

export function TargetStateView({ state, m, retry }: {
  state: Exclude<TargetState, { kind: 'pending' | 'ok' }>;
  m: Message;
  retry: () => void;
}) {
  const { tx } = useI18n();
  const openConditions = useFocusContextEditor();
  if (state.kind !== 'too_few') {
    const response: ApiResponse<unknown> = state.response ?? { ...state.refusal, data: null, trust: null, assessments: [] };
    return <OutcomeView response={response} onRetry={retry}>{() => null}</OutcomeView>;
  }
  return <StateMessage icon={<Users className="size-4" aria-hidden />} title={m('chooseEquipment')}
    action={<Button variant="secondary" size="sm" onClick={openConditions}>{tx(OUTCOME_OPEN_CONDITIONS)}</Button>} />;
}
