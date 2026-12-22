// Notification subject references: one resolver per subject type. A type without a resolver answers `unavailable`.

import type { NotificationSubjectReference } from '@ap/feature-shared';

import type { Db } from '../db/client.js';
import type { NotificationSubjectType } from '../modules/notifications/index.js';
import type { NotificationActor } from '../modules/notifications/service.js';
import type { CheckService } from '../modules/permissions/check-service.js';

/** The subject types the core builder resolves itself; a contribution may not take one of them. */
export const CORE_NOTIFICATION_SUBJECTS = [
  'voc',
  'task',
  'task_request',
  'permission_request',
  'permission_grant',
  'public_update_review_candidate',
] as const satisfies readonly NotificationSubjectType[];

/** What the actor may read of a subject; `null` when the actor may not read it or it does not exist. */
export type ReadableSubject = { displayId: string; title: string } | null;

export interface NotificationSubjectContribution {
  readonly subjectType: NotificationSubjectType;
  resolve(
    deps: { db: Db; checkService: CheckService },
    actor: NotificationActor,
    subjectId: string,
  ): Promise<ReadableSubject>;
}

type CoreSubjectResolvers = Record<
  (typeof CORE_NOTIFICATION_SUBJECTS)[number],
  (actor: NotificationActor, subjectId: string) => Promise<ReadableSubject>
>;

export function createSubjectReferenceResolver(
  core: CoreSubjectResolvers,
  contributions: readonly NotificationSubjectContribution[],
  deps: { db: Db; checkService: CheckService },
) {
  const resolvers = new Map<string, (actor: NotificationActor, subjectId: string) => Promise<ReadableSubject>>(
    Object.entries(core),
  );
  for (const { subjectType, resolve } of contributions) {
    resolvers.set(subjectType, (actor, subjectId) => resolve(deps, actor, subjectId));
  }
  return async (input: {
    actor: NotificationActor;
    subject_type: string;
    subject_id: string;
  }): Promise<NotificationSubjectReference> => {
    const subject = await resolvers.get(input.subject_type)?.(input.actor, input.subject_id);
    const displayId = subject?.displayId.trim();
    const title = subject?.title.trim();
    return displayId && title
      ? { visibility_state: 'allowed', display_id: displayId, title }
      : { visibility_state: 'unavailable' };
  };
}
