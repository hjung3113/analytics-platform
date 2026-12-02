import { Users } from 'lucide-react';
import { useI18n } from '@ap/kernel';
import { OUTCOME_OPEN_CONDITIONS, OutcomeView, StateMessage, useFocusContextEditor } from '@ap/components';
import { Button } from '@ap/ui';
import type { Message } from './comparison';
import type { TargetSource, TargetState } from './target-state';

export function TargetStateView({ state, m, retry }: {
  state: Exclude<TargetState, { kind: 'pending' | 'ok' }>;
  m: Message;
  retry: (source: TargetSource) => void;
}) {
  const { tx } = useI18n();
  const openConditions = useFocusContextEditor();
  if (state.kind !== 'too_few') {
    return <OutcomeView response={state.response} onRetry={() => retry(state.source)}>{() => null}</OutcomeView>;
  }
  return <StateMessage icon={<Users className="size-4" aria-hidden />} title={m('chooseEquipment')}
    action={<Button variant="secondary" size="sm" onClick={openConditions}>{tx(OUTCOME_OPEN_CONDITIONS)}</Button>} />;
}
