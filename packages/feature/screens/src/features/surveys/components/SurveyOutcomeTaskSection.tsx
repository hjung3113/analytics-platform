import type { EntityLinkDto } from '@ap/feature-shared';
import { fetchEntityLinksBySource } from '../../../lib/api/entity-links';
import { SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY } from '../../../lib/copy/survey-builder';
import { HostLink, useHostSeam } from '../../../lib/host/host-seam';
import { searchHref } from '../../../lib/host/search';
import { useCheckQuery } from '../../../lib/query/use-read';

export function SurveyOutcomeTaskSection({
  surveyId,
  managedSystemId,
  outcomeTaskLink,
  className = 'mt-6 px-5',
}: {
  surveyId: string;
  managedSystemId: string;
  /** When the Survey detail already supplies the draft's Task link projection, read it directly. */
  outcomeTaskLink?: EntityLinkDto | null | undefined;
  className?: string;
}) {
  const { canLink } = useHostSeam();
  const hasDetailLink = outcomeTaskLink !== undefined;
  const links = useCheckQuery({
    queryKey: ['entity-links', 'source', 'survey', managedSystemId, surveyId],
    queryFn: ({ signal }) => fetchEntityLinksBySource('survey', surveyId, { signal }),
    enabled: !hasDetailLink,
    retry: false,
  });
  const outcomeLink = hasDetailLink
    ? outcomeTaskLink ?? undefined
    : (links.data?.items ?? []).find(
        (link) =>
          link.source_type === 'survey' &&
          link.target_type === 'task' &&
          link.relation_type === 'measures_outcome_of' &&
          link.status === 'active',
      );
  if (!hasDetailLink && links.isPending)
    return (
      <section className={className}>
        <h2 className="mb-2 text-sm font-medium">{OUTCOME_LINK_COPY.taskHeading}</h2>
        <output className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskLoading}</output>
      </section>
    );
  if (!hasDetailLink && links.isError)
    return (
      <section className={className}>
        <h2 className="mb-2 text-sm font-medium">{OUTCOME_LINK_COPY.taskHeading}</h2>
        <p role="alert" className="text-xs text-text-danger">
          {OUTCOME_LINK_COPY.taskLoadError}
        </p>
      </section>
    );

  const task =
    outcomeLink?.visibility_state === 'allowed' && outcomeLink.target_summary?.type === 'task'
      ? outcomeLink.target_summary
      : null;
  const hidden = outcomeLink?.visibility_state === 'hidden' || outcomeLink?.visibility_state === 'denied';

  return (
    <section className={className}>
      <h2 className="mb-2 text-sm font-medium">{OUTCOME_LINK_COPY.taskHeading}</h2>
      {task && canLink(searchHref('/tasks', { view: 'backlog', param: task.id })) ? (
        <HostLink
          to={searchHref('/tasks', { view: 'backlog', param: task.id })}
          className="text-sm text-text-primary hover:underline"
        >
          {task.display_id} · {task.title}
        </HostLink>
      ) : task ? (
        <p className="text-sm text-text-primary">
          {task.display_id} · {task.title}
        </p>
      ) : hidden ? (
        <p className="text-sm text-text-muted">
          {OUTCOME_LINK_COPY.taskHidden}
        </p>
      ) : (
        <p className="text-sm text-text-muted">{OUTCOME_LINK_COPY.taskUnlinked}</p>
      )}
    </section>
  );
}
