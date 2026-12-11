import { useId, type ReactNode } from 'react';
import { Button, Stepper } from '@ap/ui';
import type { RoundWorkspace } from '@ap/contracts';
import { useHostText } from '../../lib/host/host-text';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { STATE_TEXT } from './contracts';
import { projectText, sharedText } from './messages';
import { WORKSPACE_STAGES, workspaceNext, workspaceStages } from './workspace-stages';

const text = {
  title: { ko: '작업 진행', en: 'Workspace progress' },
  materials: { ko: '자료', en: 'Materials' },
  validate: { ko: '자동 검증', en: 'Automated validation' },
  review: { ko: '검수', en: 'Review' },
  send: { ko: '결과 보내기', en: 'Send results' },
  logs: (seq: number) => ({ ko: `${seq}차 로그`, en: `Round ${seq} logs` }),
  reviewCount: (count: number) => ({ ko: `검수 할 것 ${count}건`, en: `Items to review ${count}` }),
  next: { ko: '다음 할 일', en: 'Next action' },
};
const actionText = {
  materials: { ko: '자료 올리기', en: 'Upload materials' },
  logs: { ko: '받은 로그 올리기', en: 'Upload received logs' },
  closeRound: { ko: '받은 로그 올리기', en: 'Upload received logs' },
  validate: { ko: '자동 검증 시작', en: 'Start automated validation' },
  queued: STATE_TEXT.queued,
  running: STATE_TEXT.claimed,
  restart: { ko: '다시 시작', en: 'Start again' },
  review: { ko: '검수 할 것', en: 'Items to review' },
  gate: { ko: 'Gate 결정 확인', en: 'Check Gate decision' },
  send: { ko: '결과 보기', en: 'View results' },
};
const reasons = {
  roundPermission: projectText.roundPermission,
  reviewPermission: { ko: '검수 항목을 결정할 권한이 없습니다.', en: 'You do not have permission to decide review items.' },
  gatePermission: { ko: 'Gate 결정 권한이 없습니다.', en: 'You do not have permission to decide the Gate.' },
  projectClosed: { ko: '완료되거나 취소된 개발 건은 차수를 열 수 없습니다.', en: 'Completed or cancelled projects cannot open a Round.' },
};

export function WorkspaceStages({ workspace, rights, onSelect }: {
  workspace: RoundWorkspace;
  rights: Parameters<typeof workspaceNext>[1];
  onSelect(kind: ReturnType<typeof workspaceNext>['kind']): void;
}) {
  const { tx } = useHostText();
  const reasonId = useId();
  const { next, completed, logSeq, open } = workspaceStages(workspace);
  const action = workspaceNext(workspace, rights);
  const steps = WORKSPACE_STAGES.map(id => ({ id, label: tx(id === 'logs' ? text.logs(logSeq) : text[id]) }));
  const pending = open?.vfSnapshot?.pendingCount;
  const label = action.kind === 'review' && pending
    ? tx(text.reviewCount(pending))
    : tx(actionText[action.kind]);
  let reason: ReactNode = null;
  switch (action.reason) {
    case 'queued':
      reason = open?.latestRequestCreatedAt && <FeatureTimestamp at={open.latestRequestCreatedAt} notation="summary" />;
      break;
    case 'running':
      reason = open?.latestAttempt && <><FeatureTimestamp at={open.latestAttempt.startedAt} notation="summary" />{open.latestAttempt.endedAt && <> – <FeatureTimestamp at={open.latestAttempt.endedAt} notation="summary" /></>}</>;
      break;
    case null:
      if (action.kind === 'closeRound') reason = tx(projectText.closeForLogs);
      break;
    default: reason = tx(reasons[action.reason]);
  }
  return <section className="grid min-w-0 gap-3 rounded-md border border-border-subtle bg-surface-card p-4">
    <Stepper steps={steps} current={next} completed={completed} aria-label={tx(text.title)} completedLabel={tx(sharedText.stageDone)} />
    <div className="grid justify-items-start gap-1">
      <span className="text-xs text-text-secondary">{tx(text.next)}</span>
      <Button type="button" variant="primary" disabled={action.reason !== null} aria-describedby={reasonId} onClick={() => onSelect(action.kind)}>{label}</Button>
      <p id={reasonId} className="min-h-5 text-xs text-text-secondary">{reason}</p>
    </div>
  </section>;
}
