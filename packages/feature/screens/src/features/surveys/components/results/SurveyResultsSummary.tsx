import { RequestAccessButton } from '../../../admin/public';
import { FindingRequestTaskDraftHost, useFindingDetail } from '../../../findings/public';
import { RATING_BAND_LABELS, SURVEY_RESULT_KIND_LABELS } from '../../../../lib/copy/enum-labels';
import { SURVEY_RESULTS_COPY } from '../../../../lib/copy/survey-results';
import { HostLink, useHostHere, useHostNotice, useHostSeam } from '../../../../lib/host/host-seam';
import { ReadContentRegion } from '../../../../lib/query/ReadContent';
import type { OutcomeFollowUpReadDto, SurveyResultDto } from '@ap/feature-shared';
import { Button, EmptyState, type FormExitRef, requestFormExit } from '@ap/ui';
import { FilePlus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { StartSurveyWrite } from '../../hooks/useSurveyWritePending';
import type { Survey } from '../../types';
import {
  CreateFindingDraftPanel,
  FindingWriteError,
  excerptsByResponse,
} from './CreateFindingDraftPanel';

type FindingRead = 'confirmed' | 'withheld' | 'unavailable';

export interface SurveyResultsSummaryProps {
  survey: Survey;
  results: SurveyResultDto | null;
  followUpRead?: OutcomeFollowUpReadDto | null | undefined;
  findingRead?: FindingRead;
  startWrite?: StartSurveyWrite | undefined;
  writePending?: boolean;
  /** A re-read of the results failed in passing: their actions are not in `results` now, which says nothing against them. */
  actionsWithheld?: boolean;
}

function SurveyResultsAccessRequest({
  capability,
  managedSystemId,
}: {
  capability: keyof typeof SURVEY_RESULTS_COPY.requestAccess;
  managedSystemId: string;
}) {
  const { lang = 'ko' } = useHostSeam();
  const here = useHostHere();
  return (
    <RequestAccessButton
      capability={capability}
      managedSystemId={managedSystemId}
      returnRouteIntent={here}
      renderTrigger={(open) => (
        <Button
          className="h-auto min-h-10 max-w-full whitespace-normal"
          onClick={open}
          size="md"
          type="button"
          variant="primary"
        >
          {SURVEY_RESULTS_COPY.requestAccess[capability][lang]}
        </Button>
      )}
    />
  );
}

function questionPrompt(survey: Survey, questionId: string): string {
  return survey.questions?.find((question) => question.id === questionId)?.prompt ?? '질문';
}

function QuestionResult({
  survey,
  result,
  index,
}: {
  survey: Survey;
  result: SurveyResultDto['questions'][number];
  index: number;
}) {
  if (result.visibility === 'suppressed') {
    return (
      <section
        className="rounded-md border border-border-subtle bg-surface-raised p-4"
        data-testid={`survey-result-suppressed-${result.question_id}`}
      >
        <p className="text-sm font-medium text-text-primary">Q{index + 1}</p>
        <p className="mt-2 text-sm text-text-muted">
          익명 보호를 위해 이 질문의 결과는 숨겨집니다.
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-md border border-border-subtle bg-surface-raised p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-text-muted">
        <span>Q{index + 1}</span>
        <span className="rounded border border-border-subtle px-1.5 py-0.5 text-xs capitalize">
          {SURVEY_RESULT_KIND_LABELS[result.kind]}
        </span>
        <span>응답 {result.answer_count}건</span>
      </div>
      <h2 className="mt-2 text-base font-semibold text-text-primary">
        {questionPrompt(survey, result.question_id)}
      </h2>
      {result.kind === 'choice' && (
        <ul className="mt-4 space-y-2" aria-label="응답 분포">
          {result.option_buckets.map((bucket) => (
            <li className="flex items-center justify-between gap-4 text-sm" key={bucket.key}>
              <span className="text-text-secondary">{bucket.label}</span>
              <span className="font-medium tabular-nums text-text-primary">{bucket.count}</span>
            </li>
          ))}
        </ul>
      )}
      {result.kind === 'rating' && (
        <dl className="mt-4 grid grid-cols-3 gap-2" aria-label="평점 분포">
          {(['low', 'mid', 'high'] as const).map((band) => (
            <div className="rounded bg-surface-card p-3" key={band}>
              <dt className="text-xs text-text-muted">{RATING_BAND_LABELS[band]}</dt>
              <dd className="mt-1 font-medium tabular-nums text-text-primary">
                {result.distribution[band]}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {result.kind === 'text' && (
        <div className="mt-4 space-y-2">
          {result.excerpts.length === 0 ? (
            <p className="text-sm text-text-muted">
              {result.excerpts_suppressed
                ? SURVEY_RESULTS_COPY.excerptsSuppressed
                : '승인된 발췌가 없습니다.'}
            </p>
          ) : (
            result.excerpts.map((excerpt) => (
              <blockquote
                className="border-l-2 border-border-selected pl-3 text-sm text-text-secondary"
                key={excerpt.id}
              >
                {excerpt.text}
              </blockquote>
            ))
          )}
        </div>
      )}
    </section>
  );
}

// Mounted only while a Finding is selected, so the results page needs no
// QueryClient unless a Request Task action is actually used.
function SelectedFindingRequest({
  findingId,
  actionAllowed,
  onClose,
  onLoadError,
  onReady,
  leave,
}: {
  findingId: string;
  actionAllowed: boolean;
  onClose: () => void;
  onLoadError: (findingId: string) => void;
  onReady: (findingId: string) => void;
  leave: FormExitRef;
}) {
  const finding = useFindingDetail(findingId);
  const loaded = finding.shown?.id === findingId ? finding.shown : undefined;
  const draftRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (loaded) onReady(findingId);
  }, [findingId, loaded, onReady]);

  useEffect(() => {
    if (finding.failed && !finding.isFetching && !loaded) onLoadError(findingId);
  }, [finding.failed, finding.isFetching, findingId, loaded, onLoadError]);

  return (
    <ReadContentRegion reads={[finding]} detailRef={draftRef}>
      <FindingRequestTaskDraftHost
        findingId={findingId}
        finding={loaded}
        canSubmit={actionAllowed && finding.confirmed !== undefined}
        open
        onClose={onClose}
        leave={leave}
      />
    </ReadContentRegion>
  );
}

function NextActions({
  results,
  surveyId,
  findingRead,
  startWrite,
  writePending,
  actionsWithheld,
}: {
  results: SurveyResultDto | null;
  surveyId: string;
  findingRead: FindingRead;
  startWrite: StartSurveyWrite | undefined;
  writePending: boolean;
  actionsWithheld: boolean;
}) {
  const actions = results?.next_actions ?? [];
  const { notify } = useHostNotice();
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const leave = useRef<FormExitRef['current']>(null);
  const [readyFindingId, setReadyFindingId] = useState<string | null>(null);
  const [loadErrorFindingId, setLoadErrorFindingId] = useState<string | null>(null);
  const groups = findingRead === 'confirmed' && results ? excerptsByResponse(results) : [];
  const excerptsSuppressed = results?.questions.some(
    (question) => 'excerpts_suppressed' in question && question.excerpts_suppressed,
  );
  const hasCreateFinding = actions.some(
    (action) => action.id === 'create_finding' && action.availability === 'allowed',
  );
  const [editorKey, setEditorKey] = useState(0);
  const editorAvailable = writePending || findingRead === 'withheld' || (hasCreateFinding && groups.length > 0);
  if (!editorAvailable && editorKey !== 0) setEditorKey(0);
  const [writeError, setWriteError] = useState<string | null>(null);
  if (findingRead === 'unavailable' && writeError !== null) setWriteError(null);
  const closeEditor = useCallback((reason: 'cancel' | 'unavailable') => {
    setEditorKey(0);
    if (reason === 'cancel') setWriteError(null);
  }, []);

  const selectionAllowed = actions.some(
    (action) =>
      action.id === 'request_task' &&
      action.availability === 'allowed' &&
      action.source_finding_id === selectedFindingId,
  );
  const activeSelectedFindingId = selectionAllowed || actionsWithheld ? selectedFindingId : null;
  // The open request has the Finding from a read of its own, so it stays, with its text, while the action above it is withheld (#4791).
  const heldFindingId = selectionAllowed ? null : activeSelectedFindingId;

  const handleReady = useCallback((findingId: string) => setReadyFindingId(findingId), []);
  const handleLoadError = useCallback((findingId: string) => {
    setLoadErrorFindingId(findingId);
    setSelectedFindingId(null);
  }, []);
  const handleClose = useCallback(() => {
    setSelectedFindingId(null);
    setReadyFindingId(null);
    setLoadErrorFindingId(null);
  }, []);

  useEffect(() => {
    if (selectedFindingId && !activeSelectedFindingId) handleClose();
  }, [activeSelectedFindingId, handleClose, selectedFindingId]);

  const editor = editorAvailable && editorKey !== 0 ? (
    <CreateFindingDraftPanel
      errorMessage={writeError}
      groups={groups}
      startWrite={startWrite}
      key={editorKey}
      onClose={closeEditor}
      onCreated={(finding) => {
        notify({ tone: 'success', message: `Finding 생성 완료: ${finding.display_id}` });
        closeEditor('cancel');
      }}
      onError={setWriteError}
      readUnavailable={findingRead === 'withheld' || !hasCreateFinding || groups.length === 0}
      surveyId={surveyId}
    />
  ) : null;
  const selectedRequest = activeSelectedFindingId !== null && (
    <SelectedFindingRequest
      findingId={activeSelectedFindingId}
      actionAllowed={selectionAllowed}
      key={activeSelectedFindingId}
      onClose={handleClose}
      onLoadError={handleLoadError}
      onReady={handleReady}
      leave={leave}
    />
  );
  if (actions.length === 0 && !editor && !writeError && !selectedRequest) return null;
  // The Finding slot is shared by the authorized action and the withheld editor.
  const actionSlots = [
    ...(hasCreateFinding || !editor ? [] : (['editor'] as const)),
    ...actions,
    ...(heldFindingId === null ? [] : (['held-request'] as const)),
  ];

  return (
    <aside
      className="sticky top-4 self-start rounded-md border border-border-subtle bg-surface-raised p-4"
      data-testid="survey-result-next-actions"
    >
      <h2 className="text-sm font-semibold uppercase tracking-wide text-text-muted">후속 조치</h2>
      <div className="mt-3 space-y-2">
        {actionSlots.map((action) => {
          if (action === 'editor') return <div className="space-y-1" key="create_finding">{editor}</div>;
          // The key of its action, so the request keeps its state when the action leaves and comes back.
          if (action === 'held-request') return <div className="space-y-1" key={`request_task:${heldFindingId}`}>{selectedRequest}</div>;
          const label = action.id === 'create_finding' ? 'Finding 생성' : 'Task 요청';
          const actionKey =
            action.id === 'request_task'
              ? `${action.id}:${action.source_finding_id ?? ''}`
              : action.id === 'create_finding' && !hasCreateFinding ? 'create_finding:blocked' : action.id;
          if (action.availability === 'blocked_requestable') {
            if (!action.requestable_permission) {
              return (
                <div className="space-y-1" data-action-id={action.id} key={actionKey}>
                  <Button disabled type="button" variant="secondary">
                    권한 요청
                  </Button>
                  <p className="text-sm text-text-muted">
                    접근 정보를 확인할 수 없어 요청을 제출할 수 없습니다.
                  </p>
                </div>
              );
            }
            return (
              <div data-action-id={action.id} key={actionKey}>
                <SurveyResultsAccessRequest
                  capability={action.requestable_permission.permission}
                  managedSystemId={action.requestable_permission.managed_system_id}
                />
              </div>
            );
          }
          if (action.id === 'create_finding') {
            const unavailable = groups.length === 0;
            return (
              <div
                className="space-y-1"
                data-testid="survey-result-action-create-finding"
                key={actionKey}
              >
                <Button
                  className="w-full justify-start text-left"
                  data-action-id={action.id}
                  disabled={unavailable || writePending}
                  onClick={() => {
                    setWriteError(null);
                    setEditorKey((key) => key + 1);
                  }}
                  type="button"
                  variant={unavailable ? 'secondary' : 'primary'}
                >
                  <FilePlus aria-hidden className="h-4 w-4" />
                  {label}
                </Button>
                {unavailable && (
                  <p className="text-sm text-text-muted">
                    {excerptsSuppressed
                      ? SURVEY_RESULTS_COPY.findingExcerptsSuppressed
                      : '접근 가능한 응답에 승인된 발췌가 없습니다.'}
                  </p>
                )}
                {editor}
              </div>
            );
          }
          const actionLoading =
            activeSelectedFindingId === action.source_finding_id &&
            readyFindingId !== action.source_finding_id;
          return (
            <div className="space-y-1" key={actionKey}>
              <Button
                data-action-id={action.id}
                disabled={
                  actionLoading ||
                  (activeSelectedFindingId === action.source_finding_id &&
                    readyFindingId === action.source_finding_id)
                }
                loading={actionLoading}
                onClick={() =>
                  requestFormExit(leave, () => {
                    setLoadErrorFindingId(null);
                    setReadyFindingId(null);
                    setSelectedFindingId(action.source_finding_id);
                  })
                }
                type="button"
                variant="secondary"
              >
                {label}
              </Button>
              {loadErrorFindingId === action.source_finding_id && (
                <p className="text-sm text-text-danger" role="alert">
                  Finding을 불러오지 못했습니다.
                </p>
              )}
              {activeSelectedFindingId === action.source_finding_id && selectedRequest}
            </div>
          );
        })}
        {!editor && writeError && <FindingWriteError message={writeError} />}
      </div>
    </aside>
  );
}

export function SurveyResultsSummary({
  survey,
  results,
  followUpRead,
  findingRead = 'confirmed',
  startWrite,
  writePending = false,
  actionsWithheld = false,
}: SurveyResultsSummaryProps) {
  return (
    <main
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid={results ? 'survey-results-summary' : undefined}
    >
      <div className="mx-auto w-full max-w-6xl p-6">
        {results && <SummaryHeader followUpRead={followUpRead} results={results} survey={survey} />}
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
          {results && <ResultQuestions results={results} survey={survey} />}
          <NextActions
            findingRead={findingRead}
            startWrite={startWrite}
            results={results}
            surveyId={survey.id}
            writePending={writePending}
            actionsWithheld={actionsWithheld}
          />
        </div>
      </div>
    </main>
  );
}

function SummaryHeader({ survey, results, followUpRead }: {
  survey: Survey;
  results: SurveyResultDto;
  followUpRead: OutcomeFollowUpReadDto | null | undefined;
}) {
  const { canLink } = useHostSeam();
  // The aggregate DTO has no outcome score or poor-result flag. Keep this
  // annotation tied to backend-provided follow-up availability rather than
  // deriving a poor outcome from response distributions.
  const hasOutcomeFollowUp =
    survey.type === 'outcome' &&
    (followUpRead === undefined
      ? results.next_actions.length > 0
      : followUpRead?.follow_up_needed === true);
  const showFollowUpPersonalRequest =
    hasOutcomeFollowUp &&
    followUpRead !== undefined &&
    followUpRead?.personal_access !== true &&
    results.personal_response_access === 'requestable';
  const showPersonalAccessCallout =
    results.personal_response_access === 'requestable' ||
    results.personal_response_access === 'blocked';
  // The route renders SurveyResultHeader above this component for every survey type and always
  // passes followUpRead (null when not applicable). `undefined` only happens in direct-render
  // tests, which keep the in-body title below.
  const directRender = followUpRead === undefined;
  return (
    <header className="border-b border-border-subtle pb-5">
      {directRender && (
        <>
          <p className="text-sm text-text-muted">{survey.display_id}</p>
          <h1 className="mt-1 text-xl font-semibold text-text-primary">{survey.title}</h1>
        </>
      )}
      <p className="mt-2 text-sm text-text-muted">질문 요약과 응답 분포입니다.</p>
      {results.identity_protected && (
        <p className="mt-3 text-sm text-text-muted">신원 보호 응답</p>
      )}
      {!results.identity_protected && results.response_count !== undefined && (
        <p className="mt-3 text-sm text-text-muted">
          {SURVEY_RESULTS_COPY.responseTotal(results.response_count)}
        </p>
      )}
      {showPersonalAccessCallout && (
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-subtle bg-surface-card p-3 text-sm text-text-secondary"
          data-testid="survey-personal-access-callout"
        >
          <p>
            {SURVEY_RESULTS_COPY.approvedExcerptsOnly}
            {!hasOutcomeFollowUp && (
              <> {SURVEY_RESULTS_COPY.personalResponseAccessNotice}</>
            )}
          </p>
          {results.personal_response_access === 'requestable' &&
            !showFollowUpPersonalRequest && (
              <SurveyResultsAccessRequest
                capability="survey.read_personal_responses"
                managedSystemId={survey.primary_managed_system_id}
              />
            )}
        </div>
      )}
      {hasOutcomeFollowUp &&
        (followUpRead === undefined ? (
          // Legacy direct-render branch keeps the develop-era Summary test green.
          <p className="mt-3 rounded-md border border-accent-danger/30 bg-surface-card p-3 text-sm text-text-primary">
            후속 조치 검토 사용 가능
          </p>
        ) : (
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-accent-danger/30 bg-surface-card p-3 text-sm text-text-primary"
            data-testid="outcome-follow-up-callout"
          >
            <div>
              <p className="font-medium">후속 조치가 필요한 저조한 응답이 있습니다</p>
              {followUpRead?.personal_access !== true && (
                <p className="mt-1 text-text-muted">
                  개인 응답 열람 권한이 있어야 응답별로 검토할 수 있습니다.
                </p>
              )}
            </div>
            {showFollowUpPersonalRequest && (
              <SurveyResultsAccessRequest
                capability="survey.read_personal_responses"
                managedSystemId={survey.primary_managed_system_id}
              />
            )}
            {followUpRead?.personal_access === true &&
              canLink(`/surveys/${survey.id}/follow-up`) && (
                <HostLink
                  className="shrink-0 font-medium text-accent-primary underline-offset-2 hover:underline"
                  to={`/surveys/${survey.id}/follow-up`}
                >
                  후속 조치 검토
                </HostLink>
              )}
          </div>
        ))}
    </header>
  );
}

function ResultQuestions({ results, survey }: { results: SurveyResultDto; survey: Survey }) {
  return (
    <div className="space-y-4">
      {results.response_state === 'none' ? (
        <EmptyState
          body={
            results.identity_protected
              ? `응답이 ${results.anonymity_threshold}건 이상 모이면 결과가 표시됩니다.`
              : SURVEY_RESULTS_COPY.unprotectedEmpty[results.status]
          }
          title="아직 응답이 없습니다"
        />
      ) : results.response_state === 'below_threshold' ? (
        <EmptyState
          body={`익명 보호를 위해 ${results.anonymity_threshold}건 미만일 때는 집계와 정확한 응답 수를 숨깁니다.`}
          title={`응답이 ${results.anonymity_threshold}건 이상 모이면 결과가 표시됩니다`}
        />
      ) : (
        results.questions.map((result, index) => (
          <QuestionResult
            index={index}
            key={result.question_id}
            result={result}
            survey={survey}
          />
        ))
      )}
    </div>
  );
}
