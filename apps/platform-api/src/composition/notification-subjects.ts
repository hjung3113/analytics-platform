// Notification subject references: one resolver per subject type. A type without a resolver answers `unavailable`.

import type { NotificationSubjectReference } from '@ap/feature-shared/core';

import type { NotificationActor } from '../modules/notifications/service.js';
import type {
  CORE_NOTIFICATION_SUBJECTS,
  NotificationSubjectContribution,
  ProductServiceDeps,
  SubjectResolver,
} from './contributions.js';

type CoreSubjectResolvers = Record<(typeof CORE_NOTIFICATION_SUBJECTS)[number], SubjectResolver>;

export function createSubjectReferenceResolver(
  core: CoreSubjectResolvers,
  contributions: readonly NotificationSubjectContribution[],
  deps: ProductServiceDeps,
) {
  const resolvers = new Map<string, SubjectResolver>(Object.entries(core));
  for (const { subjectType, create } of contributions) resolvers.set(subjectType, create(deps));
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
