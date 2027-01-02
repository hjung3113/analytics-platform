import { DETAIL_PANEL_KICKERS } from '../../../../lib/copy/detail-panel';
import { RequestAccessButton } from '../../../admin/public';
import { errorMapper } from '../../../../lib/api/errorMapper';
import { ApiError } from '../../../../lib/api/types';
import { isSurveyWriteKeyConflict, useSurveyEditorAttempt } from '../../hooks/useSurveyEditorAttempt';
import { useSurveyWritePending, type StartSurveyWrite } from '../../hooks/useSurveyWritePending';
import { SURVEY_RESULTS_COPY } from '../../../../lib/copy/survey-results';
import { SURVEY_QUESTION_KIND_LABELS } from '../../../../lib/copy/enum-labels';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { ClosableDetailParts } from '../../../../lib/host/detail-parts';
import { HostLink, useHostHere, useHostNotice, useHostSeam } from '../../../../lib/host/host-seam';
import type {
  OutcomeFollowUpItem,
  OutcomeFollowUpReadDto,
  SurveyResultDto,
} from '@ap/feature-shared';
import {
  Button,
  DetailPanelHeader,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  ListShell,
  Textarea,
  useFormSurface,
} from '@ap/ui';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import {
  type OutcomeSurveyReadPayload,
  invalidateOutcomeFollowUpAfterConflict,
  useMarkOutcomeFollowUpNoAction,
  useReopenOutcomeFollowUp,
} from '../../hooks/useOutcomeFollowUp';
import { surveyKeys } from '../../hooks/useSurveys';
import { followUpFindingMutationKey } from '../../hooks/useCreateFindingFromSurveyResponse';
import type { SurveyRead } from '../../policy/resultsReadDenial';
import type { Survey } from '../../types';
import {
  CreateFindingDraftPanel,
  excerptsByResponse,
} from './CreateFindingDraftPanel';
import { SurveyResultHeader } from './SurveyResultHeader';

type ResolutionFilter = OutcomeFollowUpItem['resolution'];
type DecisionAction = 'mark' | 'reopen';
type RefusedDecisionWrite = {
  responseId: string;
  action: DecisionAction;
  followUpRead: OutcomeFollowUpReadDto | null;
  readUpdateCount: number;
};

function readOutcomeQuerySnapshot(
  queryClient: ReturnType<typeof useQueryClient>,
  surveyId: string,
  fallbackFollowUp: OutcomeFollowUpReadDto | null,
) {
  const state = queryClient.getQueryState<SurveyRead<OutcomeSurveyReadPayload>>(
    surveyKeys.outcomeRead(surveyId),
  );
  return {
    readUpdateCount: state?.dataUpdateCount ?? 0,
    followUpRead: state
      ? (state.data?.data.kind === 'agreed' ? state.data.data.followUp : null)
      : fallbackFollowUp,
  };
}

function refusalKey(responseId: string, action: DecisionAction): string {
  return `${responseId}:${action}`;
}

function readAllowsDecisionAction(
  followUpRead: OutcomeFollowUpReadDto,
  responseId: string,
  action: DecisionAction,
): boolean {
  if (!followUpRead.personal_access || !followUpRead.classifiable) return false;
  const item = followUpRead.items.find((entry) => entry.response_id === responseId);
  if (!item) return false;
  return item.next_actions.some(
    (entry) => entry.id === DECISION_ACTION_IDS[action] && entry.availability === 'allowed',
  );
}

function pruneAllowedRefusedWrites(
  current: Record<string, RefusedDecisionWrite>,
  followUpRead: OutcomeFollowUpReadDto,
  readUpdateCount: number,
): Record<string, RefusedDecisionWrite> {
  let changed = false;
  const next: Record<string, RefusedDecisionWrite> = {};
  for (const [key, record] of Object.entries(current)) {
    const newerReadArrived =
      followUpRead !== record.followUpRead || readUpdateCount > record.readUpdateCount;
    if (newerReadArrived && readAllowsDecisionAction(followUpRead, record.responseId, record.action)) {
      changed = true;
      continue;
    }
    next[key] = record;
  }
  return changed ? next : current;
}

const DECISION_ACTION_IDS = { mark: 'mark_no_follow_up', reopen: 'reopen_follow_up' } as const;

function isTerminalDecisionRefusal(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 403 || error.status === 404) return true;
  return (
    error.status === 409 &&
    (error.detail?.failure_code === 'action_no_longer_available' ||
      error.detail?.failure_code === 'recovery_item_resolved')
  );
}

const NOT_CLASSIFIABLE_BODY =
  '후속 검토는 마감된 성과 설문 중 충분한 응답이 모인 경우에만 제공됩니다.';

function displayResponseNumber(value: number): string {
  // Option B pads single-digit response numbers in both the list and detail header.
  return String(value).padStart(2, '0');
}

const FILTER_LABELS: Record<ResolutionFilter, string> = {
  open: '미해소',
  finding: '해소됨',
  no_follow_up: '후속 없음',
};

function resolutionLabel(item: OutcomeFollowUpItem): string {
  if (item.resolution === 'open') return '미해소';
  // Option B shows the populated Finding display ID alone in list rows.
  if (item.resolution === 'finding') return item.finding?.display_id ?? 'Finding';
  return '후속 없음';
}

function lowAnswerSummary(item: OutcomeFollowUpItem): string {
  return item.low_answers
    .map((answer) => `${answer.question_label} ${answer.value} / ${answer.rating_max}`)
    .join(' · ');
}

function currentStateText(item: OutcomeFollowUpItem): string {
  if (item.resolution === 'open') return '미해소 — Finding 없음, 후속 없음 결정 없음';
  if (item.resolution === 'finding')
    return `해소됨 — ${item.finding?.display_id ? `Finding ${item.finding.display_id}` : 'Finding'}`;
  return '후속 없음';
}

function DecisionReasonDialog({
  action,
  blocked = false,
  onClose,
  onSubmit,
  pending,
  readFailure,
  notice,
  reason,
  setReason,
}: {
  action: DecisionAction;
  blocked?: boolean;
  onClose: () => void;
  onSubmit: () => void;
  pending: boolean;
  readFailure: ReactNode;
  notice: string | null;
  reason: string;
  setReason: (value: string) => void;
}) {
  const trimmedReason = reason.trim();
  const title = action === 'reopen' ? '후속 조치 다시 열기' : '후속 조치 없음 기록';
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid={`follow-up-${action}-dialog`}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>결정 사유를 입력해 주세요.</DialogDescription>
        </DialogHeader>
        {readFailure}
        {notice && <FollowUpWriteNotice message={notice} />}
        <label
          className="space-y-2 text-sm text-text-secondary"
          htmlFor="follow-up-decision-reason"
        >
          <span>사유</span>
          <Textarea
            aria-invalid={reason.length > 2000 || (reason.length > 0 && trimmedReason.length === 0)}
            data-testid="follow-up-decision-reason"
            id="follow-up-decision-reason"
            disabled={pending}
            maxLength={2000}
            onChange={(event) => setReason(event.target.value)}
            required
            value={reason}
          />
        </label>
        <DialogFooter spacing="compact">
          <Button onClick={onClose} type="button" variant="secondary">
            취소
          </Button>
          <Button
            disabled={Boolean(readFailure) || blocked || trimmedReason.length === 0 || trimmedReason.length > 2000}
            loading={pending}
            onClick={onSubmit}
            type="button"
            variant="primary"
          >
            {action === 'reopen' ? '다시 열기' : '후속 조치 없음'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The selection a host owns (the platform page key); absent = the review keeps it in component state and auto-selects. */
export type OutcomeFollowUpSelection = {
  selectedId: string | null;
  onSelect(id: string | null): void;
};

/** Frames the detail parts as the standalone aside; the bridge frames the same parts in its own drawer. */
function renderStandaloneAside(parts: ClosableDetailParts): ReactNode {
  return (
    <aside
      className="flex h-full min-h-0 flex-col bg-surface-detail"
      data-testid="follow-up-detail-panel"
    >
      <DetailPanelHeader {...DETAIL_PANEL_KICKERS.survey} title={parts.title} onClose={parts.requestClose} />
      {parts.body}
    </aside>
  );
}

function OutcomeFollowUpDetail({
  item,
  responseId,
  actorId,
  survey,
  results,
  readFailure,
  followUpLoaded,
  onClose,
  onDecisionDirtyChange,
  onDecisionTerminalRefusal,
  isActionRefused,
  writeNotice,
  setWriteNotice,
  renderDetail,
  startWrite,
  writePending,
}: {
  item: OutcomeFollowUpItem | undefined;
  responseId: string;
  actorId: string | undefined;
  survey: Survey;
  results: SurveyResultDto | null;
  readFailure: ReactNode;
  followUpLoaded: boolean;
  onClose: () => void;
  onDecisionDirtyChange: (dirty: boolean) => void;
  onDecisionTerminalRefusal: (action: DecisionAction) => void;
  isActionRefused: (action: DecisionAction) => boolean;
  writeNotice: string | null;
  setWriteNotice: (notice: string | null) => void;
  renderDetail: (parts: ClosableDetailParts) => ReactNode;
  startWrite: StartSurveyWrite;
  writePending: boolean;
}) {
  const { notify } = useHostNotice();
  const findingKeyForResponse = followUpFindingMutationKey(survey.id, responseId, actorId);
  const findingPending = useIsMutating({ mutationKey: findingKeyForResponse, exact: true }) > 0;
  const here = useHostHere();
  const [editor, setEditor] = useState<'finding' | DecisionAction | null>(null);
  const [decisionDirty, setDecisionDirty] = useState(false);
  const [findingKey, setFindingKey] = useState(0);
  const responseExcerpts = item && results
    ? excerptsByResponse(results).find((group) => group[0]?.response_id === item.response_id) ?? []
    : [];
  const excerptsUnavailable = responseExcerpts.length === 0;
  const actions = item?.next_actions ?? [];
  const actionId = editor === 'finding' ? 'create_finding' : editor && DECISION_ACTION_IDS[editor];
  const actionAllowed = actions.some((action) => action.id === actionId && action.availability === 'allowed');
  const isDecisionEditor = editor === 'mark' || editor === 'reopen';
  const canKeepEditor = writePending || !followUpLoaded || (
    (editor !== 'finding' || !excerptsUnavailable) &&
    (actionAllowed || (isDecisionEditor && decisionDirty))
  );
  const activeEditor = canKeepEditor ? editor : null;
  if (editor !== activeEditor) {
    setEditor(null);
    if (decisionDirty) setDecisionDirty(false);
  }
  const decisionAction = activeEditor === 'mark' || activeEditor === 'reopen' ? activeEditor : null;
  const refusedByWrite = decisionAction !== null && isActionRefused(decisionAction);
  const decisionBlocked = refusedByWrite || (followUpLoaded && (!item || !actionAllowed));

  useEffect(() => {
    onDecisionDirtyChange(decisionAction !== null && decisionDirty);
  }, [decisionAction, decisionDirty, onDecisionDirtyChange]);

  useEffect(() => () => onDecisionDirtyChange(false), [onDecisionDirtyChange]);

  function openEditor(next: 'finding' | DecisionAction) {
    setWriteNotice(null);
    setDecisionDirty(false);
    if (next === 'finding') setFindingKey((key) => key + 1);
    setEditor(next);
  }

  function closeEditor() {
    setEditor(null);
    setDecisionDirty(false);
    setWriteNotice(null);
  }

  function closeDetail() {
    closeEditor();
    onClose();
  }

  const body = (
    <>
      {item && (
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          <h2 className="text-base font-semibold text-text-primary">후속 조치 필요</h2>
          <section className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-text-muted">
              저조 판정 근거
            </h3>
            <ul className="space-y-1 text-sm leading-relaxed text-text-primary">
              {item.low_answers.map((answer) => (
                <li key={answer.question_id}>
                  {answer.question_label} {answer.value} / {answer.rating_max} (하위 구간)
                </li>
              ))}
            </ul>
          </section>
          {responseExcerpts.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-text-muted">
                승인된 발췌
              </h3>
              <ul className="space-y-2">
                {responseExcerpts.map((excerpt) => (
                  <li
                    className={[
                      'rounded border border-border-subtle bg-surface-card px-3 py-2',
                      'text-sm leading-relaxed text-text-secondary',
                    ].join(' ')}
                    key={excerpt.id}
                  >
                    “{excerpt.text}”
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-text-muted">현재 상태</h3>
            <p className="text-sm text-text-primary">{currentStateText(item)}</p>
            {item.decision && (
              <p className="text-sm text-text-secondary">
                {item.decision.state === 'no_follow_up' ? '후속 없음 결정 사유' : '다시 열기 사유'}:{' '}
                {item.decision.reason}
              </p>
            )}
          </section>
        </div>
      )}
      {item && (
        <footer className="flex flex-wrap gap-2 border-t border-border-subtle p-4">
          {actions.map((action) => {
            if (action.availability === 'blocked_requestable') {
              return action.requestable_permission ? (
                <RequestAccessButton
                  capability={action.requestable_permission.permission}
                  key={action.id}
                  managedSystemId={action.requestable_permission.managed_system_id}
                  returnRouteIntent={here}
                />
              ) : (
                <div className="space-y-1" key={action.id}>
                  <Button disabled type="button" variant="secondary">
                    권한 요청
                  </Button>
                  <p className="text-sm text-text-muted">
                    접근 정보를 확인할 수 없어 요청을 제출할 수 없습니다.
                  </p>
                </div>
              );
            }
            if (action.id === 'create_finding') {
              return (
                <div className="space-y-1" key={action.id}>
                  <Button
                    disabled={excerptsUnavailable || writePending || findingPending}
                    onClick={() => openEditor('finding')}
                    type="button"
                    variant="primary"
                  >
                    Finding 생성
                  </Button>
                  {excerptsUnavailable && (
                    <p className="text-sm text-text-muted">
                      접근 가능한 응답에 승인된 발췌가 없습니다.
                    </p>
                  )}
                </div>
              );
            }
            if (action.id === 'mark_no_follow_up') {
              return (
                <Button
                  disabled={writePending}
                  key={action.id}
                  onClick={() => openEditor('mark')}
                  type="button"
                  variant="secondary"
                >
                  후속 조치 없음…
                </Button>
              );
            }
            return (
              <Button
                disabled={writePending}
                key={action.id}
                onClick={() => openEditor('reopen')}
                type="button"
                variant="secondary"
              >
                다시 열기…
              </Button>
            );
          })}
        </footer>
      )}
      {!decisionAction && readFailure}
      {!activeEditor && writeNotice && <FollowUpWriteNotice message={writeNotice} />}
      {activeEditor === 'finding' && (
        <div className="p-4">
          <CreateFindingDraftPanel
            errorMessage={writeNotice}
            groups={[responseExcerpts]}
            startWrite={startWrite}
            key={findingKey}
            onClose={closeEditor}
            onCreated={(finding) => {
              notify({ tone: 'success', message: `Finding 생성 완료: ${finding.display_id}` });
              closeDetail();
            }}
            onError={setWriteNotice}
            followUpMutationKey={findingKeyForResponse}
            readUnavailable={!item || excerptsUnavailable || !actionAllowed}
            responsePending={findingPending}
            scopedResponseId={responseId}
            surveyId={survey.id}
          />
        </div>
      )}
      {decisionAction && (
        <FollowUpDecisionEditor
          action={decisionAction}
          blocked={decisionBlocked}
          startWrite={startWrite}
          key={decisionAction}
          notice={writeNotice}
          onCancel={closeEditor}
          onDirtyChange={setDecisionDirty}
          onSuccess={closeDetail}
          onTerminalRefusal={() => onDecisionTerminalRefusal(decisionAction)}
          readFailure={readFailure}
          responseId={item?.response_id}
          setNotice={setWriteNotice}
          surveyId={survey.id}
        />
      )}
    </>
  );

  return renderDetail({
    title: item ? `응답 #${displayResponseNumber(item.response_number)}` : '후속 검토',
    body,
    requestClose: closeDetail,
  });
}

function FollowUpDecisionEditor({
  action,
  blocked,
  startWrite,
  notice,
  onCancel,
  onDirtyChange,
  onSuccess,
  onTerminalRefusal,
  readFailure,
  responseId,
  setNotice,
  surveyId,
}: {
  action: DecisionAction;
  blocked: boolean;
  startWrite: StartSurveyWrite;
  notice: string | null;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSuccess: () => void;
  onTerminalRefusal: () => void;
  readFailure: ReactNode;
  responseId: string | undefined;
  setNotice: (notice: string | null) => void;
  surveyId: string;
}) {
  const { notify } = useHostNotice();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const attempt = useSurveyEditorAttempt(startWrite);
  const mark = useMarkOutcomeFollowUpNoAction(surveyId);
  const reopen = useReopenOutcomeFollowUp(surveyId);

  async function submit() {
    const trimmedReason = reason.trim();
    if (blocked || !responseId || trimmedReason.length === 0 || trimmedReason.length > 2000) return;
    const write = attempt.start({ reason: trimmedReason });
    if (!write) return;
    setNotice(null);
    try {
      const request = { responseId, reason: trimmedReason, idempotencyKey: write.key };
      if (action === 'mark') await mark.mutateAsync(request);
      else await reopen.mutateAsync(request);
      write.finish(false, () => {
        notify({
          tone: 'success',
          message: action === 'mark' ? '후속 조치 없음으로 기록했습니다.' : '후속 조치를 다시 열었습니다.',
        });
        surface.markSaved();
        onSuccess();
      });
    } catch (error) {
      const conflict = error instanceof ApiError && error.status === 409;
      const keyConflict = isSurveyWriteKeyConflict(error);
      const terminalRefusal = isTerminalDecisionRefusal(error);
      write.finish(!keyConflict && !terminalRefusal, () => {
        if (terminalRefusal) onTerminalRefusal();
        if (keyConflict) {
          setNotice(SURVEY_RESULTS_COPY.writeKeyExpired);
        } else if (conflict && error.detail?.failure_code === 'action_no_longer_available') {
          setNotice('이 응답은 더 이상 후속 조치 대상이 아닙니다.');
        } else if (conflict && error.detail?.failure_code === 'recovery_item_resolved') {
          setNotice('이미 처리된 응답입니다.');
        } else {
          setNotice(error instanceof ApiError ? errorMapper(error.envelope).message : '요청을 처리하지 못했습니다.');
        }
      });
      if (conflict || terminalRefusal) await invalidateOutcomeFollowUpAfterConflict(queryClient, surveyId);
    }
  }

  const surface = useFormSurface({ values: null, dirty: reason.trim() !== '', modal: true, onClose: onCancel, onSubmit: () => undefined });
  const displayNotice = notice ?? (!attempt.pending && blocked ? '이 응답은 더 이상 후속 조치 대상이 아닙니다.' : null);

  return (
    <>
      <DecisionReasonDialog
        action={action}
        blocked={blocked}
        notice={displayNotice}
        onClose={() => surface.requestExit()}
        onSubmit={() => void submit()}
        pending={attempt.pending}
        readFailure={readFailure}
        reason={reason}
        setReason={(value) => {
          if (!attempt.pending) {
            setReason(value);
            onDirtyChange(value.trim() !== '');
          }
        }}
      />
      {surface.confirmation}
    </>
  );
}

function EmptyReviewPage({
  survey,
  title,
  body,
  followUpRead,
  notice,
}: {
  survey: Survey;
  title: string;
  body: string;
  followUpRead?: OutcomeFollowUpReadDto | null | undefined;
  notice?: string | null;
}) {
  const { canLink } = useHostSeam();
  const resultsHref = `/surveys/${survey.id}/results`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SurveyResultHeader activeTab="follow-up" followUpRead={followUpRead} survey={survey} />
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col items-center justify-center p-6">
        <EmptyState body={body} title={title} />
        {canLink(resultsHref) && (
          <HostLink
            className="mt-3 text-sm font-medium text-accent-primary underline-offset-2 hover:underline"
            to={resultsHref}
          >
            결과로 돌아가기
          </HostLink>
        )}
      </div>
      {notice && <FollowUpWriteNotice message={notice} />}
    </div>
  );
}

function FollowUpWriteNotice({ message }: { message: string }) {
  return (
    <p
      className="mb-3 rounded-md border border-accent-danger/30 bg-surface-card p-3 text-sm text-text-danger"
      data-testid="follow-up-decision-notice"
      role="alert"
    >
      {message}
    </p>
  );
}

export function SurveyFollowUpUnavailable({ survey }: { survey: Survey }) {
  return (
    <EmptyReviewPage
      body={NOT_CLASSIFIABLE_BODY}
      survey={survey}
      title="후속 검토를 사용할 수 없습니다."
    />
  );
}

export function OutcomeFollowUpReview({
  survey,
  actorId,
  followUpRead,
  results,
  readFailure,
  selection,
  renderDetail,
}: {
  survey: Survey;
  actorId?: string | undefined;
  followUpRead: OutcomeFollowUpReadDto | null;
  results: SurveyResultDto | null;
  readFailure?: ReactNode;
  /** Controlled mode (the platform page key): nothing auto-selects, every change goes through `onSelect`. */
  selection?: OutcomeFollowUpSelection | undefined;
  renderDetail?: ((parts: ClosableDetailParts) => ReactNode) | undefined;
}) {
  const controlled = selection !== undefined;
  const queryClient = useQueryClient();
  const cachedRead = readOutcomeQuerySnapshot(queryClient, survey.id, followUpRead);
  const [refusedWrites, setRefusedWrites] = useState<Record<string, RefusedDecisionWrite>>({});
  // The cache can be one read ahead of the screen. The older read still shown says nothing about what came after a refusal.
  const activeRefusedWrites =
    followUpRead && followUpRead === cachedRead.followUpRead
      ? pruneAllowedRefusedWrites(refusedWrites, followUpRead, cachedRead.readUpdateCount)
      : refusedWrites;
  if (activeRefusedWrites !== refusedWrites) setRefusedWrites(activeRefusedWrites);
  const [hasRead, setHasRead] = useState(false);
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  if (followUpRead && !hasRead) {
    setHasRead(true);
    if (!controlled && followUpRead.personal_access) {
      setLocalSelectedId(followUpRead.items.find((item) => item.resolution === 'open')?.response_id ?? null);
    }
  }
  const selectedResponseId = controlled ? selection.selectedId : localSelectedId;
  const { startWrite, writePending } = useSurveyWritePending(
    selectedResponseId,
    followUpRead !== null && (!followUpRead.personal_access || !followUpRead.classifiable),
  );
  const onSelect = selection?.onSelect;
  const setSelectedResponseId = (id: string | null) => {
    if (onSelect) onSelect(id);
    else setLocalSelectedId(id);
  };
  // A deep-linked selection opens on its own filter; otherwise the default is the open list.
  const [activeFilter, setActiveFilter] = useState<ResolutionFilter>(
    (followUpRead?.personal_access
      ? followUpRead.items.find((item) => item.response_id === selectedResponseId)?.resolution
      : undefined) ?? 'open',
  );
  const [notice, setNotice] = useState<{ responseId: string; message: string } | null>(null);
  const noticeApplies = !selectedResponseId || notice?.responseId === selectedResponseId;
  const writeNotice = noticeApplies ? notice?.message ?? null : null;
  const canValidateSelection = followUpRead?.personal_access === true && followUpRead.classifiable;
  if (notice && (!noticeApplies || followUpRead?.personal_access === false)) setNotice(null);
  const allItems = canValidateSelection ? followUpRead.items : [];
  // The addressed response determines its filter when a valid list is available, including after access returns.
  const addressedItem = controlled
    ? allItems.find((item) => item.response_id === selectedResponseId)
    : undefined;
  const [seenAddress, setSeenAddress] = useState({ id: addressedItem?.response_id, filter: addressedItem?.resolution });
  if (seenAddress.id !== addressedItem?.response_id || seenAddress.filter !== addressedItem?.resolution) {
    setSeenAddress({ id: addressedItem?.response_id, filter: addressedItem?.resolution });
    if (addressedItem) setActiveFilter(addressedItem.resolution);
  }
  const visibleItems = allItems.filter((item) => item.resolution === activeFilter);
  const selectionMissing = controlled
    ? !addressedItem
    : !visibleItems.some((item) => item.response_id === selectedResponseId);

  const [dirtyDecisionResponseId, setDirtyDecisionResponseId] = useState<string | null>(null);
  const hasDirtyDecision = selectedResponseId !== null && dirtyDecisionResponseId === selectedResponseId;
  const keepDetail = writePending || hasDirtyDecision;

  useEffect(() => {
    if (!keepDetail && followUpRead && selectedResponseId && selectionMissing && (canValidateSelection || !onSelect)) {
      if (onSelect) onSelect(null);
      else setLocalSelectedId(null);
    }
  }, [canValidateSelection, followUpRead, keepDetail, onSelect, selectedResponseId, selectionMissing]);

  const selectedItem = selectedResponseId
    ? (keepDetail ? allItems : visibleItems).find((item) => item.response_id === selectedResponseId)
    : undefined;

  // Keep the selection during an ordinary error, its own write, or an unsent decision reason. The item always comes from the current list.
  const [validatedSelection, setValidatedSelection] = useState<string | null>(null);
  const retainedSelection = validatedSelection === selectedResponseId ? validatedSelection : null;
  const detailId = keepDetail || !followUpRead ? retainedSelection : selectedItem?.response_id ?? null;
  if (detailId !== validatedSelection) setValidatedSelection(detailId);
  const handleDecisionDirtyChange = useCallback((dirty: boolean) => {
    setDirtyDecisionResponseId((current) => (dirty ? detailId : current === detailId ? null : current));
  }, [detailId]);

  if (followUpRead && !followUpRead.personal_access) {
    return (
      <EmptyReviewPage
        body="개인 응답 열람 권한이 있어야 응답별로 검토할 수 있습니다."
        followUpRead={followUpRead}
        survey={survey}
        title="개인 응답 열람 권한이 필요합니다."
      />
    );
  }
  if (followUpRead && !followUpRead.classifiable) {
    return (
      <EmptyReviewPage
        body={NOT_CLASSIFIABLE_BODY}
        followUpRead={followUpRead}
        notice={writeNotice}
        survey={survey}
        title="후속 검토를 사용할 수 없습니다."
      />
    );
  }

  function selectFilter(nextFilter: ResolutionFilter) {
    setActiveFilter(nextFilter);
    // Controlled (bridge): a filter switch clears the selection, nothing auto-selects.
    setSelectedResponseId(
      controlled
        ? null
        : (allItems.find((item) => item.resolution === nextFilter)?.response_id ?? null),
    );
  }

  const detail = (frame: (parts: ClosableDetailParts) => ReactNode) =>
    detailId ? (
      <OutcomeFollowUpDetail
        actorId={actorId}
        writeNotice={writeNotice}
        startWrite={startWrite}
        item={selectedItem}
        followUpLoaded={followUpRead !== null}
        key={detailId}
        onClose={() => setSelectedResponseId(null)}
        onDecisionDirtyChange={handleDecisionDirtyChange}
        onDecisionTerminalRefusal={(action) => {
          const snapshot = readOutcomeQuerySnapshot(queryClient, survey.id, followUpRead);
          const key = refusalKey(detailId, action);
          setRefusedWrites((current) => ({
            ...current,
            [key]: { responseId: detailId, action, ...snapshot },
          }));
        }}
        isActionRefused={(action) => Boolean(activeRefusedWrites[refusalKey(detailId, action)])}
        readFailure={followUpRead ? null : readFailure}
        renderDetail={frame}
        responseId={detailId}
        setWriteNotice={(message) => setNotice(message === null ? null : { responseId: detailId, message })}
        results={results}
        survey={survey}
        writePending={writePending}
      />
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="survey-follow-up-review">
      <SurveyResultHeader activeTab="follow-up" followUpRead={followUpRead} survey={survey} />
      <ListShell
        className="flex-1"
        list={followUpRead ? (
          <div className="min-h-full">
            {visibleItems.map((item) => (
              <button
                aria-pressed={selectedResponseId === item.response_id}
                className={[
                  'grid w-full grid-cols-[96px_minmax(0,1fr)_110px_110px] items-center gap-3',
                  'border-b border-border-subtle',
                  'px-5 py-3 text-left text-sm hover:bg-surface-card',
                  'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring',
                  selectedResponseId === item.response_id
                    ? 'border-l-2 border-l-border-selected bg-surface-card'
                    : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-testid={`follow-up-row-${item.response_number}`}
                key={item.response_id}
                onClick={() => {
                  setNotice(null);
                  setSelectedResponseId(item.response_id);
                }}
                type="button"
              >
                <span className="font-mono text-text-secondary">
                  응답 #{displayResponseNumber(item.response_number)}
                </span>
                <span className="truncate text-text-primary">{lowAnswerSummary(item)}</span>
                {/* #750: open rows use the AA amber pair because their default background is canvas. */}
                <span
                  className={
                    item.resolution === 'open' ? 'text-text-warning-label' : 'text-text-secondary'
                  }
                >
                  {resolutionLabel(item)}
                </span>
                <span className="text-text-muted"><FeatureTimestamp at={item.submitted_at} notation="list" /> 제출</span>
              </button>
            ))}
            {visibleItems.length === 0 && (
              <EmptyState
                {...(activeFilter === 'open' ? { body: '현재 검토할 후속 조치가 없습니다.' } : {})}
                className="px-4"
                size="sm"
                title={
                  allItems.length === 0
                    ? '저조한 응답이 없습니다.'
                    : `${FILTER_LABELS[activeFilter]} 항목이 없습니다.`
                }
              />
            )}
          </div>
        ) : !detailId && readFailure}
        tabs={followUpRead && (
          <div className="flex w-full items-center gap-2 overflow-x-auto">
            {(['open', 'finding', 'no_follow_up'] as const).map((filter) => {
              const count = allItems.filter((item) => item.resolution === filter).length;
              const selected = activeFilter === filter;
              return (
                <button
                  aria-pressed={selected}
                  className={[
                    'inline-flex h-8 shrink-0 items-center rounded-full px-3 text-xs font-medium',
                    selected
                      ? 'bg-accent-primary/10 text-accent-primary-label'
                      : [
                          'border border-border-subtle text-text-muted',
                          'hover:bg-surface-raised hover:text-text-primary',
                        ].join(' '),
                  ].join(' ')}
                  key={filter}
                  onClick={() => {
                    setNotice(null);
                    selectFilter(filter);
                  }}
                  type="button"
                >
                  {FILTER_LABELS[filter]} {count}
                </button>
              );
            })}
            <span className="ml-auto hidden whitespace-nowrap text-xs text-text-muted lg:inline">
              저조 = {SURVEY_QUESTION_KIND_LABELS.rating} 문항 하위 구간 · 마감 · 공개 기준 이상
              응답
            </span>
          </div>
        )}
        detailPanel={!renderDetail ? detail(renderStandaloneAside) : null}
      />
      {/* A host that frames the parts itself (the bridge drawer) gets them in place, not through the standalone detail slot. */}
      {renderDetail ? detail(renderDetail) : null}
      {!detailId && writeNotice && <FollowUpWriteNotice message={writeNotice} />}
    </div>
  );
}
