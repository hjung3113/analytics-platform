import { useActionOutcome } from '@ap/components';
import { formatNumber, isUuid, personFallbackLabel, type Text } from '@ap/contracts';
import {
  formatModelLabel, formText, isClosedProjectStage, projectText, sharedText, writeErrorText, ProjectRegistrationFields, ReadView, WriteError, HeldRegion, evaluateSubject, proveRead, useSubject,
  type Model, type ProtectedPresentation, type ReadState, type SubjectHandle, type ProjectOwnerInput, type ProjectRegistrationInput, type WriteResult,
} from '@ap/feature-screens/operator-screens/log-lifecycle';
import { PlatformLink, useI18n, usePlatform, useSessionDraft, useUnsavedGuard } from '@ap/kernel';
import { Button, FieldList, FieldRow, FormLayout, Stepper, TransientOverlayScope, useImeEnterGuard, useValidatedSubmit, isFocusUnclaimed } from '@ap/ui';
import { useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { PROJECT_MANAGE, ROUND_MANAGE } from '../endpoints';
import { protectedLifecycleApi } from './lifecycleApi';
import { ProjectSoftwarePicker } from './ProjectSoftwarePicker';
import { FileRefusals, RegistrationAttachments, useRegistrationBatch } from './RegistrationAttachments';
import { registrationText as text } from './registration.messages';
import { registrationModel, registrationWrites, useRegistrationStart } from './useRegistrationStart';

const stepLabels = { model: text.modelStep, logs: text.logStep, review: text.startStep } as const;
type Stage = keyof typeof stepLabels;
const steps = Object.keys(stepLabels) as Stage[];
const ATTACH_STEP_INDEX = registrationWrites.findIndex(({ id }) => id === 'attach');
type Draft = { form: Omit<ProjectRegistrationInput, 'kind'> & { kind: string | null }; documents: string[]; logs: string[] };
const emptyDraft: Draft = { form: { kind: null, owner: null, software: null, targetDate: '' }, documents: [], logs: [] };
const errorFields = { owner: 'ownerActorId', software: 'softwareId', targetDate: 'targetDate', kind: undefined } as const;
const sameInput = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

type ModelRead = ReadState<{ rows: Model[] }>;

export function RegistrationPage({ ui, modelId, draftScope, projectOwner }: {
  ui: ProtectedPresentation; modelId: string; draftScope: string | null; projectOwner: ProjectOwnerInput | undefined;
}) {
  const { tx } = useI18n();
  const query = protectedLifecycleApi.useRead<{ rows: Model[] }>('models', {
    includeClosedProjects: true, pageSize: 1, filters: [{ id: 'id', op: 'in', value: [modelId] }],
  }, true, 'registration-model');
  const subject = evaluateSubject(modelId, proveRead(query, data => registrationModel(data, modelId)));
  const [wizard, setWizard] = useState<{ generation: number; initial: Draft; lost: boolean } | null>(null);
  if (subject.value && (!wizard || wizard.lost)) {
    const form = { ...emptyDraft.form, owner: projectOwner?.initialOptions[0] ?? null };
    setWizard({ generation: (wizard?.generation ?? -1) + 1, initial: { ...emptyDraft, form }, lost: false });
  } else if (subject.isLost && wizard && !wizard.lost) {
    setWizard({ ...wizard, lost: true });
  }
  const draftKey = JSON.stringify(['registration', draftScope, modelId]);
  const [draft, setDraft, { discard }] = useSessionDraft(draftKey, wizard?.initial ?? emptyDraft, {
    ready: wizard !== null, isEqual: sameInput,
  });
  const outcome = <ReadView query={query} empty={tx(text.modelMissing)}>{() =>
    <p role="status">{tx(text.modelMissing)}</p>}</ReadView>;
  return ui.page({ title: tx(text.title), children: <>
    {(!wizard || subject.isLost) && outcome}
    {wizard && <Wizard key={wizard.generation} ui={ui} modelId={modelId} initial={wizard.initial} draft={draft} setDraft={setDraft} discard={discard} subject={subject}
      modelRead={query} modelOutcome={outcome} projectOwner={projectOwner} />}
  </> });
}

function Wizard({ ui, modelId, initial, draft, setDraft, discard, subject, modelRead, modelOutcome, projectOwner }: {
  ui: ProtectedPresentation; modelId: string; initial: Draft; draft: Draft; setDraft: Dispatch<SetStateAction<Draft>>; discard(): void; subject: SubjectHandle<Model>; modelRead: ModelRead;
  modelOutcome: React.ReactNode; projectOwner: ProjectOwnerInput | undefined;
}) {
  const { lang, tx } = useI18n();
  const { can, setPage, linkTo, navigate } = usePlatform();
  const releaseGuard = useUnsavedGuard(!sameInput(draft, initial), { leaves: 'address', onDiscard: discard });
  const [stage, setStage] = useState<Stage>('model');
  const [dateValid, setDateValid] = useState(true);
  const [logWaitingReason, setLogWaitingReason] = useState<string>();
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const previousStage = useRef(stage);
  useLayoutEffect(() => {
    if (previousStage.current === stage) return;
    previousStage.current = stage;
    const heading = stepHeading.current;
    if (!heading) return;
    const { activeElement: active } = heading.ownerDocument;
    if (active?.isConnected && !isFocusUnclaimed(heading.ownerDocument) && !active.matches(':disabled') && !active.closest('[hidden]')) return;
    heading.focus();
  }, [stage]);
  const reasonId = useId();
  const ime = useImeEnterGuard();
  const outcome = useActionOutcome();
  const { send: withModel } = useSubject(subject);
  const canManageRound = can(ROUND_MANAGE);
  const documents = useRegistrationBatch(draft.documents, ids => setDraft(value => ({ ...value, documents: ids })), 'documents', withModel, canManageRound);
  const logs = useRegistrationBatch(draft.logs, ids => setDraft(value => ({ ...value, logs: ids })), 'logs', withModel, canManageRound);
  const { state, start, proof, proofNotice, frozenKind } = useRegistrationStart(modelId, modelRead, subject);
  useLayoutEffect(() => { if (subject.isLost) discard(); }, [subject.isLost, discard]);
  const model = subject.value;
  const suspended = !subject.isHeld;
  const { cursor } = state;
  const failure = state.status === 'failed' ? state.result : null;
  const openProject = model?.project && !isClosedProjectStage(model.project.stage) ? model.project : null;
  const existing = !suspended && cursor.next === 'create' && (
    failure?.fieldErrors.some(field => field.code === 'open_project_exists') ||
    (state.status === 'idle' && openProject !== null)
  );
  const stageChanged = !suspended && cursor.next === 'open' && failure?.fieldErrors.some(field => field.code === 'project_stage_changed');
  const running = state.status === 'running';
  const locked = running || failure?.outcome === 'unknown';
  const fieldsLocked = suspended || locked || cursor.next !== 'create';
  const retired = state.status === 'retired';
  const activeWrites = registrationWrites.filter(({ id }) => id === 'create' || (id === 'attach' ? draft.documents.length : draft.logs.length));
  const writeIndex = registrationWrites.findIndex(({ id }) => id === cursor.next);
  const denied = activeWrites.find(write => !can(write.permission));
  const reason = denied && tx(denied.permission === PROJECT_MANAGE ? projectText.projectPermission : projectText.roundPermission);
  const uploadReason = canManageRound ? undefined : tx(projectText.roundPermission);
  const workspace = (projectId: string) => linkTo('log-model-project', { params: { projectId } });
  const linkedProject = cursor.next === 'create' ? undefined : cursor.projectId;
  const readyLabel = draft.logs.length ? text.start : text.register;
  const startLabel = failure ? text.retry : readyLabel;
  const stageIndex = steps.indexOf(stage);
  const emptyLogReason = !draft.logs.length ? uploadReason ?? tx(text.chooseLogs) : undefined;
  const logNextReason = logs.inspectionReason ?? (logs.uploading ? logWaitingReason ?? tx(text.uploadingLogs) : emptyLogReason);
  const { owner, software, targetDate } = draft.form;
  // A saved string (including a legacy draft) is a chosen value. Only an unset kind follows Model proof.
  const defaultKind = model && (model.project ? 'redevelopment' : 'new');
  const kind = frozenKind ?? draft.form.kind ?? defaultKind;
  const startDisabled = !kind || !proof.isHeld || retired || (cursor.next === 'create' && model?.active === false) || !!reason || running || !!existing || stageChanged || (locked && !failure?.retry) || documents.blocked || logs.blocked;
  const completedWrites = activeWrites.filter(write => registrationWrites.indexOf(write) < writeIndex).map(write => write.id);

  const validation = useValidatedSubmit<{ ownerActorId: string; softwareId: string; targetDate: string }>({
    validate: values => ({
      ...(!values.ownerActorId ? { ownerActorId: tx(formText.ownerSelectionRequired) } : {}),
      ...(!dateValid ? { targetDate: tx(formText.targetDateInvalid) } : {}),
    }),
    onValid: () => {
      if (suspended) return;
      if (stage === 'model' && !documents.blocked) setStage('logs');
      if (stage === 'logs' && !logs.blocked) logs.validate(() => setStage(current => current === 'logs' ? 'review' : current));
    },
  });

  function onFailure(step: typeof cursor.next, result: WriteResult) {
    if (step !== 'create') return;
    if (result.fieldErrors.some(field => field.code === 'open_project_exists')) { modelRead.retry(); return; }
    const errors = Object.fromEntries(result.fieldErrors.flatMap(({ path, code }) => {
      const [field] = path;
      if (!field || path.length !== 1 || !Object.values(errorFields).some(key => key === field)) return [];
      return [[field, tx(writeErrorText.reasons[code] ?? writeErrorText.defaultReason)]];
    }));
    if (Object.keys(errors).length) {
      setStage('model');
      validation.setServerErrors(errors);
    }
  }

  function submit() {
    if (startDisabled || !kind) return;
    void start({ modelId, fields: { ...draft.form, kind }, documents: draft.documents, logs: draft.logs }, projectId => {
      discard();
      releaseGuard();
      outcome.report({ ok: true, value: projectId }, { success: tx(draft.logs.length ? text.queued : text.saved), onError: () => {} });
      navigate(workspace(projectId), { focus: 'page' });
    }, onFailure);
  }

  const attaching = cursor.next === 'attach';
  const batch = attaching ? documents : logs;
  const selectedIds = attaching ? draft.documents : draft.logs;
  const fileErrors: { index: number; code: string }[] = [];
  const otherErrors: WriteResult['fieldErrors'][number][] = [];
  if (state.status === 'failed') {
    for (const field of state.result.fieldErrors) {
      const fieldIndex = field.path.indexOf('attachmentIds');
      const position = field.path[fieldIndex + 1];
      if (fieldIndex < 0 || !position || !/^\d+$/.test(position)) {
        otherErrors.push(field);
        continue;
      }
      const id = state.submittedAttachmentIds[Number(position)];
      const index = id === undefined ? -1 : selectedIds.indexOf(id);
      if (index >= 0) fileErrors.push({ index, code: field.code });
    }
  }

  if (subject.isLost) return null;
  const modelBanner = <HeldRegion ui={ui} subject={subject} outcome={modelOutcome}>
    {value => <p className="t-body">{formatModelLabel(value.code, value.name)}</p>}
  </HeldRegion>;
  return <form noValidate className="break-keep" onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
    onSubmit={event => {
      if (stage === 'review') { event.preventDefault(); submit(); }
      else validation.handleSubmit({ ownerActorId: owner?.userId ?? '', softwareId: software?.id ?? '', targetDate })(event);
    }}>
    <FormLayout header={<Stepper steps={steps.map(id => ({ id, label: tx(stepLabels[id]) }))} current={stage}
      completed={steps.slice(0, stageIndex)} aria-label={tx(text.title)} completedLabel={tx(text.done)} />}
      actions={<>
        <Button type="button" variant="secondary" disabled={running} onClick={() => setPage({ register: null }, { focus: 'page' })}>{tx(text.cancel)}</Button>
        {stage !== 'model' && <Button type="button" variant="secondary" disabled={locked}
          onClick={() => setStage(stage === 'logs' ? 'model' : 'logs')}>{tx(text.back)}</Button>}
        {stage === 'logs' && !draft.logs.length && <Button type="button" variant="secondary" disabled={suspended || logs.blocked}
          onClick={() => setStage('review')}>{tx(text.skipLogs)}</Button>}
        <Button type="submit" variant="primary"
          aria-describedby={stage === 'review' || (stage === 'logs' && logNextReason) ? reasonId : undefined}
          disabled={suspended || { model: documents.blocked, logs: logs.blocked || !draft.logs.length, review: startDisabled }[stage]}>
          {tx(stage === 'review' ? startLabel : text.next)}
        </Button>
        {stage === 'logs' && <p id={reasonId} className="min-h-5 basis-full text-right t-caption text-text-secondary">
          {logNextReason}
        </p>}
      </>}>
      <h2 ref={stepHeading} tabIndex={-1} className="t-section-title">{tx(stepLabels[stage])}</h2>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{tx(stepLabels[stage])}</span>
      {stage === 'logs' && suspended && modelBanner}
      {existing && <>
        <p role="alert">{tx(text.existing)}</p>
        {openProject && isUuid(openProject.projectId) && <p className="t-body">
          <PlatformLink className="text-accent-primary underline" href={workspace(openProject.projectId)}>{tx(text.workspace)}</PlatformLink>
        </p>}
      </>}
      <div hidden={stage !== 'model'}><div className="grid gap-4">
        {stage === 'model' && modelBanner}
        <TransientOverlayScope active={!suspended}>
          <ProjectRegistrationFields modelId={modelId} value={{ ...draft.form, kind: kind ?? '' }} errors={validation.errors}
            locked={fieldsLocked} dateValid={dateValid} setDateValid={setDateValid}
            projectOwner={projectOwner} ProjectSoftwarePicker={ProjectSoftwarePicker} onChange={(key, value) => {
              if (fieldsLocked) return;
              withModel(() => {
                setDraft(old => ({ ...old, form: { ...old.form, [key]: value } }));
                const errorField = errorFields[key];
                if (errorField) validation.clearError(errorField);
              });
            }} />
        </TransientOverlayScope>
        <RegistrationAttachments kind="documents" ids={draft.documents} batch={documents} locked={suspended || locked || writeIndex > ATTACH_STEP_INDEX} reason={uploadReason} stepHeading={stepHeading} />
      </div></div>

      <div hidden={stage !== 'logs'}><div className="grid gap-4">
        <RegistrationAttachments kind="logs" ids={draft.logs} batch={logs} onWaitingReasonChange={setLogWaitingReason} locked={suspended || locked || cursor.next === 'request'} reason={uploadReason} stepHeading={stepHeading} />
      </div></div>
      {stage === 'review' && <>
        <FieldList>
          <FieldRow inset="none" label={tx(projectText.model)}>{modelBanner}</FieldRow>

          <FieldRow inset="none" label={tx(formText.projectKind)}>{kind && tx(kind === 'new' ? formText.kindNew : formText.kindRedevelopment)}</FieldRow>
          <FieldRow inset="none" label={tx(projectText.owner)}>{owner ? personFallbackLabel({ id: owner.userId, displayName: owner.displayName, unavailableText: tx(sharedText.unknownName) }) : tx(sharedText.unassigned)}</FieldRow>
          <FieldRow inset="none" label={tx(projectText.software)}>{software?.label ?? tx(sharedText.unassigned)}</FieldRow>
          <FieldRow inset="none" label={tx(formText.targetDate)}>{targetDate || tx(sharedText.unassigned)}</FieldRow>
          <FieldRow inset="none" label={tx(projectText.materials)}>{tx(text.count(formatNumber(draft.documents.length, lang)))}</FieldRow>
          <FieldRow inset="none" label={tx(projectText.receivedLogs)}>{tx(text.count(formatNumber(logs.count, lang)))}</FieldRow>
        </FieldList>
        <section className="grid gap-1">
          <h3 className="t-card-title">{tx(text.startTasks)}</h3>
          <div aria-live="polite">
            <Stepper aria-label={tx(text.startTasks)} current={state.status === 'idle' ? null : cursor.next}
              completed={completedWrites} completedLabel={tx(text.done)} steps={activeWrites.map(write => {
                const done = completedWrites.includes(write.id);
                let status: Text = done ? text.done : text.waiting;
                if (cursor.next === write.id && running) status = text.processing;
                if (cursor.next === write.id && failure) status = startDisabled ? text.failed : text.failedRetry;
                return { id: write.id, label: <>{tx(write.label)}<span aria-hidden={done || undefined}
                  className="block font-normal text-text-secondary">{tx(status)}</span></> };
              })} />
          </div>
        </section>
        {!!proofNotice && !suspended && <ReadView query={proofNotice as ReadState<unknown>}>{() =>
          <p role="status">{tx(sharedText.notFound)}</p>}</ReadView>}
        {retired && !proofNotice && !suspended && <p role="alert">{tx(sharedText.notFound)}</p>}
        {!suspended && fileErrors.length > 0 && <FileRefusals rows={fileErrors} label={batch.label} kind={attaching ? 'documents' : 'logs'} />}
        {stageChanged
          ? <p role="alert" className="text-sm text-text-danger-label">{tx(text.stageChanged)}</p>
          : !suspended && !existing && !fileErrors.length && <WriteError result={failure && { ...failure, fieldErrors: otherErrors }} />}
        {!suspended && proof.isHeld && failure && linkedProject && isUuid(linkedProject) && <p className="t-body">
          <PlatformLink className="text-accent-primary underline" href={workspace(linkedProject)}>{tx(text.workspace)}</PlatformLink>
          {' · '}{tx(text.continueInWorkspace)}
        </p>}
        <p id={reasonId} className="min-h-5 t-caption text-text-secondary">{reason}</p>
      </>}
    </FormLayout>
  </form>;
}
