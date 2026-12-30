import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { SURVEY_QUESTION_KIND_LABELS, SURVEY_TYPE_LABELS } from '../../../../lib/copy/enum-labels';
import { SURVEY_BUILDER_COPY } from '../../../../lib/copy/survey-builder';
import { SURVEY_BUILDER_COPY as SURVEY_BUILDER_ERROR_COPY } from '../../../../lib/copy/surveys';
import { surveyQuestionKindSchema } from '@ap/feature-shared';
import { Button, Callout, DirtyConfirmation, Input, Textarea, WorkbenchShell, isFocusUnclaimed, useRowRemoval } from '@ap/ui';
import { ArrowLeft, Check, Megaphone, TriangleAlert } from 'lucide-react';
import { type ComponentProps, type RefObject, useEffect, useRef, useState } from 'react';
import type { QuestionKind } from '../../types';
import { ReadAgainButton, RereadFailedNotice, type RereadFailure } from '../../../../components/RereadFailedNotice';
import { SurveyManagedSystemPill } from '../SurveyManagedSystemPill';
import { SurveyStatusBadge, surveyStatusLabel } from '../SurveyStatusBadge';
import { SurveyStatusConfirmationDialog } from '../SurveyStatusConfirmationDialog';
import { DraftComparisonDialog } from './DraftComparisonDialog';
import { PreviewPane } from './PreviewPane';
import { QuestionEditor } from './QuestionEditor';
import { QuestionList } from './QuestionList';
import { SurveySettings } from './SurveySettings';
import { type BuilderSharedRead, useSurveyBuilderController } from './hooks/useSurveyBuilderController';

function FirstQuestionOnboarding({
  addButtonRef,
  disabled,
  onAdd,
}: {
  addButtonRef: RefObject<HTMLButtonElement | null>;
  disabled?: boolean;
  onAdd: (kind: QuestionKind) => void;
}) {
  return (
    <div className="flex min-h-full items-center justify-center px-6 py-8">
      <div className="w-full max-w-2xl text-center">
        <h2 className="text-base font-semibold text-text-primary">첫 질문을 추가하세요</h2>
        <p className="mt-2 text-sm text-text-muted">
          질문 유형을 고르면 바로 편집을 시작합니다. 나중에 유형을 바꾸거나 질문을 더 추가할 수
          있습니다.
        </p>
        <div className="mt-6 grid grid-cols-2 gap-3 text-left">
          {surveyQuestionKindSchema.options.map((kind, index) => {
            return (
              <button
                key={kind}
                ref={index === 0 ? addButtonRef : undefined}
                type="button"
                disabled={disabled}
                onClick={() => onAdd(kind)}
                className="rounded-md border border-border-subtle bg-surface-detail p-4 text-left hover:border-border-strong hover:bg-surface-row-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent-primary"
                data-testid={`survey-question-kind-${kind}`}
                data-question-kind={kind}
              >
                <span className="block text-sm font-medium text-text-primary">
                  {SURVEY_QUESTION_KIND_LABELS[kind]}
                </span>
                <span className="mt-1 block text-xs text-text-muted">
                  {SURVEY_BUILDER_COPY.firstQuestionHelp[kind]}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DraftToolbarButton(props: ComponentProps<typeof Button>) {
  const ref = useRef<HTMLButtonElement>(null);
  useFocusHandOver(ref);
  return <Button {...props} ref={ref} />;
}

export function SurveyBuilder({
  sharedRead,
  writeInFlight,
  canManage,
  gateState,
  failure: backgroundFailure,
  focusOnMount = false,
  managedSystemNamesById,
  onBack,
  onDirtyChange,
}: {
  sharedRead: BuilderSharedRead;
  writeInFlight?: boolean;
  canManage: boolean;
  gateState?: 'loading' | 'error' | 'absent';
  /** A read behind the open editor that failed in passing. */
  failure?: RereadFailure;
  /** Hand focus to the editor container on mount when recovering from an entry failure whose Retry button unmounted. */
  focusOnMount?: boolean;
  managedSystemNamesById?: ReadonlyMap<string, string> | undefined;
  onBack: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const {
    storedSurvey,
    storedTask,
    title,
    onTitleChange,
    description,
    onDescriptionChange,
    questions,
    selected,
    selectedId,
    select,
    editable,
    inputLocked,
    dirty,
    hasLeftoverEditOnNonDraft,
    discardLeftoverEdit,
    choiceOwed,
    comparing,
    openComparison,
    closeComparison,
    useStoredDraft,
    saveMineFromComparison,
    savedAt,
    isSaving,
    waitingSaveConfirm,
    isOpening,
    waitingOpenConfirm,
    sendLocked,
    checking,
    confirmationFailure,
    saveFailed,
    saveError,
    startError,
    startNotice,
    mineTaskUntouched,
    outcomeTaskId,
    outcomeTask,
    hasOutcomeTask,
    outcomeTaskUnread,
    outcomeTaskLoading,
    outcomeTaskError,
    outcomeTaskSelection,
    setOutcomeTask,
    clearOutcomeTask,
    preview,
    setPreview,
    launchOpen,
    closeLaunch,
    requestStart,
    confirmLaunch,
    requestBack,
    patch,
    add,
    remove,
    pendingRemoval,
    confirmRemoval,
    cancelRemoval,
    reorder,
    save,
  } = useSurveyBuilderController({
    sharedRead,
    writeInFlight,
    canManage,
    gateState,
    onBack,
    ...(onDirtyChange ? { onDirtyChange } : {}),
  });
  const failure = waitingSaveConfirm || waitingOpenConfirm || isSaving || isOpening
    ? confirmationFailure
    : backgroundFailure;
  const editorRef = useRef<HTMLElement>(null);
  const addQuestionRef = useRef<HTMLButtonElement>(null);
  const questionRemoval = useRowRemoval(addQuestionRef, storedSurvey.id);
  useEffect(() => {
    if (!focusOnMount) return;
    if (isFocusUnclaimed()) {
      editorRef.current?.focus();
    }
  }, [focusOnMount]);
  const showsText = editable || hasLeftoverEditOnNonDraft;
  const textLocked = inputLocked || !editable;
  const titleIsBlank = editable && title.trim().length === 0;
  const titleErrorId = 'survey-title-error';
  const [showValidationErrors, setShowValidationErrors] = useState(false);
  if (!dirty && showValidationErrors) {
    setShowValidationErrors(false);
  }

  const savedStatus = savedAt ? (
    <>
      저장 시각 <FeatureTimestamp at={savedAt.toISOString()} notation="summary" />
    </>
  ) : (
    '동기화됨'
  );

  const builderPage = (
    <main
      ref={editorRef}
      tabIndex={-1}
      className="flex h-full flex-col bg-surface-canvas outline-hidden"
      data-testid="survey-builder"
    >
      <header
        className="flex h-toolbar items-center gap-3 border-b border-border-subtle px-4"
        data-shell-header="toolbar"
        data-canvas-band=""
        data-testid="survey-builder-toolbar"
        data-toolbar-height="50"
      >
        <Button variant="secondary" size="sm" onClick={requestBack}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          뒤로
        </Button>
        <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border-subtle" />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {showsText ? (
            <>
              <Input
                aria-label="설문 제목"
                aria-invalid={titleIsBlank}
                {...(titleIsBlank ? { 'aria-describedby': titleErrorId } : {})}
                className={
                  // eslint-disable-next-line shadcn/no-restyle -- the editable survey title is styled as heading text inside the builder toolbar
                  'w-80 min-w-0 max-w-full border-transparent bg-transparent font-semibold'
                }
                readOnly={textLocked}
                value={title}
                onChange={(event) => onTitleChange(event.target.value)}
              />
              {titleIsBlank && (
                <span
                  id={titleErrorId}
                  role="alert"
                  className="whitespace-nowrap text-xs text-text-danger-label"
                >
                  {SURVEY_BUILDER_COPY.titleRequired}
                </span>
              )}
            </>
          ) : (
            <h1 className="min-w-0 truncate font-semibold">{title}</h1>
          )}
          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-text-muted">
            <SurveyStatusBadge status={storedSurvey.status} />
            <span className="inline-flex shrink-0 items-center rounded border border-border-default bg-surface-card px-1.5 py-0.5 text-text-secondary">
              {SURVEY_TYPE_LABELS[storedSurvey.type]}
            </span>
            <SurveyManagedSystemPill
              name={managedSystemNamesById?.get(storedSurvey.primary_managed_system_id)}
              resolved={managedSystemNamesById !== undefined}
            />
          </div>
        </div>
        {editable && (
          <>
            <span className="text-xs text-text-muted">
              {isSaving
                ? SURVEY_BUILDER_COPY.saving
                : waitingSaveConfirm
                  ? checking
                    ? SURVEY_BUILDER_COPY.checking
                    : null
                  : isOpening
                    ? SURVEY_BUILDER_COPY.starting
                    : waitingOpenConfirm
                      ? checking
                        ? SURVEY_BUILDER_COPY.checkingStart
                        : null
                      : checking
                        ? SURVEY_BUILDER_COPY.checking
                        : dirty
                          ? '저장되지 않은 변경 사항'
                          : savedStatus}
            </span>
            <DraftToolbarButton
              variant="secondary"
              size="sm"
              aria-disabled={!dirty || sendLocked || undefined}
              className="aria-disabled:opacity-50"
              onClick={() => {
                if (!dirty || sendLocked) return;
                setShowValidationErrors(true);
                save();
              }}
            >
              <Check className="h-4 w-4" />
              초안 저장
            </DraftToolbarButton>
          </>
        )}
        <PreviewPane
          survey={{ ...storedSurvey, title, description: description || null, questions }}
          open={preview}
          onOpenChange={setPreview}
        />
        {editable && (
          <>
            {questions.length === 0 && (
              <span id="survey-start-hint" className="text-xs text-text-muted">
                {SURVEY_BUILDER_COPY.addQuestionBeforeLaunch}
              </span>
            )}
            <DraftToolbarButton
              variant="default"
              size="sm"
              disabled={questions.length === 0}
              aria-disabled={sendLocked || undefined}
              className="aria-disabled:opacity-50"
              {...(questions.length === 0 ? { 'aria-describedby': 'survey-start-hint' } : {})}
              onClick={() => {
                if (questions.length === 0 || sendLocked) return;
                setShowValidationErrors(true);
                requestStart();
              }}
            >
              <Megaphone className="h-4 w-4" />
              설문 시작
            </DraftToolbarButton>
          </>
        )}
      </header>
      {failure && (
        <div className="shrink-0 border-b border-border-subtle px-4 py-2">
          {waitingOpenConfirm || waitingSaveConfirm ? (
            <div role="alert">
              <Callout
                tone="amber"
                icon={<TriangleAlert className="size-3.5" aria-hidden />}
                action={
                  <div className="-my-1.5 flex">
                    <ReadAgainButton
                      failure={failure}
                      {...(waitingOpenConfirm ? { label: SURVEY_BUILDER_COPY.checkAgain } : {})}
                      returnFocus={editorRef}
                    />
                  </div>
                }
              >
                <span key={failure.count} className="break-keep">
                  {waitingOpenConfirm
                    ? SURVEY_BUILDER_COPY.startConfirmFailed
                    : SURVEY_BUILDER_COPY.saveConfirmFailed}
                </span>
              </Callout>
            </div>
          ) : (
            <RereadFailedNotice failure={failure} detailRef={editorRef} framed />
          )}
        </div>
      )}
      {(choiceOwed || comparing) && (
        <div
          role="alert"
          data-testid="survey-builder-choice-notice"
          className="shrink-0 border-b border-border-subtle px-4 py-2"
        >
          <Callout
            tone="amber"
            icon={<TriangleAlert className="size-3.5" aria-hidden />}
            action={
              <div className="-my-1.5 flex">
                <Button type="button" variant="secondary" size="sm" aria-disabled={comparing || undefined} onClick={openComparison}>
                  {SURVEY_BUILDER_COPY.compareAndChoose}
                </Button>
              </div>
            }
          >
            <span className="break-keep">{SURVEY_BUILDER_COPY.draftChangedNotice}</span>
          </Callout>
        </div>
      )}
      {startNotice && (
        <div role="alert" className="shrink-0 border-b border-border-subtle px-4 py-2">
          <Callout tone="amber" icon={<TriangleAlert className="size-3.5" aria-hidden />}>
            <span className="break-keep">{startNotice}</span>
          </Callout>
        </div>
      )}
      {hasLeftoverEditOnNonDraft && (
        <div role="alert" className="shrink-0 border-b border-border-subtle px-4 py-2">
          <Callout
            tone="amber"
            icon={<TriangleAlert className="size-3.5" aria-hidden />}
            {...(!inputLocked
              ? {
                  action: (
                    <div className="-my-1.5 flex">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          discardLeftoverEdit();
                          editorRef.current?.focus();
                        }}
                      >
                        {SURVEY_BUILDER_COPY.viewStoredSurvey}
                      </Button>
                    </div>
                  ),
                }
              : {})}
          >
            <span className="break-keep">{SURVEY_BUILDER_ERROR_COPY.notDraft}</span>
          </Callout>
        </div>
      )}
      {showsText ? (
        <div className="border-b border-border-subtle px-4 py-3">
          <label className="block text-sm" htmlFor="survey-builder-description">
            설명 (선택)
            <Textarea
              id="survey-builder-description"
              aria-label="설명 (선택)"
              className="mt-1 min-h-20"
              readOnly={textLocked}
              value={description}
              onChange={(event) => onDescriptionChange(event.target.value)}
            />
          </label>
        </div>
      ) : (
        description.trim() !== '' && (
          <p className="border-b border-border-subtle px-4 py-3 text-sm text-text-secondary">
            {description}
          </p>
        )
      )}
      {!editable && (
        <div className="border-b border-border-subtle bg-surface-detail px-4 py-3 text-sm text-text-muted">
          {storedSurvey.status !== 'draft'
            ? `${surveyStatusLabel(storedSurvey.status)} 상태 — 질문 변경은 잠겨 있습니다.`
            : '설문 관리 권한이 없습니다.'}
        </div>
      )}
      {saveFailed && (
        <div role="alert" className="border-b border-border-subtle px-4 py-2 text-sm text-text-danger-label">
          {saveError}
        </div>
      )}
      {startError && (
        <div role="alert" className="border-b border-border-subtle px-4 py-2 text-sm text-text-danger-label">
          {startError}
        </div>
      )}
      <div
        className={`grid min-h-0 flex-1 ${questions.length === 0 && editable ? 'grid-cols-[minmax(0,1fr)_300px]' : 'grid-cols-[280px_minmax(0,1fr)_300px]'}`}
      >
        {questions.length === 0 ? (
          !editable && <div aria-hidden="true" className="border-r border-border-subtle" />
        ) : (
          <QuestionList
            addButtonRef={addQuestionRef}
            removalControl={questionRemoval.control}
            questions={questions}
            editable={editable}
            locked={inputLocked}
            selectedId={selectedId}
            onSelect={select}
            onRemove={remove}
            onAdd={() => add()}
            onReorder={reorder}
          />
        )}
        <section className="min-w-0 overflow-auto p-5">
          {selected ? (
            <QuestionEditor
              key={selected.id}
              question={selected}
              questions={questions}
              editable={editable}
              showsText={showsText}
              locked={textLocked}
              showValidationErrors={showValidationErrors}
              returnFocusRef={editorRef}
              onChange={patch}
            />
          ) : questions.length === 0 && editable ? (
            <FirstQuestionOnboarding addButtonRef={addQuestionRef} disabled={inputLocked} onAdd={add} />
          ) : questions.length === 0 ? (
            <p className="text-sm text-text-muted">질문이 없습니다.</p>
          ) : (
            <p className="text-sm text-text-muted">질문을 선택하거나 새로 추가하세요.</p>
          )}
        </section>
        <SurveySettings
          survey={storedSurvey}
          managedSystemName={managedSystemNamesById?.get(storedSurvey.primary_managed_system_id)}
          managedSystemResolved={managedSystemNamesById !== undefined}
          editable={editable}
          locked={inputLocked}
          outcomeTaskId={outcomeTaskId}
          outcomeTask={outcomeTask}
          hasOutcomeTask={hasOutcomeTask}
          outcomeTaskUnread={outcomeTaskUnread}
          outcomeTaskLoading={outcomeTaskLoading}
          outcomeTaskError={outcomeTaskError}
          outcomeTaskSelection={outcomeTaskSelection}
          onOutcomeTaskChange={setOutcomeTask}
          onOutcomeTaskClear={clearOutcomeTask}
        />
      </div>
      <DraftComparisonDialog
        open={comparing}
        storedSurvey={storedSurvey}
        storedTask={storedTask}
        mine={{ title, description, questions }}
        mineHasOutcomeTask={hasOutcomeTask}
        mineOutcomeTask={outcomeTask}
        mineOutcomeTaskLoading={outcomeTaskLoading}
        mineOutcomeTaskError={outcomeTaskError}
        mineTaskUntouched={mineTaskUntouched}
        sendLocked={sendLocked}
        {...(failure ? { rereadFailure: failure } : {})}
        returnFocusRef={editorRef}
        onClose={closeComparison}
        onUseStored={useStoredDraft}
        onSaveMine={() => {
          setShowValidationErrors(true);
          saveMineFromComparison();
        }}
      />
      <SurveyStatusConfirmationDialog
        open={launchOpen}
        target="open"
        isPending={false}
        confirmDisabled={sendLocked}
        error={null}
        {...(failure ? { rereadFailure: failure } : {})}
        onClose={closeLaunch}
        onConfirm={confirmLaunch}
      />
      {pendingRemoval && (
        <DirtyConfirmation
          ref={questionRemoval.confirmation(pendingRemoval.id)}
          open={true}
          title={SURVEY_BUILDER_COPY.deleteParentTitle}
          message={SURVEY_BUILDER_COPY.deleteParentWithBranches(pendingRemoval.childCount)}
          confirmLabel={SURVEY_BUILDER_COPY.deleteQuestion}
          cancelLabel={SURVEY_BUILDER_COPY.cancelDeleteQuestion}
          onConfirm={confirmRemoval}
          onCancel={cancelRemoval}
        />
      )}
    </main>
  );

  return <WorkbenchShell>{builderPage}</WorkbenchShell>;
}
