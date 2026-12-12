import { useActionOutcome } from '@ap/components';
import { formatNumber, isUuid, type Text } from '@ap/contracts';
import {
  formText, isClosedProjectStage, projectText, sharedText, writeErrorText, ProjectRegistrationFields, ReadView, WriteError,
  type Model, type Presentation, type ProjectOwnerInput, type ProjectRegistrationInput, type WriteResult,
} from '@ap/feature-screens/operator-screens/log-lifecycle';
import { PlatformLink, useI18n, usePlatform, useSessionDraft, useUnsavedGuard } from '@ap/kernel';
import { Button, FieldList, FieldRow, FormLayout, Stepper, useImeEnterGuard, useValidatedSubmit } from '@ap/ui';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE } from '../endpoints';
import { lifecycleApi } from './lifecycleApi';
import { ProjectSoftwarePicker } from './ProjectSoftwarePicker';
import { FileRefusals, RegistrationAttachments, useRegistrationBatch } from './RegistrationAttachments';
import { registrationText as text } from './registration.messages';
import { registrationWrites, useRegistrationStart } from './useRegistrationStart';

const stepLabels = { model: text.modelStep, logs: text.logStep, review: text.startStep } as const;
type Stage = keyof typeof stepLabels;
const steps = Object.keys(stepLabels) as Stage[];
const ATTACH_STEP_INDEX = registrationWrites.findIndex(({ id }) => id === 'attach');
type Draft = { form: ProjectRegistrationInput; documents: string[]; logs: string[] };
const errorFields = { owner: 'ownerActorId', software: 'softwareId', targetDate: 'targetDate', kind: undefined } as const;
const sameInput = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

export function RegistrationPage({ ui, modelId, draftScope, projectOwner }: {
  ui: Presentation; modelId: string; draftScope: string | null; projectOwner: ProjectOwnerInput | undefined;
}) {
  const { tx } = useI18n();
  const query = lifecycleApi.useRead<{ rows: Model[] }>('models', {
    includeClosedProjects: true, pageSize: 1, filters: [{ id: 'id', op: 'in', value: [modelId] }],
  });
  return ui.page({ title: tx(text.title), children: <ReadView query={query} empty={tx(text.modelMissing)}>{data => {
    const model = data.rows.find(row => row.id === modelId);
    return model ? <Wizard model={model} draftKey={JSON.stringify(['registration', draftScope, modelId])} projectOwner={projectOwner} refreshModel={query.retry} />
      : <p role="status">{tx(text.modelMissing)}</p>;
  }}</ReadView> });
}

function Wizard({ model, draftKey, projectOwner, refreshModel }: {
  model: Model; draftKey: string; projectOwner: ProjectOwnerInput | undefined; refreshModel(): void;
}) {
  const { lang, tx } = useI18n();
  const { can, setPage, linkTo, navigate } = usePlatform();
  const [initial] = useState<Draft>(() => ({
    form: { kind: model.project ? 'redevelopment' : 'new', owner: projectOwner?.initialOptions[0] ?? null, software: null, targetDate: '' },
    documents: [], logs: [],
  }));
  const [draft, setDraft, { discard }] = useSessionDraft(draftKey, initial, { isEqual: sameInput });
  const releaseGuard = useUnsavedGuard(!sameInput(draft, initial), { leaves: 'address', onDiscard: discard });
  const [stage, setStage] = useState<Stage>('model');
  const [dateValid, setDateValid] = useState(true);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const previousStage = useRef(stage);
  useLayoutEffect(() => {
    if (previousStage.current === stage) return;
    previousStage.current = stage;
    const heading = stepHeading.current;
    if (!heading) return;
    const { activeElement: active, body } = heading.ownerDocument;
    if (active?.isConnected && active !== body && !active.matches(':disabled') && !active.closest('[hidden]')) return;
    heading.focus();
  }, [stage]);
  const reasonId = useId();
  const ime = useImeEnterGuard();
  const outcome = useActionOutcome();
  const documents = useRegistrationBatch(draft.documents, ids => setDraft(value => ({ ...value, documents: ids })), 'documents');
  const logs = useRegistrationBatch(draft.logs, ids => setDraft(value => ({ ...value, logs: ids })), 'logs');
  const { state, start } = useRegistrationStart();
  const { cursor } = state;
  const failure = state.status === 'failed' ? state.result : null;
  const existingRound = state.status === 'failed' ? state.existingRound ?? null : null;
  const openProject = model.project && !isClosedProjectStage(model.project.stage) ? model.project : null;
  const existing = cursor.next === 'create' && (
    failure?.fieldErrors.some(field => field.code === 'open_project_exists') ||
    (state.status === 'idle' && openProject !== null)
  );
  const running = state.status === 'running';
  const locked = running || failure?.outcome === 'unknown';
  const activeWrites = registrationWrites.filter(({ id }) => id === 'create' || id === 'kickoff' || (id === 'attach' ? draft.documents.length : draft.logs.length));
  const writeIndex = registrationWrites.findIndex(({ id }) => id === cursor.next);
  const denied = activeWrites.find(write => !can(write.permission));
  const reason = denied && tx(denied.permission === PROJECT_MANAGE ? projectText.projectPermission : projectText.roundPermission);
  const canGate = can(GATE_DECIDE);
  const existingRoundPage = canGate ? { page: { view: 'gate' } } : {};
  const existingRoundSeq = existingRound ? formatNumber(existingRound.seq, lang) : '';
  const uploadReason = can(ROUND_MANAGE) ? undefined : tx(projectText.roundPermission);
  const workspace = (projectId: string) => linkTo('log-model-project', { params: { projectId } });
  const linkedProject = cursor.next === 'create' ? undefined : cursor.projectId;
  const readyLabel = draft.logs.length ? text.start : text.register;
  const startLabel = failure ? text.retry : readyLabel;
  const stageIndex = steps.indexOf(stage);
  const showLogHint = stage === 'logs' && !draft.logs.length && !logs.blocked;
  const startDisabled = !!reason || running || !!existing || (locked && !failure?.retry) || documents.blocked || logs.blocked;
  const completedWrites = activeWrites.filter(write => registrationWrites.indexOf(write) < writeIndex).map(write => write.id);

  const validation = useValidatedSubmit<{ ownerActorId: string; softwareId: string; targetDate: string }>({
    validate: values => ({
      ...(!values.ownerActorId ? { ownerActorId: tx(formText.ownerSelectionRequired) } : {}),
      ...(!dateValid ? { targetDate: tx(formText.targetDateInvalid) } : {}),
    }),
    onValid: async () => {
      if (stage === 'model' && !documents.blocked) setStage('logs');
      if (stage === 'logs' && !logs.blocked && await logs.validate()) setStage('review');
    },
  });

  function onFailure(step: typeof cursor.next, result: WriteResult) {
    if (step !== 'create') return;
    if (result.fieldErrors.some(field => field.code === 'open_project_exists')) { refreshModel(); return; }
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
    if (startDisabled) return;
    void start({ modelId: model.id, fields: draft.form, documents: draft.documents, logs: draft.logs }, projectId => {
      discard();
      releaseGuard();
      outcome.report({ ok: true, value: projectId }, { success: tx(draft.logs.length ? text.queued : text.saved), onError: () => {} });
      navigate(workspace(projectId), { focus: 'page' });
    }, onFailure);
  }

  const { kind, owner, software, targetDate } = draft.form;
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
        {stage === 'logs' && !draft.logs.length && <Button type="button" variant="secondary" disabled={logs.blocked}
          onClick={() => setStage('review')}>{tx(text.skipLogs)}</Button>}
        <Button type="submit" variant="primary"
          aria-describedby={stage === 'review' || showLogHint ? reasonId : undefined}
          disabled={{ model: documents.blocked, logs: logs.blocked || !draft.logs.length, review: startDisabled }[stage]}>
          {tx(stage === 'review' ? startLabel : text.next)}
        </Button>
        {stage === 'logs' && <p id={reasonId} className="min-h-5 basis-full text-right t-caption text-text-secondary">
          {showLogHint && tx(text.chooseLogs)}
        </p>}
      </>}>
      <h2 ref={stepHeading} tabIndex={-1} className="t-section-title">{tx(stepLabels[stage])}</h2>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{tx(stepLabels[stage])}</span>
      {existing && <>
        <p role="alert">{tx(text.existing)}</p>
        {openProject && isUuid(openProject.projectId) && <p className="t-body">
          <PlatformLink className="text-accent-primary underline" href={workspace(openProject.projectId)}>{tx(text.workspace)}</PlatformLink>
        </p>}
      </>}
      <div hidden={stage !== 'model'}><div className="grid gap-4">
        <p className="t-body">{model.code} · {model.name}</p>
        <ProjectRegistrationFields modelId={model.id} value={draft.form} errors={validation.errors}
          locked={locked || cursor.next !== 'create'} dateValid={dateValid} setDateValid={setDateValid}
          projectOwner={projectOwner} ProjectSoftwarePicker={ProjectSoftwarePicker} onChange={(key, value) => {
            setDraft(old => ({ ...old, form: { ...old.form, [key]: value } }));
            const errorField = errorFields[key];
            if (errorField) validation.clearError(errorField);
          }} />
        <RegistrationAttachments kind="documents" ids={draft.documents} batch={documents} locked={locked || writeIndex > ATTACH_STEP_INDEX} reason={uploadReason} stepHeading={stepHeading} />
      </div></div>

      <div hidden={stage !== 'logs'}><div className="grid gap-4">
        <RegistrationAttachments kind="logs" ids={draft.logs} batch={logs} locked={locked || cursor.next === 'request'} reason={uploadReason} stepHeading={stepHeading} />
      </div></div>
      {stage === 'review' && <>
        <FieldList>
          <FieldRow label={tx(projectText.model)}>{model.code} · {model.name}</FieldRow>
          <FieldRow label={tx(formText.projectKind)}>{tx(kind === 'new' ? formText.kindNew : formText.kindRedevelopment)}</FieldRow>
          <FieldRow label={tx(projectText.owner)}>{owner?.displayName ?? tx(sharedText.unassigned)}</FieldRow>
          <FieldRow label={tx(projectText.software)}>{software?.label ?? tx(sharedText.unassigned)}</FieldRow>
          <FieldRow label={tx(formText.targetDate)}>{targetDate || tx(sharedText.unassigned)}</FieldRow>
          <FieldRow label={tx(projectText.materials)}>{tx(text.count(formatNumber(draft.documents.length, lang)))}</FieldRow>
          <FieldRow label={tx(projectText.receivedLogs)}>{tx(text.count(formatNumber(logs.count, lang)))}</FieldRow>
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
        {fileErrors.length > 0 && <FileRefusals rows={fileErrors} label={batch.label} kind={attaching ? 'documents' : 'logs'} />}
        {!existing && !fileErrors.length && <WriteError result={failure && { ...failure, fieldErrors: otherErrors }} />}
        {failure && linkedProject && isUuid(linkedProject) && existingRound && isUuid(existingRound.id) && <p className="t-body">
          <PlatformLink className="text-accent-primary underline" href={linkTo('log-model-round', { params: { projectId: linkedProject, roundId: existingRound.id }, ...existingRoundPage })}>
            {tx(canGate ? text.openRoundGate(existingRoundSeq) : text.openRound(existingRoundSeq))}
          </PlatformLink>
          {' · '}{tx(canGate ? text.existingRegisteredRound(existingRoundSeq) : text.existingRegisteredRoundNoGate(existingRoundSeq))}
        </p>}
        {failure && linkedProject && isUuid(linkedProject) && <p className="t-body">
          <PlatformLink className="text-accent-primary underline" href={workspace(linkedProject)}>{tx(text.workspace)}</PlatformLink>
          {' · '}{tx(text.continueInWorkspace)}
        </p>}
        <p id={reasonId} className="min-h-5 t-caption text-text-secondary">{reason}</p>
      </>}
    </FormLayout>
  </form>;
}
