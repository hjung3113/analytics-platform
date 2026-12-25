import { catalogMessages, commonMessages, itemMessages, modelsMessages } from '../../messages';
import { useEffect, useId, useLayoutEffect, useState } from 'react';
import type { ActionOutcome, ActionResult, FieldError, Text } from '@ap/contracts';
import { useI18n, useMenuAction, usePlatform, useSessionDraft, useUnsavedGuard } from '@ap/kernel';
import { DetailDrawer } from '@ap/components';
import { Button, Callout, FieldLabel, FormField, Input, RadioGroup, RadioGroupItem, Textarea, useImeEnterGuard, useValidatedSubmit } from '@ap/ui';
import { ITEM_LIMITS, ITEM_TYPE_CODES, itemCreate, itemDerive, itemRevise, type AssessmentDimension, type ItemDetail, type ItemTypeCode, type ItemWriteResult } from '../../endpoints';
import { EvidenceEditor, closeGuardCopy, OwnerPicker, useCloseGuard, useDirtyReport } from './ItemFormParts';
import { SubjectPicker } from './ItemSubjects';
import { ItemRelations } from './ItemRelations';
import { relationInputs, relationRowsOf, validateRelations } from './itemRelationModel';
import { picksOf, subjectsPayload, toSubjectInputs, subjectErrorText, type SubjectPick } from './subjectModel';
import { itemNoLabel, ownerText, itemTypeText } from './itemModel';
import { withFieldsSummary } from '../fieldRejection';
import {
  createInput, deriveForm, deriveInput, deriveNotice, emptyForm, itemErrorText, localErrorText, mapItemErrors, ownerLine, reviseForm, reviseInput, validateForm,
  type FormErrors, type WriteForm, type WriteMode,
} from './itemWriteModel';

const sameInput = (value: unknown, initial: unknown) => JSON.stringify(value) === JSON.stringify(initial);
const CONTENT_FIELDS = ['typeCode', 'title', 'observation', 'expected', 'analysisOpinion', 'improvement', 'changeNote'] as const;
type Banner = { kind: 'conflict' } | { kind: 'failed'; text: Text; retry?: () => void };
function failureText(outcome: ActionOutcome): Text {
  switch (outcome) {
    case 'unknown': return itemMessages.checkSave;
    case 'forbidden': return catalogMessages.forbidden;
    case 'not_found': return itemMessages.itemNotFound;
    case 'ok':
    case 'invalid':
    case 'conflict':
    case 'error':
      return catalogMessages.couldNotSaveRetry;
  }
}

export type ItemWriteTarget =
  | { mode: 'create'; ownerModelId: string }
  | { mode: 'revise'; detail: ItemDetail; viewedRevisionNo: number | null; onReload: () => void }
  | { mode: 'derive'; detail: ItemDetail; viewedRevisionNo?: number | null };

export type ItemWriteDraft = {
  form: WriteForm;
  picks: SubjectPick[];
  relations: ReturnType<typeof relationRowsOf>;
  baseVersion: string;
};

const EMPTY_DRAFT: ItemWriteDraft = { form: emptyForm(''), picks: [], relations: [], baseVersion: '' };
/** The draft as `useValidatedSubmit` sees it: its errors are keyed by control, not by draft property. */
type SubmittedDraft = ItemWriteDraft & Record<string, unknown>;

/**
 * Local error keys of a row list to drop for an edit. Row errors are keyed by index (`<prefix>.<i>` or `<prefix>.<i>.<field>`), so
 * adding or removing a row (which shifts the keys) drops every error of the list; otherwise only the edited row or field loses its error.
 */
function changedRowKeys<Row extends object>(prefix: string, listKey: string, before: readonly Row[], after: readonly Row[], keys: readonly string[]): string[] {
  const own = keys.filter(key => key === listKey || key.startsWith(`${prefix}.`));
  if (before.length !== after.length) return own;
  return own.filter(key => {
    if (key === listKey) return false;
    const [, index, field] = key.split('.');
    const was = before[Number(index)], now = after[Number(index)];
    return field === undefined ? JSON.stringify(was) !== JSON.stringify(now) : was?.[field as keyof Row] !== now?.[field as keyof Row];
  });
}

function initialDraftOf(target: ItemWriteTarget): ItemWriteDraft {
  return {
    form: target.mode === 'create' ? emptyForm(target.ownerModelId) : target.mode === 'revise' ? reviseForm(target.detail) : deriveForm(target.detail),
    picks: target.mode === 'revise' ? picksOf(target.detail.subjects) : [],
    relations: relationRowsOf(target.mode === 'revise' ? target.detail.relations : []),
    baseVersion: target.mode === 'create' ? '' : target.detail.item.version,
  };
}

export function itemWriteDraftKey(mode: WriteMode, itemId: string, viewedRevisionNo?: number | null): string {
  if (mode === 'create') return 'item:create';
  return `item:${mode}:${itemId}:${mode === 'derive' ? (viewedRevisionNo ?? 'latest') : ''}`;
}

/** Owns the drawer's session draft above the gated form so pending reads hold it without rendering the form. */
export function useItemWriteDraft(draftKey: string, target: ItemWriteTarget | null) {
  const [activation, setActivation] = useState<{ key: string; active: boolean; draft: ItemWriteDraft }>(() =>
    target === null ? { key: draftKey, active: false, draft: EMPTY_DRAFT } : { key: draftKey, active: true, draft: initialDraftOf(target) });
  if (activation.key !== draftKey || activation.active !== (target !== null)) {
    setActivation(target === null
      ? { key: draftKey, active: false, draft: EMPTY_DRAFT }
      : { key: draftKey, active: true, draft: initialDraftOf(target) });
  }
  const initialDraft = target === null ? EMPTY_DRAFT : (activation.key === draftKey && activation.active ? activation.draft : initialDraftOf(target));
  return useSessionDraft<ItemWriteDraft>(draftKey, initialDraft, { ready: target !== null, isEqual: sameInput });
}

/** Unsent assessment rationales of one Item by `rationaleSlot`. Held like the write draft: `ready: false` withholds the text without losing it. */
export function useItemRationaleDraft(itemId: string, ready: boolean) {
  return useSessionDraft<Readonly<Record<string, string>>>(`item:assess:${itemId}`, NO_RATIONALES, { ready, isEqual: sameInput });
}
const NO_RATIONALES: Readonly<Record<string, string>> = {};
export type RationaleDraft = Pick<ReturnType<typeof useItemRationaleDraft>, 0 | 1>;
/** One rationale belongs to one choice: the axis and the state it moves to. */
export const rationaleSlot = (axis: AssessmentDimension, state: string) => `${axis}:${state}`;

type WriteDraftHandle = ReturnType<typeof useItemWriteDraft>;
type Guard = ReturnType<typeof useCloseGuard>;
function WriteFormBody({ target, draftState, onReload, guard }: { target: ItemWriteTarget; draftState: WriteDraftHandle; onReload: () => void; guard: Guard }) {
  const { setPage, navigate, linkTo, toast } = usePlatform();
  const ime = useImeEnterGuard();
  const create = useMenuAction(itemCreate), revise = useMenuAction(itemRevise), derive = useMenuAction(itemDerive);
  const uid = useId();
  const mode: WriteMode = target.mode;
  const [initialDraft] = useState(() => initialDraftOf(target));
  const [draft, setDraft, { restored, discard }] = draftState;
  const { form, picks, relations, baseVersion } = draft;
  const setForm = (update: (value: WriteForm) => WriteForm) => setDraft(held => {
    const nextForm = update(held.form);
    return nextForm.modelId !== held.form.modelId ? { ...held, form: nextForm, picks: [] } : { ...held, form: nextForm };
  });
  // Relation and subject edits drop their own local errors like `set` does (#2574 C6).
  const setPicks = (next: SubjectPick[]) => { local.clearError('subjects'); setDraft(held => ({ ...held, picks: next })); };
  const setRelations = (next: typeof initialDraft.relations) => {
    for (const key of changedRowKeys('relations', 'relations', relations, next, Object.keys(local.errors))) local.clearError(key);
    setDraft(held => ({ ...held, relations: next }));
  };
  const [initialRelations] = useState(() => JSON.stringify(initialDraft.relations));
  const { t, tx, lang } = useI18n();
  const { setDiscard } = guard;
  useEffect(() => setDiscard(discard), [setDiscard, discard]);
  const ownerModelId = target.mode === 'revise' ? target.detail.item.owner.modelId : form.modelId;
  // Capture the detail snapshot when reload is requested so a restored v1 draft still waits for refetch before adopting v2+.
  const [reloadBaseDetail, setReloadBaseDetail] = useState<ItemDetail | null>(null);
  const [rejection, setRejection] = useState<{ fields: readonly FieldError[]; evidenceCount: number } | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  useLayoutEffect(() => {
    if (reloadBaseDetail !== null && target.mode === 'revise' && target.detail !== reloadBaseDetail && target.detail.item.version !== baseVersion) {
      setDraft(held => ({ ...held, baseVersion: target.detail.item.version }));
      setReloadBaseDetail(null);
      setBanner(null);
    }
  }, [reloadBaseDetail, target, baseVersion, setDraft]);
  useDirtyReport(draft, guard.markDirty, initialDraft);
  const busy = create.pending || revise.pending || derive.pending;
  const set = (patch: Partial<WriteForm>) => {
    // #2574 C6: an edited field drops its own local error; evidence errors are keyed by row, so a row edit clears that row's
    // changed fields and adding or removing a row (which shifts the keys) clears every evidence error.
    for (const key of Object.keys(patch)) {
      if (key === 'modelId' || key === 'softwareId' || key === 'ownerKind') local.clearError('owner');
      else if (key !== 'evidence') local.clearError(key);
    }
    // «관찰 사실과 기대·기준 중 하나» sits on 관찰 사실 but is answered by either field.
    if ('expected' in patch && local.errors['observation'] === itemErrorText('required_one')) local.clearError('observation');
    if (patch.evidence) for (const key of changedRowKeys('evidence', 'evidenceList', form.evidence, patch.evidence, Object.keys(local.errors))) local.clearError(key);
    // The server's row errors are keyed by the submitted index too: adding or removing a row drops them rather than shift them onto
    // another row (#3808 f: removing the row of a file that left the Item must not move its message to the next row).
    if (patch.evidence && patch.evidence.length !== form.evidence.length && rejection) setRejection({ ...rejection, fields: rejection.fields.filter(e => e.path[0] !== 'evidence') });
    setForm(f => ({ ...f, ...patch }));
  };
  const err = (key: string) => errors[key];

  const goToItem = (data: ItemWriteResult | null) => {
    if (data) navigate(linkTo('log-knowledge-item', { params: { itemId: data.id } }));
    else guard.force();
  };
  function settle<T>(res: ActionResult<T>, onOk: (data: T | null) => void) {
    if (res.outcome === 'ok') { discard(); setBanner(null); setRejection(null); guard.release(() => onOk(res.data)); return; }
    if (res.outcome === 'conflict') { setBanner({ kind: 'conflict' }); return; }
    if (res.outcome === 'invalid' && res.fieldErrors.length > 0) {
      setRejection({ fields: res.fieldErrors, evidenceCount: form.evidence.length });
      setBanner(null);
      return;
    }
    setRejection(null);
    setBanner({ kind: 'failed', text: failureText(res.outcome), ...(res.retry ? { retry: () => { const retry = res.retry; if (retry) void retry().then(next => settle(next as ActionResult<T>, onOk)).catch(() => undefined); } } : {}) });
  }
  const subjectPayloadOf = (held: SubjectPick[] = picks) => (target.mode === 'revise' ? subjectsPayload(ownerModelId, target.detail.subjects, held) : null);
  // #2574: the SDK validator checks the submitted draft and focuses the first invalid control. Its errors are keyed by control
  // (title, evidence rows…), not by draft property; server errors stay apart and clear on each submit.
  const local = useValidatedSubmit<SubmittedDraft>({
    validate: held => {
      const found: FormErrors = { ...validateForm(held.form, mode), ...(mode !== 'derive' ? validateRelations(held.relations) : {}) };
      const subjectPayload = subjectPayloadOf(held.picks);
      if (subjectPayload?.send && subjectPayload.blocked.length) found['subjects'] = itemMessages.removeMissingTargets.ko;
      return found;
    },
    onValid: () => send(),
  });
  const fields = rejection?.fields ?? [];
  const mapped = mapItemErrors(fields.filter(e => e.path[0] !== 'subjects' && e.path[0] !== 'relations'), CONTENT_FIELDS, rejection?.evidenceCount ?? 0, lang);
  const subjectErrors = fields.filter(e => e.path[0] === 'subjects');
  if (subjectErrors.length) mapped['subjects'] = subjectErrors.map(e => tx(subjectErrorText(e.code))).join(' ');
  for (const e of fields.filter(e => e.path[0] === 'relations')) {
    const key = e.path[1] !== undefined ? `relations.${e.path[1]}` : 'relations';
    mapped[key] = tx(itemMessages.checkRelations);
  }
  // Like the spec drawers' problem line: one form-level alert when the server marks fields (`subjects` announces itself).
  const errors = withFieldsSummary(mapped, ['subjects'], lang);
  for (const [key, message] of Object.entries(local.errors)) if (message) errors[key] = localErrorText(message, lang);
  const submitLocal = local.handleSubmit(draft);
  const send = () => {
    const subjectPayload = subjectPayloadOf();
    if (target.mode === 'create') {
      void create.run({ ...createInput(form), subjects: toSubjectInputs(ownerModelId, picks), relations: relationInputs(relations) }).then(res => settle(res, data => { toast(tx(itemMessages.itemCreated)); goToItem(data); })).catch(() => undefined);
    } else if (target.mode === 'revise') {
      const { detail } = target;
      void revise.run({ ...reviseInput(detail.item.id, form), ...(subjectPayload?.send ? { subjects: subjectPayload.subjects } : {}), ...(JSON.stringify(relations) !== initialRelations ? { relations: relationInputs(relations) } : {}) }, { expectedVersion: baseVersion })
        .then(res => settle(res, () => { toast(tx(itemMessages.revisionSaved)); setPage({ drawer: null, rev: null }); })).catch(() => undefined);
    } else {
      const { detail } = target;
      void derive.run(deriveInput(detail.item.id, detail.revision.revisionNo, form)).then(res => settle(res, data => { toast(tx(itemMessages.relatedCreated)); goToItem(data); })).catch(() => undefined);
    }
  };

  const latest = target.mode === 'revise' ? target.detail.item.latestRevisionNo : 0;
  return <form className="flex min-h-full flex-col gap-4" noValidate onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onSubmit={event => { if (busy || banner?.kind === 'conflict') { event.preventDefault(); return; } setRejection(null); setBanner(null); submitLocal(event); }}>
    {restored && <Callout tone="blue" title={t('sessionDraftRestoredTitle')}>{t('sessionDraftRestored')}</Callout>}
    {banner?.kind === 'conflict' && <Callout tone="amber" title={tx(commonMessages.changedFirst)}
      action={<Button type="button" size="sm" variant="secondary" onClick={() => { if (target.mode === 'revise') setReloadBaseDetail(target.detail); onReload(); }}>{tx(itemMessages.loadLatest)}</Button>}>{tx(itemMessages.keepDraft)}</Callout>}
    {banner?.kind === 'failed' && <Callout tone="red" title={tx(catalogMessages.couldNotSave)} action={banner.retry ? <Button type="button" size="sm" variant="secondary" onClick={banner.retry}>{t('retry')}</Button> : undefined}>{tx(banner.text)}</Callout>}
    {errors['form'] && <Callout tone="red" title={tx(itemMessages.checkInput)}><span role="alert">{errors['form']}</span></Callout>}
    {target.mode === 'derive' && <Callout tone="blue" title={tx(itemMessages.derive)}>{deriveNotice(target.detail.item.itemNo, target.detail.revision.revisionNo, lang)}</Callout>}
    {target.mode === 'revise' && target.viewedRevisionNo !== null && target.viewedRevisionNo !== latest && <Callout tone="amber" title={tx(itemMessages.editingLatest)}>
      {tx(itemMessages.editsLatestRevision(target.viewedRevisionNo, latest))}
    </Callout>}
    {target.mode === 'revise'
      ? <FormField id={`${uid}-owner`} label={tx(itemMessages.ownerTarget)} hint={tx(itemMessages.ownerFixed)}>{control => <p id={control.id} className="text-sm">{ownerLine(target.detail.item.owner, lang)}</p>}</FormField>
      : <OwnerPicker uid={uid} form={form} onChange={set} error={err('owner')} />}
    <div className="grid content-start gap-1.5">
      <FieldLabel id={`${uid}-typeCode-label`} required requiredMark="text" requiredText={t('requiredMark')}>{tx(itemMessages.type)}</FieldLabel>
      <RadioGroup appearance="segmented" aria-label={tx(itemMessages.type)} aria-describedby={err('typeCode') ? `${uid}-typeCode-error` : undefined} value={form.typeCode} onValueChange={next => set({ typeCode: next as ItemTypeCode })}>
        {ITEM_TYPE_CODES.map(code => <RadioGroupItem key={code} appearance="segmented" value={code}>{itemTypeText(code, lang)}</RadioGroupItem>)}
      </RadioGroup>
      {err('typeCode') && <p id={`${uid}-typeCode-error`} className="text-xs text-text-danger-label break-keep">{err('typeCode')}</p>}
    </div>
    <FormField id={`${uid}-title`} label={tx(itemMessages.title)} required requiredMark="text" requiredText={t('requiredMark')} error={err('title')}>
      {control => <Input {...control} value={form.title} onChange={e => set({ title: e.target.value })} />}
    </FormField>
    <FormField id={`${uid}-observation`} label={tx(itemMessages.observation)} error={err('observation')} hint={tx(itemMessages.observationHelp)}>
      {control => <Textarea {...control} value={form.observation} onChange={e => set({ observation: e.target.value })} />}
    </FormField>
    <FormField id={`${uid}-expected`} label={tx(itemMessages.expected)} error={err('expected')}>
      {control => <Textarea {...control} value={form.expected} onChange={e => set({ expected: e.target.value })} />}
    </FormField>
    <div data-kind="opinion" className="grid gap-1.5 rounded-md border border-dashed border-border-strong bg-surface-sunken p-3">
      <FormField id={`${uid}-analysisOpinion`} label={<>{tx(itemMessages.analysisOpinion)}<span className="ml-1.5 rounded-sm border border-border-default px-1 text-tiny font-normal text-text-muted">{tx(itemMessages.opinion)}</span></>} error={err('analysisOpinion')}>
        {control => <Textarea {...control} value={form.analysisOpinion} onChange={e => set({ analysisOpinion: e.target.value })} />}
      </FormField>
    </div>
    <FormField id={`${uid}-improvement`} label={tx(itemMessages.improvement)} error={err('improvement')}>
      {control => <Textarea {...control} value={form.improvement} onChange={e => set({ improvement: e.target.value })} />}
    </FormField>
    {target.mode === 'derive'
      ? <p className="rounded-md bg-surface-sunken p-3 text-sm text-text-secondary">{tx(itemMessages.deriveEvidence)}</p>
      : <div className="grid gap-1.5"><h3 className="text-sm font-medium text-text-primary">{tx(itemMessages.evidencePointers)}</h3><EvidenceEditor uid={uid} rows={form.evidence} onChange={evidence => set({ evidence })} errors={errors} /></div>}
    {target.mode !== 'derive' && <ItemRelations modelId={ownerModelId} softwareId={target.mode === 'revise' ? target.detail.item.owner.softwareId : form.ownerKind === 'software' ? form.softwareId || undefined : undefined} rows={relations} onChange={setRelations} errors={errors} disabled={busy} />}
    {target.mode !== 'derive' && <><SubjectPicker subjects={target.mode === 'revise' ? target.detail.subjects : undefined} modelId={ownerModelId} picks={picks} onChange={setPicks} disabled={busy} />{errors['subjects'] && <p role="alert" className="text-sm text-text-danger-label">{errors['subjects']}</p>}</>}
    {target.mode === 'revise' && <FormField id={`${uid}-changeNote`} label={tx(itemMessages.changeReason)} required requiredMark="text" requiredText={t('requiredMark')} error={err('changeNote')} hint={tx(itemMessages.changeNoteHint(ITEM_LIMITS.changeNote))}>
      {control => <Input {...control} value={form.changeNote} onChange={e => set({ changeNote: e.target.value })} />}
    </FormField>}
    <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex items-center justify-end gap-2 border-t border-border-subtle bg-surface-detail px-5 py-3">
      <Button type="button" variant="secondary" onClick={guard.request}>{t('cancel')}</Button>
      <Button type="submit" disabled={busy || banner?.kind === 'conflict'}>{busy ? tx(commonMessages.saving) : target.mode === 'revise' ? tx(itemMessages.saveRevision) : target.mode === 'derive' ? tx(itemMessages.createRelated) : tx(itemMessages.register)}</Button>
    </div>
  </form>;
}

/**
 * The create / revise / derive drawer (#1197 s3b, owner-confirmed variant A). Fact fields and the opinion field stay visibly apart;
 * revise edits the latest revision (owner read-only, 변경 사유 required), derive starts a new item from a viewed revision (no evidence).
 * A conflict keeps the form and its subjects; reload advances the version only after the new detail arrives.
 */
function ItemWriteDrawerView({ target, onClose, draftState }: { target: ItemWriteTarget; onClose: () => void; draftState: WriteDraftHandle }) {
  const { t, tx } = useI18n();
  const [, , { discard }] = draftState;
  const guard = useCloseGuard(() => { discard(); onClose(); }, closeGuardCopy(t, tx));
  useUnsavedGuard(guard.dirty && !guard.released, { leaves: 'address', onDiscard: discard });
  const title = target.mode === 'create' ? tx(modelsMessages.newItem) : target.mode === 'revise' ? tx(itemMessages.editItem) : tx(itemMessages.deriveItem);
  const id = target.mode === 'revise' ? itemNoLabel(target.detail.item.itemNo) : undefined;
  const subtitle = target.mode === 'create' ? tx(itemMessages.allTechnicalItems) : ownerText(target.detail.item.owner);
  const key = target.mode === 'revise' ? `revise:${target.detail.item.id}` : target.mode === 'derive' ? `derive:${target.detail.item.id}:${target.detail.revision.revisionNo}` : 'create';
  return <>
    <DetailDrawer key={target.mode} id={id} title={title} subtitle={subtitle} copyPage={null} onClose={guard.request} tabs={[{ id: 'form', label: tx(commonMessages.content), content: <WriteFormBody key={key} target={target} draftState={draftState} guard={guard} onReload={() => { if (target.mode === 'revise') target.onReload(); }} /> }]} />
    {guard.dialog}
  </>;
}

function LocalItemWriteDrawer({ target, onClose }: { target: ItemWriteTarget; onClose: () => void }) {
  const itemId = target.mode === 'create' ? '' : target.detail.item.id;
  const viewedRevisionNo = target.mode === 'derive' ? target.viewedRevisionNo : undefined;
  const draftState = useItemWriteDraft(itemWriteDraftKey(target.mode, itemId, viewedRevisionNo), target);
  return <ItemWriteDrawerView target={target} onClose={onClose} draftState={draftState} />;
}

/**
 * The create / revise / derive drawer (#1197 s3b, owner-confirmed variant A). Fact fields and the opinion field stay visibly apart;
 * revise edits the latest revision (owner read-only, 변경 사유 required), derive starts a new item from a viewed revision (no evidence).
 * A conflict keeps the form and its subjects; reload advances the version only after the new detail arrives.
 */
export function ItemWriteDrawer({ target, onClose, draftState }: { target: ItemWriteTarget; onClose: () => void; draftState?: WriteDraftHandle }) {
  return draftState
    ? <ItemWriteDrawerView target={target} onClose={onClose} draftState={draftState} />
    : <LocalItemWriteDrawer target={target} onClose={onClose} />;
}
