import { StatusBadgeFrame, type StatusBadgeTone } from '@ap/ui';

export type InternalTaskStatusEnum =
  | 'backlog'
  | 'todo'
  | 'doing'
  | 'review'
  | 'done'
  | 'released'
  | 'reopened';

export interface InternalTaskBadgeProps {
  status: InternalTaskStatusEnum;
  className?: string;
}

/** English labels verbatim from `InternalTaskStatusLabels` in `docs/design/history/feedbackops-prototype/data.js`. */
const LABELS: Record<InternalTaskStatusEnum, string> = {
  backlog: '대기',
  todo: '할 일',
  doing: '진행 중',
  review: '검토',
  done: '완료',
  released: '배포됨',
  reopened: '다시 열림',
};

const STATUS_STYLE: Record<
  InternalTaskStatusEnum,
  StatusBadgeTone | { textClassName: string; tintClassName: string }
> = {
  backlog: {
    textClassName: 'text-status-internal-backlog-label',
    tintClassName: 'bg-status-internal-backlog/12',
  },
  todo: 'internal-todo',
  doing: 'internal-doing',
  review: {
    textClassName: 'text-status-internal-review-label',
    tintClassName: 'bg-status-internal-review/12',
  },
  done: 'internal-done',
  released: {
    textClassName: 'text-status-internal-released-label',
    tintClassName: 'bg-status-internal-released/12',
  },
  reopened: {
    textClassName: 'text-status-internal-reopened-label',
    tintClassName: 'bg-status-internal-reopened/12',
  },
};

/** Squared Task badge: the base hue supplies the 12% tint and its `-label` pair supplies text. */
export function InternalTaskBadge({ status, className }: InternalTaskBadgeProps) {
  const statusStyle = STATUS_STYLE[status];
  const frameStyle = typeof statusStyle === 'string'
    ? { tone: statusStyle }
    : { ...statusStyle, token: `--status-internal-${status}` };

  return (
    <StatusBadgeFrame
      appearance="task"
      {...(className !== undefined ? { className } : {})}
      {...frameStyle}
    >
      {LABELS[status]}
    </StatusBadgeFrame>
  );
}
