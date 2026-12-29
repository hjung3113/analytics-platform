import { useHostIds } from '../../lib/host/host-seam';
import { useLifecycleNavigate } from './host';
import { FeatureTimestamp, useFeatureTime } from '../../components/FeatureTimestamp';
import { usePageValue } from './usePageValue';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Checkbox, FormField, InfoTip, Input, Label, RadioGroup, RadioGroupItem, StatusBadge, personFallbackLabel, useImeEnterGuard, useValidatedSubmit, type ValidationErrors } from '@ap/ui';
import { STATE_TEXT, type Attempt, type Model, type Page, type ProtectedDrawerParts, type ProtectedLifecycleApi, type QueueStatus, type ReadState, type RoundDetail, type RequestDetail, type RequestRow, type Round, type ScreenProps, type WriteResult } from './contracts';
import { Choice, ChoiceField, Disclosure, formatModelLabel, GateBadge, Pager, ReadEmpty, ReadView, Section, StateBadge, writeFailure, WriteError } from './presentation';
import { LifecycleForm } from './forms';
import { RuleSetCell } from './RuleSetCell';
import { formText, projectText, requestsText, requestsWriteErrorText, sharedText, unclaimedProfileText } from './messages';
import { requestPeriodFromInput, requestPeriodInputValue, requestPeriodInstant, type PeriodRefusal, type TimeInput } from './requestPeriod';
import { useHostText } from '../../lib/host/host-text';
import { evaluateSubject, proveRead, requireRight } from './readAdmission';
import { useSubject } from './protectedSubject';
import { useWriteAction, WriteActionSlot } from './WriteActionSlot';

export function QueueWindow({ api, compact = false }: Pick<ScreenProps, 'api'> & { compact?: boolean }) {
  const useQueue = api.useSharedRead ?? api.useRead;
  const query = useQueue<QueueStatus>('queueStatus', {});
  return <QueueWindowView query={query} compact={compact} />;
}

function RequestsQueueWindow({ api }: { api: ProtectedLifecycleApi }) {
  return <QueueWindowView query={api.useSharedRead<QueueStatus>('queueStatus', {})} compact />;
}

function QueueWindowView({ query, compact = false }: { query: ReadState<QueueStatus>; compact?: boolean }) {
  const { tx } = useHostText();
  const format = useFeatureTime();
  // The server time sits beside the window hours to compare with them, so it is shown in the window's zone, not the viewer's (#2587).
  const serverTime = (s: QueueStatus) => format.list(s.serverAt, { timeZone: s.runWindow.timezone });
  return <ReadView query={query} empty={tx(requestsText.windowUnavailable)}>{s => {
    const from = String(s.runWindow.weekday.fromHour).padStart(2, '0');
    const to = String(s.runWindow.weekday.toHour).padStart(2, '0');
    const weekend = tx(s.runWindow.weekendAllDay ? requestsText.weekendAllDay : requestsText.weekendSame);
    return compact ? <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary"><span>{tx(requestsText.windowCompact(s.runWindow.weekday.fromHour, s.runWindow.weekday.toHour))} · {weekend} ({s.runWindow.timezone})</span>{!s.withinWindow ? <StatusBadge tone="warning">{tx(requestsText.outside)}</StatusBadge> : null}<InfoTip label={tx(requestsText.queueInfo)}>{tx(requestsText.queueDetail(s.runWindow.timezone, serverTime(s), s.immediateLimit))}</InfoTip></div> : <div className="grid gap-1 text-xs text-text-secondary"><p>{tx(requestsText.windowFull(from, to, tx(s.runWindow.weekendAllDay ? requestsText.windowAllDay : requestsText.windowSameHours), s.runWindow.timezone))}</p><p>{tx(requestsText.windowServer(serverTime(s), s.runWindow.timezone, tx(s.withinWindow ? requestsText.inside : requestsText.outside), s.immediateLimit))}</p></div>;
  }}</ReadView>;
}
const ATTEMPT_COL_SIZE = {
  ko: { attemptNo: 96, state: 130, verdict: 110, worker: 130, ruleSet: 190 },
  en: { attemptNo: 108, state: 120, verdict: 128, worker: 86, ruleSet: 100 },
} as const;

export function Attempts({ attempts, selected, onSelect, ui, compact = false, RuleSetLink }: { RuleSetLink?: ScreenProps['RuleSetLink']; compact?: boolean; attempts: Attempt[]; selected?: string | undefined; onSelect?(id: string): void; ui: ScreenProps['ui'] }) {
  const { shortUuidsIn } = useHostIds();
  const { lang, tx } = useHostText();
  return attempts.length === 0 ? <p className="text-sm text-text-secondary">{tx(requestsText.attemptsEmpty)}</p> : compact ? <section aria-label={tx(requestsText.attemptHistory)} className="grid min-w-0 grid-cols-1 gap-3"><h3 className="text-sm font-semibold">{tx(requestsText.attemptHistory)}</h3>{[...attempts].reverse().map(a => <div key={a.id} className="grid min-w-0 grid-cols-1 gap-2 border-t border-border-subtle pt-3"><div className="flex flex-wrap items-center gap-2 text-xs"><span>{tx(requestsText.attemptLabel(a.attemptNo))}</span><StateBadge value={a.outcome} /><StateBadge value={a.verdict} /></div><dl className="grid min-w-0 grid-cols-1 gap-1 text-xs"><div><dt className="text-text-secondary">{tx(requestsText.worker)}</dt><dd className="break-all font-mono" title={a.workerActorId}>{shortUuidsIn(a.workerActorId)}</dd></div><div><dt className="text-text-secondary">{tx(requestsText.ruleSet)}</dt><dd><RuleSetCell attempt={a} RuleSetLink={RuleSetLink} /></dd></div><div><dt className="text-text-secondary">{tx(requestsText.started)}</dt><dd><FeatureTimestamp at={a.startedAt} notation="feed" /></dd></div></dl></div>)}</section> : ui.table({ title: tx(requestsText.attemptHistory), preferenceKey: 'log-lifecycle-attempts', rows: [...attempts].reverse(), columns: [
    { id: 'attemptNo', size: ATTEMPT_COL_SIZE[lang].attemptNo, header: tx(requestsText.colAttempt), sortable: false, cell: a => onSelect ? <Button variant={a.id === selected ? 'secondary' : 'link'} size="toolbar" onClick={() => onSelect(a.id)}>{tx(requestsText.attemptLabel(a.attemptNo))}</Button> : a.attemptNo },
    { id: 'state', size: ATTEMPT_COL_SIZE[lang].state, header: tx(requestsText.colRunState), sortable: false, cell: a => <StateBadge value={a.outcome} /> },
    { id: 'verdict', size: ATTEMPT_COL_SIZE[lang].verdict, header: tx(requestsText.colServerVerdict), sortable: false, cell: a => <StateBadge value={a.verdict} /> },
    { id: 'worker', size: ATTEMPT_COL_SIZE[lang].worker, header: tx(requestsText.worker), sortable: false, cell: a => <span className="font-mono text-xs block truncate" title={a.workerActorId}>{shortUuidsIn(a.workerActorId)}</span> },
    { id: 'ruleSet', size: ATTEMPT_COL_SIZE[lang].ruleSet, header: tx(requestsText.ruleSet), sortable: false, cell: a => <RuleSetCell attempt={a} RuleSetLink={RuleSetLink} truncate /> },
    { id: 'startedAt', size: 130, header: tx(requestsText.started), sortable: false, cell: a => <FeatureTimestamp at={a.startedAt} notation="list" /> },
  ] });
}
export function ResultSummary({ attempt }: { attempt?: Attempt | undefined }) {
  const { tx } = useHostText();
  return <p className="text-xs text-text-secondary">{attempt ? `${tx(STATE_TEXT[attempt.verdict ?? 'none'] ?? sharedText.noVerdict)}${attempt.requiredUnchecked > 0 ? tx(requestsText.requiredUnchecked(attempt.requiredUnchecked)) : ''}${attempt.manifestMatches ? '' : tx(requestsText.manifestMismatch)}` : tx(requestsText.resultEmpty)}</p>;
}

type RegisterFields = { projectId: string; roundId: string };
type RegisterValidation = RegisterFields & { engineProfileRef: string | null };
type ProfileSelection = { kind: 'unset' } | { kind: 'selected' | 'rejected'; ref: string | null };
type ProfileControl = 'radio' | 'select';
/** Submit-time errors of request registration (#2574); a fixed Round needs no choice. */
function validateRegister({ projectId, roundId }: RegisterFields, fixed: boolean): ValidationErrors<RegisterFields> {
  if (fixed) return {};
  if (!projectId) return { projectId: 'projectRequired' };
  return roundId === 'none' ? { roundId: 'roundRequired' } : {};
}
const PROFILE_FIELD_ID = 'request-engine-profile';
const PROFILE_ERROR_ID = PROFILE_FIELD_ID + '-error';
const NO_PROFILE = 'none';
const isUnknownEngineProfile = (error: WriteResult['fieldErrors'][number]) => error.path[0] === 'engineProfileRef' && error.code === 'unknown_engine_profile';
const profileOption = (profile: string | null) => profile === null ? NO_PROFILE : 'profile:' + profile;

export function engineProfileLabel(ref: string | null | undefined, noProfile: string): string {
  return ref == null ? noProfile : JSON.stringify(ref);
}

function EngineProfileChoice({ control, profiles, value, onChange, disabled, error }: {
  control: ProfileControl;
  profiles: readonly string[];
  value: string;
  onChange(ref: string | null): void;
  disabled: boolean;
  error: string | undefined;
}) {
  const { tx } = useHostText();
  const label = tx(requestsText.engineProfile);
  const noProfile = tx(requestsText.noEngineProfile);
  const choices = [null, ...profiles].map(ref => ({ ref, key: profileOption(ref), text: engineProfileLabel(ref, noProfile) }));
  const selected = choices.find(choice => choice.key === value);
  const choose = (key: string) => {
    const choice = choices.find(option => option.key === key);
    if (choice) onChange(choice.ref);
  };
  if (control === 'radio') {
    return <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-2 text-sm">{label}</legend>
      <RadioGroup aria-label={label} aria-describedby={error ? PROFILE_ERROR_ID : undefined} value={selected?.key ?? ''} onValueChange={choose} disabled={disabled}>
        {choices.map(({ key, text }) => <label key={key} className="flex min-w-0 items-start gap-2 rounded-md border border-border-subtle px-3 py-2 text-sm">
          <RadioGroupItem
            className="mt-0.5 shrink-0"
            value={key}
            aria-invalid={error && key === NO_PROFILE ? true : undefined}
            aria-describedby={error && key === NO_PROFILE ? PROFILE_ERROR_ID : undefined}
          />
          <span className="min-w-0 wrap-anywhere">{text}</span>
        </label>)}
      </RadioGroup>
      {error && <p id={PROFILE_ERROR_ID} role="alert" className="wrap-anywhere text-xs text-text-danger-label">{error}</p>}
    </fieldset>;
  }
  return <ChoiceField
    id={PROFILE_FIELD_ID}
    label={label}
    value={selected?.key ?? ''}
    onChange={choose}
    options={choices.map(choice => [choice.key, choice.text])}
    disabled={disabled}
    required={false}
    error={error}
    errorRole="alert"
    hint={selected?.ref != null ? <span className="wrap-anywhere">{selected.text}</span> : undefined}
  />;
}

const DEFAULT_PRIORITY = '1';

export function RequestRegister(props: ScreenProps & { protectedApi?: ProtectedLifecycleApi; fixedRoundOwner?: ReturnType<typeof useSubject<RoundDetail>>; fixedRound?: { id: string; seq: number }; emptyModelSearchAction?: ReactNode; suspended?: boolean; hidden?: boolean; readNotice?: ReactNode; onClose(): void }) {
  const { tx } = useHostText();
  const ime = useImeEnterGuard();
  const navigate = useLifecycleNavigate();
  const { api, ui, fixedRound, onClose } = props;
  const useQueue = props.protectedApi?.useSharedRead ?? api.useRead;
  const queue = useQueue<QueueStatus>('queueStatus', {});
  const [modelQ, setModelQ] = useState('');
  const [modelPage, setModelPage] = useState(0);
  const models = api.useRead<Page<Model>>('models', { q: modelQ || null, page: modelPage, pageSize: 25 }, !fixedRound);
  const [projectId, setProjectId] = useState('');
  const rounds = api.useRead<{ rows: Round[] }>('rounds', { projectId }, !fixedRound && !!projectId);
  const [roundId, setRoundId] = useState(fixedRound?.id ?? 'none');
  const [priority, setPriority] = useState(DEFAULT_PRIORITY);
  const [immediate, setImmediate] = useState(false);
  const [result, setResult] = useState<WriteResult | null>(null);
  const [generation, setGeneration] = useState(0);
  const [roundClosedNotice, setRoundClosedNotice] = useState(false);
  const { action: create, onAction } = useWriteAction(generation, true);
  const [profile, setProfile] = useState<ProfileSelection>({ kind: 'unset' });
  const [profilePicker, setProfilePicker] = useState<{ control: ProfileControl; shown: boolean; initialRef: string | null } | null>(null);
  const modelSubject = evaluateSubject(models.protection?.key ?? 'request-models', proveRead(models, (data, empty) => {
    if (Array.isArray(data?.rows)) return data;
    return empty ? { rows: [], total: 0 } : null;
  }));
  const roundChoices = evaluateSubject(rounds.protection?.key ?? projectId, proveRead(rounds, (data, empty) => {
    if (Array.isArray(data?.rows) && data.rows.every(round => round.projectId === projectId)) return data;
    return empty ? { rows: [] } : null;
  }));
  const checkedModels = props.protectedApi ? { ...models, data: modelSubject.value } : models;
  const checkedRounds = props.protectedApi ? { ...rounds, data: roundChoices.value } : rounds;
  const selectedRound = roundChoices.value?.rows.find(round => round.id === roundId);
  function selectRound(id: string) {
    if (id === roundId) return;
    setRoundId(id);
    if (props.protectedApi && !fixedRound) {
      setGeneration(generation + 1);
      setResult(null);
    }
  }
  if (props.protectedApi && !fixedRound && projectId && (modelSubject.isLost
    || (modelSubject.value && !modelSubject.value.rows.some(model => model.project?.projectId === projectId)))) {
    setProjectId('');
    setRoundClosedNotice(false);
    selectRound('none');
  } else if (props.protectedApi && !fixedRound && roundId !== 'none' && (roundChoices.isLost
    || (roundChoices.value && selectedRound?.status !== 'open'))) {
    setRoundClosedNotice(selectedRound?.status === 'closed');
    selectRound('none');
  }
  const profiles = queue.data?.engineProfiles;
  const defaultProfile = queue.data?.defaultEngineProfile ?? null;
  if (queue.status === 'done' && profiles !== undefined) {
    if (profile.kind === 'unset') setProfile({ kind: 'selected', ref: defaultProfile });
    // Choose the control at the first catalog read. Once shown, keep it mounted on refresh.
    if (!profilePicker) setProfilePicker({ control: profiles.length + 1 <= 4 ? 'radio' : 'select', shown: profiles.length > 0, initialRef: defaultProfile });
    else if (!profilePicker.shown && profiles.length > 0) setProfilePicker({ ...profilePicker, shown: true });
  }
  const engineProfileRef = profile.kind === 'unset' ? defaultProfile : profile.ref;
  const removedProfile = queue.status === 'done' && profiles !== undefined && engineProfileRef !== null && !profiles.includes(engineProfileRef);
  const profileBlocked = removedProfile || profile.kind === 'rejected';
  const profileError = profileBlocked
    ? tx(requestsText.unavailableEngineProfile(engineProfileLabel(engineProfileRef, tx(requestsText.noEngineProfile))))
    : undefined;
  const queueReason = queue.status !== 'done' ? tx(queue.status === 'loading' ? requestsText.profilesLoading : requestsText.profilesUnavailable) : undefined;
  const waitingForProof = !!props.protectedApi && !fixedRound && !!projectId && (!modelSubject.isHeld || !roundChoices.isHeld);
  const inactive = props.suspended === true || props.hidden === true || !!create?.pending || waitingForProof;
  const locked = inactive || result?.outcome === 'unknown' || result?.outcome === 'error';
  const roundOwner = useSubject(roundChoices);
  const modelOwner = useSubject(modelSubject);
  const { fixedRoundOwner } = props;
  const fixedMetadataVisible = fixedRoundOwner?.subject.isHeld !== false && !props.suspended;
  const live = useRef<{ generation: number; roundId: string; canDispatch(): boolean; canRetry(): boolean } | null>(null);
  useLayoutEffect(() => {
    const exactRound = fixedRound || roundChoices.value?.rows.find(round => round.id === roundId && round.status === 'open');
    const canRetry = () => !inactive && (!props.protectedApi || !!exactRound && (fixedRound ? fixedRoundOwner?.canSend() === true : roundOwner.canSend() && modelOwner.canSend()));
    live.current = { generation, roundId, canDispatch: () => canRetry() && !queueReason && !profileBlocked, canRetry };
    return () => { live.current = null; };
  }, [generation, fixedRound, fixedRoundOwner, roundChoices.value, roundOwner, modelOwner, roundId, inactive, queueReason, profileBlocked, props.protectedApi]);

  function ownsSelection() {
    return live.current?.generation === generation && live.current.roundId === roundId
      && (fixedRoundOwner ? fixedRoundOwner.isCurrent() : !props.protectedApi || (roundOwner.isCurrent() && modelOwner.isCurrent()));
  }

  function chooseProfile(ref: string | null) {
    setProfile({ kind: 'selected', ref });
    clearError('engineProfileRef');
  }

  async function deliver(run: () => Promise<WriteResult>, submittedProfile: string | null) {
    try {
      const next = await run();
      if (!ownsSelection()) return;
      if (next.outcome === 'ok') onClose();
      if (next.fieldErrors.some(isUnknownEngineProfile)) {
        setProfile({ kind: 'rejected', ref: submittedProfile });
        setServerErrors({ engineProfileRef: 'unknown_engine_profile' });
        const fieldErrors = next.fieldErrors.filter(error => !isUnknownEngineProfile(error));
        setResult(fieldErrors.length ? { ...next, fieldErrors } : null);
        queue.retry();
      } else {
        setResult(next);
      }
    } catch (cause) {
      const failure = writeFailure(cause);
      if (failure && ownsSelection()) setResult(failure);
    }
  }

  const { errors, handleSubmit, clearError, setServerErrors } = useValidatedSubmit<RegisterValidation>({
    validate: values => profileBlocked ? { engineProfileRef: 'unknown_engine_profile' } : validateRegister(values, !!fixedRound),
    onValid: ({ engineProfileRef: ref }) => {
      if (!create || locked || !ownsSelection() || !live.current?.canDispatch()) return;
      return deliver(() => create.run({ roundId, priority: Number(priority), immediate, ...(profile.kind === 'unset' ? {} : { engineProfileRef: ref }) }), ref);
    },
  });
  const dirty = !!projectId || roundId !== (fixedRound?.id ?? 'none') || priority !== DEFAULT_PRIORITY || immediate
    || (profilePicker !== null && engineProfileRef !== profilePicker.initialRef);
  const noOpenProject = tx(requestsText.noOpenProject);
  const registration = !locked && modelQ.trim() ? props.emptyModelSearchAction : undefined;
  const errorText = (code: string | undefined) => (code === 'projectRequired' || code === 'roundRequired' ? tx(formText[code]) : code);
  const chooseProject = (id: string) => {
    setProjectId(id);
    selectRound('none');
    setRoundClosedNotice(false);
    clearError('projectId');
    clearError('roundId');
  };
  const chooseRound = (id: string) => {
    selectRound(id);
    setRoundClosedNotice(false);
    clearError('roundId');
  };
  const actionSlot = <WriteActionSlot key={generation} api={api} name="requestCreate" onAction={onAction} />;
  const submitRegister = handleSubmit({ projectId, roundId, engineProfileRef });
  return <>{actionSlot}{!props.hidden && ui.drawer({ draft: true, dirty, title: tx(requestsText.register), subtitle: tx(requestsText.registerSubtitle), requestClose: () => { if (!create?.pending) onClose(); }, body: <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-5 break-keep" onSubmit={e => { if (locked) e.preventDefault(); else submitRegister(e); }}>
    {fixedRound ? <FormField id="fixed-round" label={tx(requestsText.roundLabel)} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} hint={fixedMetadataVisible ? tx(requestsText.fixedRoundHint(fixedRound.seq)) : undefined}>{control => <Input {...control} inputSize="toolbar" disabled title={fixedMetadataVisible ? fixedRound.id : undefined} value={fixedMetadataVisible ? tx(projectText.roundSeq(fixedRound.seq)) : ''} />}</FormField> : <>
      {/* Read-only preserves search focus while the selected model or Round is proving. */}
      <div className="grid content-start gap-2">
        <Label htmlFor="request-model">{tx(requestsText.modelSearch)}</Label>
        <Input id="request-model" inputSize="toolbar" value={modelQ} disabled={locked && !waitingForProof} readOnly={waitingForProof}
          onKeyDown={e => { if (ime.isComposingEnter(e) || e.key === 'Enter') e.preventDefault(); }}
          onChange={e => {
            if (locked) return;
            setModelQ(e.target.value);
            setModelPage(0);
            chooseProject('');
          }} />
      </div>
      <ReadView query={checkedModels} empty={noOpenProject} emptyAction={registration}>{data => <>
        <ChoiceField id="request-project" label={tx(requestsText.selectProject)} value={projectId || 'none'} disabled={locked}
          error={errorText(errors.projectId)} onChange={id => chooseProject(id === 'none' ? '' : id)}
          options={[[ 'none', tx(requestsText.selectOpenProject) ], ...data.rows.flatMap(m => m.project ? [[m.project.projectId, formatModelLabel(m.code, m.name)] as const] : [])]} />
        <fieldset disabled={locked} className="contents">
          <Pager page={modelPage} total={data.total} onChange={page => { setModelPage(page); chooseProject(''); }} />
        </fieldset>
        {data.rows.every(m => !m.project) ? <ReadEmpty text={noOpenProject} action={data.total === 0 && data.rows.length === 0 ? registration : undefined} /> : null}
      </>}</ReadView>
      {projectId ? <ReadView query={checkedRounds}>{data => {
        const openRounds = data.rows.filter(r => r.status === 'open');
        return <div className="grid gap-2">
          <ChoiceField id="request-round" label={tx(requestsText.roundLabel)} value={roundId} onChange={chooseRound} disabled={locked} hint={roundClosedNotice ? tx(requestsText.selectedRoundClosed) : undefined} error={errorText(errors.roundId)} options={[[ 'none', tx(requestsText.selectOpenRound) ], ...openRounds.map(r => [r.id, tx(projectText.roundSeq(r.seq))] as const)]} />
          {openRounds.length === 0 ? <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
            <span>{tx(requestsText.noOpenRound)}</span>
            <Button type="button" variant="link" size="toolbar" onClick={() => navigate('project', projectId)}>{tx(requestsText.openWorkspaceForLogs)}</Button>
          </div> : null}
        </div>;
      }}</ReadView> : null}
    </>}

    <p className="text-xs text-text-secondary">{tx(requestsText.sampleReadonlyNote)}</p>
    <Choice label={tx(requestsText.priority)} value={priority} onChange={setPriority} disabled={locked} options={[[ '0', tx(requestsText.priority0) ], ['1', tx(requestsText.priority1)], ['2', tx(requestsText.priority2)]]} />
    {profilePicker && (profilePicker.shown || profileBlocked) ? <EngineProfileChoice control={profilePicker.control} profiles={profiles ?? []} value={profileBlocked ? '' : profileOption(engineProfileRef)} onChange={chooseProfile} disabled={locked} error={profileError} /> : null}
    <label htmlFor="request-immediate" className="flex items-center gap-2 text-sm"><Checkbox id="request-immediate" checked={immediate} disabled={locked} onCheckedChange={v => setImmediate(v === true)} />{tx(requestsText.immediate)}</label><p className="text-xs text-text-secondary">{tx(requestsText.immediateHelp)}</p>
    <Section title={tx(requestsText.currentWindow)}><QueueWindowView query={queue} /></Section>
    {props.readNotice}
    <WriteError result={result} labels={fixedRound ? undefined : requestsWriteErrorText} retryDisabled={inactive} onRetry={() => {
      if (result?.retry && ownsSelection() && live.current?.canRetry()) void deliver(result.retry, engineProfileRef);
    }} />
    <Button type="submit" variant="primary" size="toolbar" disabled={locked || (!!queueReason && !profileBlocked)} disabledReason={queueReason} aria-disabled={profileBlocked || undefined} aria-describedby={profileError ? PROFILE_ERROR_ID : undefined}>{create?.pending ? tx(requestsText.registering) : tx(requestsText.register)}</Button>
  </form> })}</>;
}
type RequestDetailPresentation = { detailDrawer(parts: ProtectedDrawerParts): ReactNode };

export function RequestDrawer(props: ScreenProps & RequestDetailPresentation & { api: ProtectedLifecycleApi; requestId: string; onClose(): void }) {
  const { tx } = useHostText();
  const { api, ui, requestId, canRound, onClose, detailDrawer } = props;
  const navigate = useLifecycleNavigate();
  const query = api.useRead<RequestDetail>('requestDetail', { requestId });
  const subject = evaluateSubject(requestId, proveRead(query, data => data?.id === requestId ? data : null));
  const owner = useSubject(subject);
  const request = subject.value;
  const [lastRound, setLastRound] = useState<{ roundId: string; projectId: string } | null>(null);
  if (request && (lastRound?.roundId !== request.roundId || lastRound.projectId !== request.projectId)) {
    setLastRound({ roundId: request.roundId, projectId: request.projectId });
  }
  const target = request ?? (subject.keepsHeldOutput ? lastRound : null);
  const round = api.useRead<RoundDetail>('roundDetail', { roundId: target?.roundId ?? '' }, !!target);
  const roundProof = evaluateSubject(target?.roundId ?? '', proveRead(round, data =>
    data && data.id === target?.roundId && data.projectId === target.projectId ? data : null));
  const queue = api.useSharedRead<QueueStatus>('queueStatus', {}, request?.state === 'queued' && request.engineProfileRef != null);
  const [cancel, setCancel] = useState(false);
  const cancelSubject = evaluateSubject(requestId, proveRead(query, data =>
    data?.id === requestId && ['queued', 'claimed'].includes(data.state) ? data : null), requireRight(canRound));
  const cancelOwner = useSubject(cancelSubject);
  if (cancel && cancelSubject.isLost) setCancel(false);
  if (cancel && !cancelSubject.isLost) {
    return <LifecycleForm {...props} name="requestCancel" title={tx(requestsText.cancelRequest)}
      initial={{ id: requestId, reason: '' }} version={cancelSubject.value?.version}
      suspended={!cancelSubject.isHeld} canDispatch={cancelOwner.canSend} isCurrent={cancelOwner.isCurrent}
      readNotice={query.renderNotice?.(cancelOwner.retry) ?? query.notice}
      onClose={() => setCancel(false)} />;
  }
  let body = query.renderNotice?.(owner.retry) ?? query.notice ?? <ReadEmpty text={tx(sharedText.loadError)} />;
  if (request) {
    const completed = [...request.attempts].reverse().find(attempt => attempt.outcome === 'succeeded');
    const showProfileNote = request.state === 'queued' && request.engineProfileRef != null && queue.status === 'done'
      && queue.data?.unclaimedProfiles?.includes(request.engineProfileRef);
    body = <div className="grid min-w-0 grid-cols-1 gap-5 break-keep">
      <div className="flex flex-wrap items-center gap-2">
        <StateBadge value={request.state} />
        {roundProof.value ? <GateBadge decision={roundProof.value.gateDecisions.at(-1)?.decision} />
          : <span className="text-xs text-text-muted">Gate {tx(roundProof.keepsHeldOutput ? requestsText.gateChecking : requestsText.gateUnavailable)}</span>}
      </div>
      <p className="text-sm">{request.modelCode} · SW {request.softwareLabel ?? tx(sharedText.unassigned)} · {tx(projectText.roundSeq(request.roundSeq))}</p>
      <p className="text-xs">{tx(requestsText.priorityLine(request.priority))}{request.immediate ? tx(requestsText.immediateTag) : ''} · {tx(requestsText.leaseExpires)}<FeatureTimestamp at={request.leaseExpiresAt} notation="summary" /></p>
      <p className="text-xs">{tx(requestsText.engineProfile)} · <span className="whitespace-pre-wrap break-all">{engineProfileLabel(request.engineProfileRef, tx(requestsText.noEngineProfile))}</span></p>
      {showProfileNote && <p role="status" className="text-sm text-text-secondary">{tx(unclaimedProfileText)}</p>}
      <ResultSummary attempt={request.attempts.at(-1)} />
      {showProfileNote && request.attempts.length === 0 ? null : <Attempts attempts={request.attempts} ui={ui} compact RuleSetLink={props.RuleSetLink} />}
      <Button variant="secondary" size="toolbar" onClick={() => owner.send(current => {
        if (current !== request) return;
        navigate('round', current.projectId, current.roundId, { request: current.id, ...(completed ? { attempt: completed.id } : {}) });
      })}>{tx(requestsText.openRoundResults)}</Button>
      {cancelSubject.isHeld ? <Button variant="secondary" size="toolbar" onClick={() => cancelOwner.send(() => setCancel(true))}>{tx(requestsText.cancelRequest)}</Button>
        : <p className="text-xs text-text-muted">{request.cancelReason ? tx(requestsText.cancelReason(request.cancelReason)) : tx(requestsText.endedNote)}</p>}
    </div>;
  }
  const title = tx(requestsText.drawerTitle);
  return detailDrawer({ id: requestId, title, fallbackTitle: title, subject, requestClose: onClose, body });
}
/** A request-period input: a refused minute (DST gap or fold, bad date) stays in the field with its reason and is not written. */
function PeriodInput({ id, label, value, input, onChange }: { id: string; label: string; value: string; input: TimeInput | undefined; onChange(value: string): void }) {
  const { tx } = useHostText();
  const [refused, setRefused] = useState<{ text: string; reason: PeriodRefusal } | null>(null);
  const [shown, setShown] = useState(value);
  // A new URL value (an edit, a reset, navigation) replaces a refused draft.
  if (shown !== value) { setShown(value); setRefused(null); }
  const errorId = `${id}-error`;
  return <div className="grid content-start gap-2"><Label htmlFor={id}>{label}</Label><Input id={id} type="datetime-local" inputSize="toolbar" value={refused?.text ?? requestPeriodInputValue(value, input)} aria-invalid={refused ? true : undefined} aria-describedby={refused ? errorId : undefined} onChange={e => {
    const text = e.target.value;
    const edit = requestPeriodFromInput(text, input);
    if (edit.ok) { setRefused(null); onChange(edit.value); } else setRefused({ text, reason: edit.reason });
  }} />{refused ? <p id={errorId} role="alert" className="text-xs text-text-danger-label">{tx(requestsText.periodRefused[refused.reason])}</p> : null}</div>;
}
const REQUEST_COL_SIZE = {
  ko: { priority: 85, attempts: 75, requester: 90 },
  en: { priority: 124, attempts: 96, requester: 108 },
} as const;

export function RequestsScreen(props: ScreenProps & RequestDetailPresentation & { api: ProtectedLifecycleApi; register?: boolean; emptyModelSearchAction?: ReactNode; /** The screen's name from the host (the menu label); the package default when absent. */ title?: string }) {
  const ids = useHostIds();
  const { lang, tx } = useHostText();
  const { api, ui, canRound, selection, setSelection, title } = props;
  const [state, setState] = usePageValue(props, 'state', 'all');
  const [page, setPage] = usePageValue(props, 'page', 0);
  const [priority, setPriority] = usePageValue(props, 'priority', 'all');
  const [modelId, setModelId] = usePageValue(props, 'modelId', '');
  const [modelDraft, setModelDraft] = useState({ applied: modelId, text: modelId });
  const ime = useImeEnterGuard();
  if (modelDraft.applied !== modelId) setModelDraft({ applied: modelId, text: modelId });
  const [modelError, setModelError] = useState(false);
  function commitModel() {
    const value = modelDraft.text.trim();
    const valid = value === '' || ids.isUuid(value);
    setModelError(!valid);
    if (valid) setModelId(value);
  }
  const [from, setFrom] = usePageValue(props, 'requestedFrom', '');
  const [to, setTo] = usePageValue(props, 'requestedTo', '');
  // Real instants edited in the host input zone; an invalid value goes to the server as is so it is refused, not dropped (#2587).
  const { input } = useFeatureTime();
  const [registering, setRegistering] = useState(props.register ?? false);
  const trigger = useRef<HTMLElement>(null);
  const readInputs = { page, pageSize: 25, ...(state === 'all' ? {} : { states: [state] }), ...(priority === 'all' ? {} : { priority: Number(priority) }), ...(modelId ? { modelId } : {}), ...(from ? { from: requestPeriodInstant(from) ?? from } : {}), ...(to ? { to: requestPeriodInstant(to) ?? to } : {}) };
  const q = api.useRead<Page<RequestRow>>('requests', readInputs);
  const subject = evaluateSubject(q.protection?.key ?? 'requests', proveRead(q, (data, empty) => {
    if (Array.isArray(data?.rows)) return data;
    return empty ? { rows: [], total: 0 } : null;
  }));
  const owner = useSubject(subject);
  const ready = subject.value;
  const rows = ready?.rows ?? [];
  const outcome = q.renderNotice?.(owner.retry) ?? q.notice;
  const filtered = state !== 'all' || priority !== 'all' || !!modelId || !!from || !!to;
  function clearFilters() {
    if (props.setState) props.setState({ state: undefined, priority: undefined, modelId: undefined, requestedFrom: undefined, requestedTo: undefined, page: undefined });
    else { setState('all'); setPriority('all'); setModelId(''); setFrom(''); setTo(''); setPage(0); }
  }
  const pageControls = <Disclosure chevron label={tx(requestsText.filters([priority !== 'all', !!modelId, !!from, !!to].filter(Boolean).length))}><div className="grid min-w-0 grid-cols-1 gap-3"><Choice label={tx(requestsText.priority)} value={priority} onChange={setPriority} options={[[ 'all', tx(sharedText.all) ], ['0', tx(requestsText.priority0)], ['1', tx(requestsText.priority1)], ['2', tx(requestsText.priority2)]]} /><div className="grid content-start gap-2"><Label htmlFor="requests-model">{tx(requestsText.modelId)}</Label><Input id="requests-model" inputSize="toolbar" value={modelDraft.text} onChange={e => setModelDraft({ applied: modelId, text: e.target.value })} aria-invalid={modelError || undefined} aria-describedby={modelError ? 'requests-model-error' : undefined} onBlur={commitModel} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onKeyDown={e => { if (ime.isComposingEnter(e)) return; if (e.key === 'Enter') commitModel(); }} />{modelError && <p id="requests-model-error" role="alert" className="text-xs text-text-danger-label">{tx(requestsText.modelIdInvalid)}</p>}</div><PeriodInput id="requests-from" label={tx(requestsText.requestedFrom)} value={from} input={input} onChange={setFrom} /><PeriodInput id="requests-to" label={tx(requestsText.requestedTo)} value={to} input={input} onChange={setTo} /></div></Disclosure>;
  return ui.page({ title: title ?? tx(requestsText.title), actionReturnFocusRef: trigger, primaryAction: canRound ? { label: tx(requestsText.register), onSelect: () => setRegistering(true) } : undefined, trust: { reasons: [], completedAt: ready ? q.completedAt : null }, children: <div className="grid min-w-0 grid-cols-1 gap-2 break-keep" data-testid="log-validation-requests">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap gap-2" role="group" aria-label={tx(requestsText.requestState)}>{['all', 'queued', 'claimed', 'succeeded', 'failed', 'expired', 'cancelled'].map(s => <Button key={s} variant={state === s ? 'secondary' : 'ghost'} size="toolbar" aria-pressed={state === s} onClick={() => setState(s)}>{s === 'all' ? tx(sharedText.all) : (STATE_TEXT[s] ? tx(STATE_TEXT[s]) : s)}</Button>)}</div><RequestsQueueWindow api={api} /></div>
    {!subject.isHeld && !subject.keepsHeldOutput && !subject.gateClosed
      ? outcome ?? <ReadView query={q} empty={tx(sharedText.loadError)}>{() => <ReadEmpty text={tx(sharedText.loadError)} />}</ReadView> : null}
    {ui.table({ title: tx(requestsText.title), filterKey: subject.isHeld || subject.keepsHeldOutput ? subject.key : 'requests-unavailable', rows, withholdRows: true, emptyAction: ready ? <div className="grid w-full min-w-0 grid-cols-1 justify-items-start gap-2"><p role="status" className="text-sm text-text-secondary">{filtered ? tx(requestsText.emptyFiltered) : tx(requestsText.empty)}</p>{filtered ? <Button variant="secondary" size="toolbar" onClick={clearFilters}>{tx(requestsText.clearFilters)}</Button> : null}</div> : undefined, activeRowId: ready ? selection : undefined, preferenceKey: 'log-lifecycle-requests', loading: subject.keepsHeldOutput, pageControls, pagination: ready && <Pager page={page} total={ready.total} onChange={setPage} />, columns: [
      { id: 'request', size: 110, header: tx(requestsText.colRequest), sortable: false, cell: r => <Button variant="link" size="toolbar" className="max-w-full text-left" title={r.id} onClick={() => owner.send(list => { if (list.rows.some(row => row.id === r.id)) setSelection(r.id); })}><span className="min-w-0 font-mono text-xs">{ids.shortId(r.id)}</span></Button> },
      { id: 'model', size: 125, header: tx(requestsText.colModelSw), sortable: false, cell: r => <div><p>{r.modelCode}</p><p className="text-xs text-text-muted">SW {r.softwareLabel ?? tx(sharedText.unassigned)}</p></div> },
      { id: 'round', size: 70, header: tx(requestsText.roundLabel), sortable: false, cell: r => r.roundSeq },
      { id: 'engineProfile', size: 160, header: tx(requestsText.engineProfile), sortable: false, cell: r => <span className="whitespace-pre-wrap break-normal wrap-anywhere">{engineProfileLabel(r.engineProfileRef, tx(requestsText.noEngineProfile))}</span> },
      { id: 'priority', size: REQUEST_COL_SIZE[lang].priority, header: tx(requestsText.priority), sortable: false, cell: r => `${r.priority}${r.immediate ? tx(requestsText.immediateTag) : ''}` },
      { id: 'state', size: 130, header: tx(requestsText.colState), sortable: false, cell: r => <StateBadge value={r.state} /> },
      { id: 'progress', size: 160, header: tx(requestsText.colProgress), sortable: false, cell: r => <div className="text-xs"><p>{r.state === 'queued' ? tx(requestsText.queuedMinutes(Math.max(0, Math.floor((Date.now() - Date.parse(r.createdAt)) / 60000)))) : r.state === 'claimed' ? (STATE_TEXT.running ? tx(STATE_TEXT.running) : 'running') : tx(requestsText.ended)}</p><p className="text-text-muted">{tx(requestsText.heartbeatPrefix)}{r.lastHeartbeatAt ? <FeatureTimestamp at={r.lastHeartbeatAt} notation="list" /> : tx(requestsText.none)}</p></div> },
      { id: 'attempts', size: REQUEST_COL_SIZE[lang].attempts, header: tx(requestsText.colAttempts), sortable: false, cell: r => `${r.attemptCount} / ${r.maxAttempts}` },
      { id: 'requester', size: REQUEST_COL_SIZE[lang].requester, header: tx(requestsText.colRequester), sortable: false, cell: r => personFallbackLabel({ id: r.requestedBy.id, displayName: r.requestedBy.displayName, unavailableText: tx(sharedText.unknownName) }) },
    ] })}
    {registering && canRound ? <RequestRegister {...props} protectedApi={api} onClose={() => { setRegistering(false); trigger.current?.focus(); }} /> : selection ? <RequestDrawer key={selection} {...props} requestId={selection} onClose={() => setSelection(undefined)} /> : null}
  </div> });
}
