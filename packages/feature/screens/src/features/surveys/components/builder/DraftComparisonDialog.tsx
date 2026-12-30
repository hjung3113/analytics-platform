import { RereadFailedNotice, type RereadFailure } from '../../../../components/RereadFailedNotice';
import {
  SURVEY_BUILDER_COPY,
  SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY,
} from '../../../../lib/copy/survey-builder';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@ap/ui';
import * as React from 'react';
import type { Survey, SurveyQuestion } from '../../types';
import { SurveyQuestionsPreview } from '../SurveyQuestionsPreview';
import { OutcomeTaskSummaryLine } from './OutcomeTaskSummaryLine';
import type { StoredTaskProjection } from './lib/draftState';

function TaskSummary({
  loading,
  error,
  hasTask,
  task,
}: {
  loading?: boolean;
  error?: string | undefined;
  hasTask: boolean;
  task: { display_id: string; title: string } | null;
}) {
  if (loading) return <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskLoading}</p>;
  if (error) return <p className="text-xs text-text-danger">{error}</p>;
  if (hasTask && task) {
    return (
      <p className="text-sm text-text-secondary">
        {task.display_id} · {task.title}
      </p>
    );
  }
  if (hasTask) return <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskHidden}</p>;
  return <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskUnlinked}</p>;
}

export function DraftComparisonDialog({
  open,
  storedSurvey,
  storedTask,
  mine,
  mineHasOutcomeTask,
  mineOutcomeTask,
  mineOutcomeTaskLoading,
  mineOutcomeTaskError,
  mineTaskUntouched = false,
  sendLocked,
  rereadFailure,
  returnFocusRef,
  onClose,
  onUseStored,
  onSaveMine,
}: {
  open: boolean;
  storedSurvey: Survey;
  storedTask: StoredTaskProjection;
  mine: { title: string; description: string; questions: SurveyQuestion[] };
  mineHasOutcomeTask: boolean;
  mineOutcomeTask: { display_id: string; title: string } | null;
  mineOutcomeTaskLoading: boolean;
  mineOutcomeTaskError: string | undefined;
  mineTaskUntouched?: boolean;
  sendLocked: boolean;
  rereadFailure?: RereadFailure;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onUseStored: () => void;
  onSaveMine: () => void;
}) {
  const contentRef = React.useRef<HTMLDivElement>(null);
  const openerRef = React.useRef<HTMLElement | null>(null);
  const useStoredDraftWarningId = React.useId();
  const storedQuestions = storedSurvey.questions ?? [];
  const storedDescription = storedSurvey.description ?? '';

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent
        ref={contentRef}
        tabIndex={-1}
        className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden"
        data-testid="survey-draft-comparison-dialog"
        onOpenAutoFocus={() => {
          const active = document.activeElement;
          openerRef.current = active instanceof HTMLElement ? active : null;
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current;
          openerRef.current = null;
          if (opener && !opener.isConnected) {
            event.preventDefault();
            returnFocusRef?.current?.focus();
          }
        }}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{SURVEY_BUILDER_COPY.compareTitle}</DialogTitle>
        </DialogHeader>
        {rereadFailure && (
          <div className="shrink-0">
            <RereadFailedNotice failure={rereadFailure} detailRef={contentRef} framed />
          </div>
        )}
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-4 overflow-y-auto">
          <section
            data-testid="comparison-stored-draft"
            className="space-y-3 rounded border border-border-subtle p-3"
          >
            <h3 className="text-xs font-semibold uppercase text-text-muted">
              {SURVEY_BUILDER_COPY.storedDraftHeading}
            </h3>
            <div>
              <p className="text-xs text-text-muted">제목</p>
              <p className="whitespace-pre-wrap text-sm font-medium">{storedSurvey.title}</p>
            </div>
            <div>
              <p className="text-xs text-text-muted">설명</p>
              <p className="whitespace-pre-wrap text-sm text-text-secondary">
                {storedDescription === '' ? '없음' : storedDescription}
              </p>
            </div>
            {storedSurvey.type === 'outcome' && (
              <div>
                <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskHeading}</p>
                {storedTask.kind === 'allowed' ? (
                  <OutcomeTaskSummaryLine label={`${storedTask.display_id} · ${storedTask.title}`} />
                ) : (
                  <TaskSummary hasTask={storedTask.kind !== 'none'} task={null} />
                )}
              </div>
            )}
            <div>
              <p className="mb-1 text-xs text-text-muted">질문 ({storedQuestions.length})</p>
              <SurveyQuestionsPreview
                questions={storedQuestions}
                className="flex flex-col gap-2 text-sm"
              />
            </div>
          </section>
          <section
            data-testid="comparison-mine-draft"
            className="space-y-3 rounded border border-border-subtle p-3"
          >
            <h3 className="text-xs font-semibold uppercase text-text-muted">
              {SURVEY_BUILDER_COPY.mineDraftHeading}
            </h3>
            <div>
              <p className="text-xs text-text-muted">제목</p>
              <p className="whitespace-pre-wrap text-sm font-medium">{mine.title}</p>
            </div>
            <div>
              <p className="text-xs text-text-muted">설명</p>
              <p className="whitespace-pre-wrap text-sm text-text-secondary">
                {mine.description === '' ? '없음' : mine.description}
              </p>
            </div>
            {storedSurvey.type === 'outcome' && (
              <div>
                <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskHeading}</p>
                {mineTaskUntouched ? (
                  <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskKept}</p>
                ) : (
                  <TaskSummary
                    loading={mineOutcomeTaskLoading}
                    error={mineOutcomeTaskError}
                    hasTask={mineHasOutcomeTask}
                    task={mineOutcomeTask}
                  />
                )}
              </div>
            )}
            <div>
              <p className="mb-1 text-xs text-text-muted">질문 ({mine.questions.length})</p>
              <SurveyQuestionsPreview
                questions={mine.questions}
                className="flex flex-col gap-2 text-sm"
              />
            </div>
          </section>
        </div>
        <DialogFooter spacing="compact" className="shrink-0 items-center">
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              취소
            </Button>
            <div className="flex items-center gap-2">
              <span id={useStoredDraftWarningId} className="text-xs text-text-muted">
                {SURVEY_BUILDER_COPY.useStoredDraftWarning}
              </span>
              <Button
                type="button"
                variant="secondary"
                aria-describedby={useStoredDraftWarningId}
                aria-disabled={sendLocked || undefined}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  if (!sendLocked) onUseStored();
                }}
              >
                {SURVEY_BUILDER_COPY.useStoredDraft}
              </Button>
            </div>
            <Button
              type="button"
              aria-disabled={sendLocked || undefined}
              className="aria-disabled:opacity-50"
              onClick={() => {
                if (!sendLocked) onSaveMine();
              }}
            >
              {SURVEY_BUILDER_COPY.saveMineDraft}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
