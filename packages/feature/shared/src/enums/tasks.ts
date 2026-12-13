export const TASK_STATUSES = ['backlog', 'todo', 'doing', 'review', 'done', 'released', 'reopened'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_COMMENT_KINDS = ['note', 'status_change'] as const;
export type TaskCommentKind = (typeof TASK_COMMENT_KINDS)[number];

export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_REQUEST_STATUSES = [
  'pending_review',
  'approved',
  'rejected',
  'needs_more_evidence',
  'converted',
] as const;
export type TaskRequestStatus = (typeof TASK_REQUEST_STATUSES)[number];

export const TASK_REQUEST_SOURCE_TYPES = ['finding', 'voc', 'voc_cluster'] as const;
export type TaskRequestSourceType = (typeof TASK_REQUEST_SOURCE_TYPES)[number];

export const MILESTONE_STATUSES = ['planning', 'in_progress', 'blocked', 'released'] as const;
export type MilestoneStatusFilter = (typeof MILESTONE_STATUSES)[number];
