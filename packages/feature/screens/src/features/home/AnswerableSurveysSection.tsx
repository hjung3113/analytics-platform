import { RereadFailedNotice } from '../../components/RereadFailedNotice';
import { listView } from '../../lib/query/list-view';
import { ListStateMessage } from '../../components/ListStateMessage';
import { useAnswerableSurveys } from '../surveys/hooks/useSurveys';
import { SURVEY_TYPE_LABELS } from '../../lib/copy/enum-labels';
import { SURVEY_PARTICIPATION_COPY } from '../../lib/copy/survey-participation';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { Button, SkeletonRows } from '@ap/ui';
import { ArrowRight } from 'lucide-react';
import { type ComponentType, type ReactNode, useRef } from 'react';

import { HostLink } from '../../lib/host/host-seam';

export type SurveyLinkProps = { surveyId?: string; className: string; children: ReactNode };

/** The survey link of the standalone app's router and of the platform bridge differ; the section takes it as a prop. */
export function HostSurveyLink({ surveyId, className, children }: SurveyLinkProps) {
  return (
    <HostLink
      to={surveyId === undefined ? '/surveys/participate' : `/surveys/${surveyId}/respond`}
      className={className}
    >
      {children}
    </HostLink>
  );
}

/** The answerable-surveys panel body, bridge-safe (platform ADR-0071): links go through `SurveyLink`, default `HostLink`. */
export function AnswerableSurveysSection({
  SurveyLink: SurveyParticipationLink = HostSurveyLink,
}: { SurveyLink?: ComponentType<SurveyLinkProps> }) {
  const query = useAnswerableSurveys();
  const surveys = query.data?.pages[0]?.items ?? [];
  const view = listView({ reads: [query], rows: surveys.length });
  const sectionRef = useRef<HTMLElement>(null);

  return (
    <section ref={sectionRef} tabIndex={-1}>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          {SURVEY_PARTICIPATION_COPY.answerableSurveys}
        </h2>
        <SurveyParticipationLink className="text-xs text-text-secondary hover:text-text-primary">
          {SURVEY_PARTICIPATION_COPY.viewAllHome} <ArrowRight className="inline h-3 w-3" />
        </SurveyParticipationLink>
      </div>
      {view.notice && <div className="mb-2"><RereadFailedNotice failure={view.notice} detailRef={sectionRef} framed /></div>}
      {view.body === 'waiting' ? (
        <section
          aria-label={SURVEY_PARTICIPATION_COPY.loading}
          className="space-y-2 rounded-md border border-border-subtle bg-surface-card p-3"
          data-testid="home-answerable-surveys-loading"
          aria-live="polite"
          aria-busy="true"
        >
          <SkeletonRows count={2} size="compact" />
        </section>
      ) : view.body === 'failed' ? (
        <div className="rounded-md border border-border-subtle bg-surface-card px-4 py-3">
          <ListStateMessage
            variant="error"
            title={SURVEY_PARTICIPATION_COPY.answerableLoadError}
            action={{
              label: SURVEY_PARTICIPATION_COPY.retry,
              onClick: view.retry,
            }}
          />
        </div>
      ) : view.body === 'empty' ? (
        <div className="rounded-md border border-border-subtle bg-surface-card">
          <p className="px-4 py-5 text-sm text-text-muted">
            {SURVEY_PARTICIPATION_COPY.noAnswerableSurveys}
          </p>
        </div>
      ) : (
        <ul
          className="overflow-hidden rounded-md border border-border-subtle bg-surface-card"
          data-testid="home-answerable-surveys-list"
        >
          {surveys.slice(0, 5).map((survey) => (
            <li key={survey.survey_id} className="border-b border-border-subtle last:border-b-0">
              <div className="flex items-center gap-3 px-4 py-3">
                <SurveyParticipationLink
                  surveyId={survey.survey_id}
                  className="min-w-0 flex-1 rounded-sm hover:bg-surface-row-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <span className="block text-sm font-medium text-text-primary">
                    {survey.title}
                  </span>
                  <span className="mt-1 block text-xs text-text-muted">
                    {survey.display_id} · {SURVEY_TYPE_LABELS[survey.type]} ·{' '}
                    {SURVEY_PARTICIPATION_COPY.questionCount(survey.question_count)} ·{' '}
                    <FeatureTimestamp at={survey.opened_at} notation="list" />
                  </span>
                </SurveyParticipationLink>
                <Button asChild variant="primary" size="sm">
                  <SurveyParticipationLink surveyId={survey.survey_id} className="shrink-0">
                    {SURVEY_PARTICIPATION_COPY.respond}
                  </SurveyParticipationLink>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
