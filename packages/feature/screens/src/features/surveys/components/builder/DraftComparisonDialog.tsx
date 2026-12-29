import {
  SURVEY_BUILDER_COPY,
  SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY,
} from '../../../../lib/copy/survey-builder';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@ap/ui';
import type { Survey, SurveyQuestion } from '../../types';
import { SurveyQuestionsPreview } from '../SurveyQuestionsPreview';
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
  sendLocked,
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
  sendLocked: boolean;
  onClose: () => void;
  onUseStored: () => void;
  onSaveMine: () => void;
}) {
  const storedQuestions = storedSurvey.questions ?? [];
  const storedDescription = storedSurvey.description ?? '';
  const storedTaskSummary =
    storedTask.kind === 'allowed'
      ? { display_id: storedTask.display_id, title: storedTask.title }
      : null;

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent
        className="max-w-3xl"
        data-testid="survey-draft-comparison-dialog"
      >
        <DialogHeader>
          <DialogTitle>{SURVEY_BUILDER_COPY.compareTitle}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-4">
          <section
            data-testid="comparison-stored-draft"
            className="space-y-3 rounded border border-border-subtle p-3"
          >
            <h3 className="text-xs font-semibold uppercase text-text-muted">
              {SURVEY_BUILDER_COPY.storedDraftHeading}
            </h3>
            <div>
              <p className="text-xs text-text-muted">제목</p>
              <p className="text-sm font-medium">{storedSurvey.title}</p>
            </div>
            <div>
              <p className="text-xs text-text-muted">설명</p>
              <p className="text-sm text-text-secondary">
                {storedDescription.trim() || '없음'}
              </p>
            </div>
            {storedSurvey.type === 'outcome' && (
              <div>
                <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskHeading}</p>
                <TaskSummary
                  hasTask={storedTask.kind !== 'none'}
                  task={storedTaskSummary}
                />
              </div>
            )}
            <div>
              <p className="mb-1 text-xs text-text-muted">질문 ({storedQuestions.length})</p>
              <SurveyQuestionsPreview
                questions={storedQuestions}
                className="flex max-h-60 flex-col gap-2 overflow-y-auto text-sm"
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
              <p className="text-sm font-medium">{mine.title}</p>
            </div>
            <div>
              <p className="text-xs text-text-muted">설명</p>
              <p className="text-sm text-text-secondary">
                {mine.description.trim() || '없음'}
              </p>
            </div>
            {storedSurvey.type === 'outcome' && (
              <div>
                <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskHeading}</p>
                <TaskSummary
                  loading={mineOutcomeTaskLoading}
                  error={mineOutcomeTaskError}
                  hasTask={mineHasOutcomeTask}
                  task={mineOutcomeTask}
                />
              </div>
            )}
            <div>
              <p className="mb-1 text-xs text-text-muted">질문 ({mine.questions.length})</p>
              <SurveyQuestionsPreview
                questions={mine.questions}
                className="flex max-h-60 flex-col gap-2 overflow-y-auto text-sm"
              />
            </div>
          </section>
        </div>
        <DialogFooter spacing="compact" className="items-center justify-between">
          <span className="text-xs text-text-muted">
            {SURVEY_BUILDER_COPY.useStoredDraftWarning}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              취소
            </Button>
            <Button type="button" variant="secondary" onClick={onUseStored}>
              {SURVEY_BUILDER_COPY.useStoredDraft}
            </Button>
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
