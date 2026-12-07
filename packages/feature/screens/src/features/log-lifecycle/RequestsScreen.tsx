import { useLifecycleNavigate } from './host';
import { FeatureTimestamp, useFeatureTime } from '../../components/FeatureTimestamp';
import { usePageValue } from './usePageValue';
import { useRef, useState } from 'react';
import { Button, Checkbox, FormField, InfoTip, Input, Label, StatusBadge, useImeEnterGuard, useValidatedSubmit, type ValidationErrors } from '@ap/ui';
import { STATE_LABEL, type Attempt, type Model, type Page, type QueueStatus, type RoundDetail, type RequestDetail, type RequestRow, type Round, type ScreenProps, type WriteResult } from './contracts';
import { Choice, ChoiceField, Disclosure, GateBadge, Pager, ReadView, Section, StateBadge, writeFailure, WriteError } from './presentation';
import { LifecycleForm } from './forms';
import { RuleSetCell } from './RuleSetCell';
import { formCopy, pageCopy } from './messages';
import { requestPeriodFromInput, requestPeriodInputValue, requestPeriodInstant, type PeriodRefusal, type TimeInput } from './requestPeriod';

export function QueueWindow({ api, compact = false }: Pick<ScreenProps, 'api'> & { compact?: boolean }) {
  const q = api.useRead<QueueStatus>('queueStatus', {});
  const format = useFeatureTime();
  // The server time sits beside the window hours to compare with them, so it is shown in the window's zone, not the viewer's (#2587).
  const serverTime = (s: QueueStatus) => format.list(s.serverAt, { timeZone: s.runWindow.timezone });
  return <ReadView query={q} empty="실행 시간대를 확인하지 못했습니다.">{s => compact ? <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary"><span>{pageCopy.window(s.runWindow.weekday.fromHour, s.runWindow.weekday.toHour)} · {pageCopy.weekend(s.runWindow.weekendAllDay)} ({s.runWindow.timezone})</span>{!s.withinWindow ? <StatusBadge tone="warning">{pageCopy.outside}</StatusBadge> : null}<InfoTip label={pageCopy.queueInfo}>{pageCopy.queueDetail(s.runWindow.timezone, serverTime(s), s.immediateLimit)}</InfoTip></div> : <div className="grid gap-1 text-xs text-text-secondary"><p>평일 {String(s.runWindow.weekday.fromHour).padStart(2, '0')}:00–{String(s.runWindow.weekday.toHour).padStart(2, '0')}:00 · 주말 {s.runWindow.weekendAllDay ? '종일' : '동일 시간대'} ({s.runWindow.timezone})</p><p>서버 시각 {serverTime(s)} ({s.runWindow.timezone}) · {s.withinWindow ? '시간대 안' : '시간대 밖'} · 사용자당 즉시 대기 요청 동시 {s.immediateLimit}건까지</p></div>}</ReadView>;
}
export function Attempts({ attempts, selected, onSelect, ui, compact = false, RuleSetLink }: { RuleSetLink?: ScreenProps['RuleSetLink']; compact?: boolean; attempts: Attempt[]; selected?: string | undefined; onSelect?(id: string): void; ui: ScreenProps['ui'] }) {
  return attempts.length === 0 ? <p className="text-sm text-text-secondary">작업자가 아직 가져가지 않았습니다. 실행 시간대를 확인해 주세요.</p> : compact ? <section aria-label="시도 이력" className="grid min-w-0 grid-cols-1 gap-3"><h3 className="text-sm font-semibold">시도 이력</h3>{[...attempts].reverse().map(a => <div key={a.id} className="grid min-w-0 grid-cols-1 gap-2 border-t border-border-subtle pt-3"><div className="flex flex-wrap items-center gap-2 text-xs"><span>시도 {a.attemptNo}</span><StateBadge value={a.outcome} /><StateBadge value={a.verdict} /></div><dl className="grid min-w-0 grid-cols-1 gap-1 text-xs"><div><dt className="text-text-secondary">작업자</dt><dd className="break-all font-mono">{a.workerActorId}</dd></div><div><dt className="text-text-secondary">규칙 세트</dt><dd><RuleSetCell attempt={a} RuleSetLink={RuleSetLink} /></dd></div><div><dt className="text-text-secondary">시작</dt><dd><FeatureTimestamp at={a.startedAt} notation="summary" /></dd></div></dl></div>)}</section> : ui.table({ title: '시도 이력', preferenceKey: 'log-lifecycle-attempts', rows: [...attempts].reverse(), columns: [
    { id: 'attemptNo', size: 96, header: '시도', sortable: false, cell: a => onSelect ? <Button variant={a.id === selected ? 'secondary' : 'link'} size="toolbar" onClick={() => onSelect(a.id)}>시도 {a.attemptNo}</Button> : a.attemptNo },
    { id: 'state', size: 130, header: '실행 상태', sortable: false, cell: a => <StateBadge value={a.outcome} /> },
    { id: 'verdict', size: 110, header: '서버 판정', sortable: false, cell: a => <StateBadge value={a.verdict} /> },
    { id: 'worker', size: 130, header: '작업자', sortable: false, cell: a => <span className="font-mono text-xs block truncate" title={a.workerActorId}>{a.workerActorId}</span> },
    { id: 'ruleSet', size: 190, header: '규칙 세트', sortable: false, cell: a => <RuleSetCell attempt={a} RuleSetLink={RuleSetLink} truncate /> },
    { id: 'startedAt', size: 130, header: '시작', sortable: false, cell: a => <FeatureTimestamp at={a.startedAt} notation="list" /> },
  ] });
}
export function ResultSummary({ attempt }: { attempt?: Attempt | undefined }) { return <p className="text-xs text-text-secondary">{attempt ? `${STATE_LABEL[attempt.verdict ?? 'none'] ?? '판정 없음'}${attempt.requiredUnchecked > 0 ? ` · 필수 규칙 ${attempt.requiredUnchecked}건 미검증` : ''}${attempt.manifestMatches ? '' : ' · 샘플 매니페스트 불일치'}` : '아직 결과가 없습니다. 작업자가 실행 결과를 저장하면 표시됩니다.'}</p>; }

type RegisterFields = { projectId: string; roundId: string };
/** Submit-time errors of request registration (#2574); a fixed Round needs no choice. */
function validateRegister({ projectId, roundId }: RegisterFields, fixed: boolean): ValidationErrors<RegisterFields> {
  if (fixed) return {};
  if (!projectId) return { projectId: formCopy.projectRequired };
  return roundId === 'none' ? { roundId: formCopy.roundRequired } : {};
}
export function RequestRegister(props: ScreenProps & { fixedRound?: { id: string; seq: number }; onClose(): void }) {
  const ime = useImeEnterGuard();
  const { api, ui, fixedRound, onClose } = props;
  const create = api.useAction('requestCreate');
  const [modelQ, setModelQ] = useState('');
  const [modelPage, setModelPage] = useState(0);
  const models = api.useRead<Page<Model>>('models', { q: modelQ || null, page: modelPage, pageSize: 25 }, !fixedRound);
  const [projectId, setProjectId] = useState('');
  const rounds = api.useRead<{ rows: Round[] }>('rounds', { projectId }, !fixedRound && !!projectId);
  const [roundId, setRoundId] = useState(fixedRound?.id ?? 'none');
  const [priority, setPriority] = useState('1');
  const [immediate, setImmediate] = useState(false);
  const [result, setResult] = useState<WriteResult | null>(null);
  const locked = create.pending || result?.outcome === 'unknown' || result?.outcome === 'error';
  async function submit() { try { const next = await create.run({ roundId, priority: Number(priority), immediate }); setResult(next); if (next.outcome === 'ok') onClose(); } catch (cause) { const failure = writeFailure(cause); if (failure) setResult(failure); } }
  const { errors, handleSubmit, clearError } = useValidatedSubmit<RegisterFields>({ validate: values => validateRegister(values, !!fixedRound), onValid: () => { void submit(); } });
  const chooseProject = (id: string) => { setProjectId(id); setRoundId('none'); clearError('projectId'); clearError('roundId'); };
  return ui.drawer({ title: '요청 등록', subtitle: 'Round의 샘플·명세 검증을 요청합니다', requestClose: () => { if (!create.pending) onClose(); }, body: <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-5 break-keep" onSubmit={handleSubmit({ projectId, roundId })}>
    {fixedRound ? <FormField id="fixed-round" label="Round" required requiredMark="text" hint={`Round ${fixedRound.seq} · 이 Round로 고정`}>{control => <Input {...control} inputSize="toolbar" disabled value={fixedRound.id} />}</FormField> : <>
      {/* The model search is live: Enter has nothing to apply, so it never submits the request (IME Enter included). */}
      <div className="grid gap-2"><Label htmlFor="request-model">모델 검색</Label><Input id="request-model" inputSize="toolbar" value={modelQ} disabled={locked} onKeyDown={e => { if (ime.isComposingEnter(e) || e.key === 'Enter') e.preventDefault(); }} onChange={e => { setModelQ(e.target.value); setModelPage(0); chooseProject(''); }} /></div>
      <ReadView query={models}>{data => <><ChoiceField id="request-project" label="개발 건 선택" value={projectId || 'none'} disabled={locked} error={errors.projectId} onChange={id => chooseProject(id === 'none' ? '' : id)} options={[[ 'none', '모델의 열린 개발 건 선택' ], ...data.rows.flatMap(m => m.project ? [[m.project.projectId, `${m.code} · ${m.name}`] as const] : [])]} /><Pager page={modelPage} total={data.total} onChange={page => { setModelPage(page); chooseProject(''); }} />{data.rows.every(m => !m.project) ? <p className="text-xs">선택할 개발 건이 없습니다. 모델에서 개발 건을 먼저 만들어 주세요.</p> : null}</>}</ReadView>
      {projectId ? <ReadView query={rounds}>{data => <ChoiceField id="request-round" label="Round" value={roundId} onChange={id => { setRoundId(id); clearError('roundId'); }} disabled={locked} error={errors.roundId} options={[[ 'none', '열린 Round 선택' ], ...data.rows.filter(r => r.status === 'open').map(r => [r.id, `Round ${r.seq}`] as const)]} />}</ReadView> : null}
    </>}
    <p className="text-xs text-text-secondary">Round의 샘플과 명세는 읽기 전용입니다. 샘플을 바꾸려면 새 Round를 열어 주세요.</p>
    <Choice label="우선순위" value={priority} onChange={setPriority} disabled={locked} options={[[ '0', '0 · 낮음' ], ['1', '1 · 보통'], ['2', '2 · 높음']]} />
    <label htmlFor="request-immediate" className="flex items-center gap-2 text-sm"><Checkbox id="request-immediate" checked={immediate} disabled={locked} onCheckedChange={v => setImmediate(v === true)} />즉시 실행</label><p className="text-xs text-text-secondary">시간대 밖에서도 가져갈 수 있습니다. 시작을 보장하지 않으며 우선순위와 별개입니다. 작업자 토큰이 필요합니다.</p>
    <Section title="현재 실행 시간대"><QueueWindow api={api} /></Section>
    <WriteError result={result} onRetry={() => { void result?.retry?.().then(next => { setResult(next); if (next.outcome === 'ok') onClose(); }).catch(cause => { const failure = writeFailure(cause); if (failure) setResult(failure); }); }} />
    <Button type="submit" variant="primary" size="toolbar" disabled={locked}>{create.pending ? '등록 중…' : '요청 등록'}</Button>
  </form> });
}
export function RequestDrawer(props: ScreenProps & { requestId: string; onClose(): void }) {
  const { api, ui, requestId, canRound, onClose } = props;
  const navigate = useLifecycleNavigate();
  const q = api.useRead<RequestDetail>('requestDetail', { requestId });
  const round = api.useRead<RoundDetail>('roundDetail', { roundId: q.data?.roundId ?? '' }, !!q.data?.roundId);
  const [cancel, setCancel] = useState(false);
  if (cancel && q.data) return <LifecycleForm {...props} name="requestCancel" title="요청 취소" initial={{ id: requestId, reason: '' }} version={q.data.version} onClose={() => setCancel(false)} />;
  return <>{ui.drawer({ id: requestId, title: '검증 실행 요청 상세', requestClose: onClose, body: <ReadView query={q}>{r => { const completed = [...r.attempts].reverse().find(a => a.outcome === 'succeeded'); return <div className="grid min-w-0 grid-cols-1 gap-5 break-keep"><div className="flex flex-wrap items-center gap-2"><StateBadge value={r.state} />{round.data ? <GateBadge decision={round.data.gateDecisions.at(-1)?.decision} /> : <span className="text-xs text-text-muted">Gate {round.status === 'loading' ? '확인 중' : '확인 불가'}</span>}</div><p className="text-sm">{r.modelCode} · SW {r.softwareLabel ?? '미지정'} · Round {r.roundSeq}</p><p className="text-xs">우선순위 {r.priority}{r.immediate ? ' · 즉시' : ''} · lease 만료 <FeatureTimestamp at={r.leaseExpiresAt} notation="summary" /></p><ResultSummary attempt={r.attempts.at(-1)} /><Attempts attempts={r.attempts} ui={ui} compact RuleSetLink={props.RuleSetLink} /><Button variant="secondary" size="toolbar" onClick={() => navigate('round', r.projectId, r.roundId, { request: r.id, ...(completed ? { attempt: completed.id } : {}) })}>Round 결과 열기</Button>{canRound && ['queued', 'claimed'].includes(r.state) ? <Button variant="secondary" size="toolbar" onClick={() => setCancel(true)}>요청 취소</Button> : <p className="text-xs text-text-muted">{r.cancelReason ? `취소 사유: ${r.cancelReason}` : '종료된 요청은 다시 실행되지 않습니다. 재실행하려면 새 요청을 등록해 주세요.'}</p>}</div>; }}</ReadView> })}</>;
}
/** A request-period input: a refused minute (DST gap or fold, bad date) stays in the field with its reason and is not written. */
function PeriodInput({ id, label, value, input, onChange }: { id: string; label: string; value: string; input: TimeInput | undefined; onChange(value: string): void }) {
  const [refused, setRefused] = useState<{ text: string; reason: PeriodRefusal } | null>(null);
  const [shown, setShown] = useState(value);
  // A new URL value (an edit, a reset, navigation) replaces a refused draft.
  if (shown !== value) { setShown(value); setRefused(null); }
  const errorId = `${id}-error`;
  return <div className="grid gap-2"><Label htmlFor={id}>{label}</Label><Input id={id} type="datetime-local" inputSize="toolbar" value={refused?.text ?? requestPeriodInputValue(value, input)} aria-invalid={refused ? true : undefined} aria-describedby={refused ? errorId : undefined} onChange={e => {
    const text = e.target.value;
    const edit = requestPeriodFromInput(text, input);
    if (edit.ok) { setRefused(null); onChange(edit.value); } else setRefused({ text, reason: edit.reason });
  }} />{refused ? <p id={errorId} role="alert" className="text-xs text-text-danger-label">{pageCopy.periodRefused[refused.reason]}</p> : null}</div>;
}
export function RequestsScreen(props: ScreenProps & { fixedRound?: { id: string; seq: number }; register?: boolean; /** The screen's name from the host (the menu label); the package default when absent. */ title?: string }) {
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
    const valid = value === '' || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    setModelError(!valid);
    if (valid) setModelId(value);
  }
  const [from, setFrom] = usePageValue(props, 'requestedFrom', '');
  const [to, setTo] = usePageValue(props, 'requestedTo', '');
  // Real instants edited in the host input zone; an invalid value goes to the server as is so it is refused, not dropped (#2587).
  const { input } = useFeatureTime();
  const [registering, setRegistering] = useState(props.register ?? false);
  const trigger = useRef<HTMLElement>(null);
  const q = api.useRead<Page<RequestRow>>('requests', { page, pageSize: 25, ...(state === 'all' ? {} : { states: [state] }), ...(priority === 'all' ? {} : { priority: Number(priority) }), ...(modelId ? { modelId } : {}), ...(from ? { from: requestPeriodInstant(from) ?? from } : {}), ...(to ? { to: requestPeriodInstant(to) ?? to } : {}) });
  const ready = q.status === 'done' ? q.data : null;
  const filtered = state !== 'all' || priority !== 'all' || !!modelId || !!from || !!to;
  function clearFilters() {
    if (props.setState) props.setState({ state: undefined, priority: undefined, modelId: undefined, requestedFrom: undefined, requestedTo: undefined, page: undefined });
    else { setState('all'); setPriority('all'); setModelId(''); setFrom(''); setTo(''); setPage(0); }
  }
  const pageControls = <Disclosure chevron label={pageCopy.filters([priority !== 'all', !!modelId, !!from, !!to].filter(Boolean).length)}><div className="grid min-w-0 grid-cols-1 gap-3"><Choice label="우선순위" value={priority} onChange={setPriority} options={[[ 'all', '전체' ], ['0', '0 · 낮음'], ['1', '1 · 보통'], ['2', '2 · 높음']]} /><div className="grid gap-2"><Label htmlFor="requests-model">모델 ID</Label><Input id="requests-model" inputSize="toolbar" value={modelDraft.text} onChange={e => setModelDraft({ applied: modelId, text: e.target.value })} aria-invalid={modelError || undefined} aria-describedby={modelError ? 'requests-model-error' : undefined} onBlur={commitModel} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onKeyDown={e => { if (ime.isComposingEnter(e)) return; if (e.key === 'Enter') commitModel(); }} />{modelError && <p id="requests-model-error" role="alert" className="text-xs text-text-danger-label">모델 ID는 UUID 형식이어야 합니다.</p>}</div><PeriodInput id="requests-from" label="요청 시작" value={from} input={input} onChange={setFrom} /><PeriodInput id="requests-to" label="요청 종료, 미포함" value={to} input={input} onChange={setTo} /></div></Disclosure>;
  return ui.page({ title: title ?? pageCopy.requests, actionReturnFocusRef: trigger, primaryAction: canRound ? { label: pageCopy.register, onSelect: () => setRegistering(true) } : undefined, trust: { reasons: [], completedAt: q.completedAt }, children: <div className="grid min-w-0 grid-cols-1 gap-2 break-keep" data-testid="log-validation-requests">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap gap-2" role="group" aria-label="요청 상태">{['all', 'queued', 'claimed', 'succeeded', 'failed', 'expired', 'cancelled'].map(s => <Button key={s} variant={state === s ? 'secondary' : 'ghost'} size="toolbar" aria-pressed={state === s} onClick={() => setState(s)}>{STATE_LABEL[s] ?? '전체'}</Button>)}</div><QueueWindow api={api} compact /></div>
    {/* The result area shows exactly one of loading, failure, the 0-row guidance or the rows; a failed or pending read never reaches the table as an empty success. The filters stay outside it. */}
    {ready === null || ready.rows.length === 0 ? <div className="flex min-w-0 flex-wrap items-center gap-2">{pageControls}</div> : null}
    <ReadView query={q}>{data => data.rows.length === 0 ? <div className="grid min-w-0 grid-cols-1 gap-2"><p role="status" className="text-sm text-text-secondary">{filtered ? '조건에 맞는 검증 실행 요청이 없습니다. 필터를 변경하거나 해제해 주세요.' : '검증 실행 요청이 없습니다. Round를 열고 요청을 등록해 주세요.'}</p>{filtered ? <Button variant="secondary" size="toolbar" onClick={clearFilters}>필터 해제</Button> : null}</div> : ui.table({ title: '검증 실행 요청', filterKey: JSON.stringify([state, priority, modelId, from, to, page]), rows: data.rows, activeRowId: selection, preferenceKey: 'log-lifecycle-requests', pageControls, pagination: <Pager page={page} total={data.total} onChange={setPage} />, columns: [
      { id: 'request', size: 110, header: '요청', sortable: false, cell: r => <Button variant="link" size="toolbar" onClick={() => setSelection(r.id)}><span className="font-mono text-xs">{r.id.slice(0, 8)}</span></Button> },
      { id: 'model', size: 125, header: '모델·SW', sortable: false, cell: r => <div><p>{r.modelCode}</p><p className="text-xs text-text-muted">SW {r.softwareLabel ?? '미지정'}</p></div> },
      { id: 'round', size: 70, header: 'Round', sortable: false, cell: r => r.roundSeq },
      { id: 'priority', size: 85, header: '우선순위', sortable: false, cell: r => `${r.priority}${r.immediate ? ' · 즉시' : ''}` },
      { id: 'state', size: 130, header: '상태', sortable: false, cell: r => <StateBadge value={r.state} /> },
      { id: 'progress', size: 160, header: '진행', sortable: false, cell: r => <div className="text-xs"><p>{r.state === 'queued' ? `대기 ${Math.max(0, Math.floor((Date.now() - Date.parse(r.createdAt)) / 60000))}분` : r.state === 'claimed' ? '실행 중' : '종료'}</p><p className="text-text-muted">하트비트 {r.lastHeartbeatAt ? <FeatureTimestamp at={r.lastHeartbeatAt} notation="list" /> : '없음'}</p></div> },
      { id: 'attempts', size: 75, header: '시도', sortable: false, cell: r => `${r.attemptCount} / ${r.maxAttempts}` },
      { id: 'requester', size: 90, header: '요청자', sortable: false, cell: r => r.requestedBy.displayName || '이름 확인 불가' },
    ] })}</ReadView>
    {registering && canRound ? <RequestRegister {...props} onClose={() => { setRegistering(false); trigger.current?.focus(); }} /> : selection ? <RequestDrawer key={selection} {...props} requestId={selection} onClose={() => setSelection(undefined)} /> : null}
  </div> });
}
