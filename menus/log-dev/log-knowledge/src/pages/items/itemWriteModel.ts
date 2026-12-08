import { commonMessages, itemMessages } from '../../messages';
/**
 * Pure model of the item write forms (#1197 s3b): form state, client checks with the server's limits (`ITEM_LIMITS`),
 * the mapping of server `invalid` paths to the form's controls, and the action inputs. No React, so it is unit-tested
 * without a DOM. Server value rules: `docs/architecture/platform-api/api/log-knowledge.md` §Item write actions.
 */
import type { Lang } from '@ap/kernel';
import type { FieldError, Text } from '@ap/contracts';
import {
  EVIDENCE_SOURCE_KINDS, ITEM_LIMITS, type EvidenceInput, type EvidenceSourceKind, type ItemCreateInput, type ItemDeriveInput, type ItemDetail, type ItemOwner,
  type ItemEvidence, type ItemReviseInput, type ItemTypeCode,
} from '../../endpoints';
import { citedFileName } from './itemModel';

/**
 * The file a carried `attachment` pointer cites (#3808 f), as the viewed Revision's read named it: still an active file of the Item, or gone
 * (never named). Only a revise carries one; the row is shown read-only and sent unchanged, so the server checks it again on publish.
 */
export type CarriedFile = { state: 'active'; name: string } | { state: 'gone' };
/** `file` is the cited file of a carried `attachment` pointer, null for a hand-typed row. */
export type EvidenceRow = { sourceKind: EvidenceSourceKind; sourceOwner: string; sourceRef: string; sourceVersion: string; contentHash: string; locator: string; note: string; file: CarriedFile | null };
export const EVIDENCE_FIELDS = ['sourceKind', 'sourceOwner', 'sourceRef', 'sourceVersion', 'contentHash', 'locator', 'note'] as const;
export type EvidenceField = (typeof EVIDENCE_FIELDS)[number];
export const emptyEvidence = (): EvidenceRow => ({ sourceKind: 'log_file', sourceOwner: '', sourceRef: '', sourceVersion: '', contentHash: '', locator: '', note: '', file: null });
/** The carried file of a read evidence pointer; null for every kind but `attachment`. */
function carriedFile(e: ItemEvidence): CarriedFile | null {
  if (e.sourceKind !== 'attachment') return null;
  const name = citedFileName(e);
  return name === null ? { state: 'gone' } : { state: 'active', name };
}
/** The server's answers to a carried `attachment` pointer whose file left the Item (or changed): the row's own message, not a field's. */
const FILE_LEFT_CODES: readonly string[] = ['attachment_not_on_item', 'hash_mismatch'];

export type WriteMode = 'create' | 'revise' | 'derive';
export type WriteForm = {
  ownerKind: 'model' | 'software'; modelId: string; softwareId: string;
  typeCode: ItemTypeCode; title: string; observation: string; expected: string; analysisOpinion: string; improvement: string;
  changeNote: string; evidence: EvidenceRow[];
};
export const emptyForm = (ownerModelId = ''): WriteForm => ({
  ownerKind: 'model', modelId: ownerModelId, softwareId: '', typeCode: 'anomaly', title: '', observation: '', expected: '', analysisOpinion: '', improvement: '', changeNote: '', evidence: [],
});

/** Revise prefill: the latest revision's text and evidence (the owner is not editable and is not part of the form). */
export function reviseForm(detail: ItemDetail): WriteForm {
  const r = detail.revision;
  return {
    ...emptyForm(), typeCode: r.typeCode, title: r.title, observation: r.observation ?? '', expected: r.expected ?? '', analysisOpinion: r.analysisOpinion ?? '', improvement: r.improvement ?? '',
    evidence: r.evidence.map(e => ({
      sourceKind: (e.sourceKind as EvidenceSourceKind), sourceOwner: e.sourceOwner, sourceRef: e.sourceRef, sourceVersion: e.sourceVersion ?? '', contentHash: e.contentHash ?? '', locator: e.locator ?? '', note: e.note ?? '',
      file: carriedFile(e),
    })),
  };
}
/** Derive prefill: type, title, opinion and improvement of the viewed revision; the facts, the owner and the evidence start empty. */
export const deriveForm = (detail: ItemDetail): WriteForm => ({
  ...emptyForm(), typeCode: detail.revision.typeCode, title: detail.revision.title, analysisOpinion: detail.revision.analysisOpinion ?? '', improvement: detail.revision.improvement ?? '',
});

export const deriveNotice = (itemNo: number, revisionNo: number, lang: Lang = 'ko'): string => itemMessages.deriveNotice(itemNo, revisionNo)[lang];

const length = (value: string): number => [...value].length;
const FIELD_LABEL: Record<string, Text> = {
  owner: itemMessages.ownerTarget, ownerModelId: commonMessages.model, ownerSoftwareId: commonMessages.swVersion, typeCode: itemMessages.type, title: itemMessages.title, observation: itemMessages.observation, expected: itemMessages.expected,
  analysisOpinion: itemMessages.analysisOpinion, improvement: itemMessages.improvement, changeNote: itemMessages.changeReason, evidence: commonMessages.evidence, id: itemMessages.item, sourceItemId: itemMessages.sourceItem, sourceRevisionNo: itemMessages.sourceRevision, dimension: itemMessages.assessmentAxis, newState: itemMessages.newState, rationale: itemMessages.reason,
};

/** Message of one server/client error code. */
export function itemErrorText(code: string, lang: Lang = 'ko'): string {
  switch (code) {
    case 'required': return itemMessages.required[lang];
    case 'required_one': return itemMessages.observationRequired[lang];
    case 'too_long': return itemMessages.tooLong[lang];
    case 'malformed': return itemMessages.malformed[lang];
    case 'bad_kind': return itemMessages.badEvidenceKind[lang];
    case 'not_found': return itemMessages.missing[lang];
    case 'inactive': return itemMessages.inactiveEntry[lang];
    case 'archived': return itemMessages.archivedReadOnly[lang];
    case 'unchanged': return itemMessages.unchangedState[lang];
    case 'invalid_state': return itemMessages.invalidState[lang];
    case 'attachment_not_on_item': case 'hash_mismatch': return itemMessages.fileLeftItem[lang];
    default: return itemMessages.unknownItemError(code)[lang];
  }
}

export type FormErrors = Record<string, string>;

/** The submit hook retains validation strings. Korean is the stable lookup key when the language changes mid-edit. */
const localErrorCopy = new Map([
  itemMessages.required, itemMessages.observationRequired, itemMessages.tooLong, itemMessages.badEvidenceKind,
  itemMessages.ownerRequired, itemMessages.softwareRequired, itemMessages.relationLimit,
  itemMessages.eventKeysRequired, itemMessages.sameEvent, itemMessages.duplicateRelation, itemMessages.removeMissingTargets, itemMessages.fileLeftItem,
].map(text => [text.ko as string, text]));
export const localErrorText = (message: string, lang: Lang = 'ko'): string => localErrorCopy.get(message)?.[lang] ?? message;
/** Control keys: a content field, `owner`, `evidenceList`, `evidence.<index>.<field>`, `form` (a visible form error for what no control owns). */
export const evidenceKey = (index: number, field: EvidenceField | string): string => `evidence.${index}.${field}`;

/**
 * Server `invalid` paths → controls. `evidence.<i>.<field>` goes to that row's control (a file that left the Item to the row itself),
 * `owner`/`ownerModelId`/`ownerSoftwareId` to the owner
 * controls, `evidence` itself (the cap) to the list; anything else lands on a visible form error naming its path. One message per key, first wins.
 * `known` lists the content fields the active form shows.
 */
export function mapItemErrors(errors: readonly FieldError[], known: readonly string[], evidenceCount: number, lang: Lang = 'ko'): FormErrors {
  const out: FormErrors = {};
  const put = (key: string, code: string) => { out[key] ??= itemErrorText(code, lang); };
  for (const { path, code } of errors) {
    const [head = '', second, third] = path;
    if (head === 'evidence' && second !== undefined) {
      const index = Number(second);
      if (Number.isInteger(index) && index >= 0 && index < evidenceCount && FILE_LEFT_CODES.includes(code)) { put(`evidence.${index}`, code); continue; }
      if (Number.isInteger(index) && index >= 0 && index < evidenceCount && (EVIDENCE_FIELDS as readonly string[]).includes(third ?? '')) { put(evidenceKey(index, third!), third === 'sourceKind' && code === 'malformed' ? 'bad_kind' : code); continue; }
      if (Number.isInteger(index) && index >= 0 && index < evidenceCount) { put(`evidence.${index}`, code); continue; }
    } else if (head === 'evidence') { put('evidenceList', code); continue; }
    else if (head === 'owner' || head === 'ownerModelId' || head === 'ownerSoftwareId') { put('owner', code); continue; }
    else if (known.includes(head)) { put(head, code); continue; }
    const where = path.map((part, i) => (i === 0 ? FIELD_LABEL[part]?.[lang] ?? part : part)).join(' › ');
    out['form'] ??= `${where || itemMessages.input[lang]}: ${itemErrorText(code, lang)}`;
  }
  return out;
}

const textError = (value: string, max: number, lang: Lang): string | null => (length(value) > max ? itemErrorText('too_long', lang) : null);

/** The client's checks, with the server's limits; the server stays the authority (blank-only text counts as empty here as there). */
export function validateForm(form: WriteForm, mode: WriteMode, lang: Lang = 'ko'): FormErrors {
  const out: FormErrors = {};
  const put = (key: string, message: string | null) => { if (message !== null) out[key] ??= message; };
  if (mode !== 'revise') {
    put('owner', form.modelId === '' ? itemMessages.ownerRequired[lang] : form.ownerKind === 'software' && form.softwareId === '' ? itemMessages.softwareRequired[lang] : null);
  }
  put('title', form.title.trim() === '' ? itemErrorText('required', lang) : textError(form.title, ITEM_LIMITS.title, lang));
  for (const field of ['observation', 'expected', 'analysisOpinion', 'improvement'] as const) put(field, textError(form[field], ITEM_LIMITS.body, lang));
  if (form.observation.trim() === '' && form.expected.trim() === '') put('observation', itemErrorText('required_one', lang));
  if (mode === 'revise') put('changeNote', form.changeNote.trim() === '' ? itemErrorText('required', lang) : textError(form.changeNote, ITEM_LIMITS.changeNote, lang));
  if (mode !== 'derive') {
    form.evidence.forEach((row, i) => {
      // A carried file pointer is sent as read (nothing in it is typed); a file that left the Item blocks the publish until the row goes.
      if (row.file?.state === 'gone') { put(`evidence.${i}`, itemMessages.fileLeftItem[lang]); return; }
      if (row.file) return;
      if (!(EVIDENCE_SOURCE_KINDS as readonly string[]).includes(row.sourceKind)) out[evidenceKey(i, 'sourceKind')] ??= itemErrorText('bad_kind', lang);
      put(evidenceKey(i, 'sourceOwner'), row.sourceOwner.trim() === '' ? itemErrorText('required', lang) : textError(row.sourceOwner, ITEM_LIMITS.evidenceField, lang));
      put(evidenceKey(i, 'sourceRef'), row.sourceRef.trim() === '' ? itemErrorText('required', lang) : textError(row.sourceRef, ITEM_LIMITS.evidenceField, lang));
      for (const field of ['sourceVersion', 'contentHash', 'locator'] as const) put(evidenceKey(i, field), textError(row[field], ITEM_LIMITS.evidenceField, lang));
      put(evidenceKey(i, 'note'), textError(row.note, ITEM_LIMITS.evidenceNote, lang));
    });
    if (form.evidence.length > ITEM_LIMITS.evidence) put('evidenceList', itemErrorText('too_long', lang));
  }
  return out;
}

const orNull = (value: string): string | null => (value.trim() === '' ? null : value);
const evidenceInput = (row: EvidenceRow): EvidenceInput => ({
  sourceKind: row.sourceKind, sourceOwner: row.sourceOwner, sourceRef: row.sourceRef, sourceVersion: orNull(row.sourceVersion), contentHash: orNull(row.contentHash), locator: orNull(row.locator), note: orNull(row.note),
});
const contentInput = (form: WriteForm) => ({
  typeCode: form.typeCode, title: form.title, observation: orNull(form.observation), expected: orNull(form.expected), analysisOpinion: orNull(form.analysisOpinion), improvement: orNull(form.improvement),
});
const ownerInput = (form: WriteForm) => (form.ownerKind === 'software' ? { ownerSoftwareId: form.softwareId } : { ownerModelId: form.modelId });

export const createInput = (form: WriteForm): ItemCreateInput => ({ ...ownerInput(form), ...contentInput(form), evidence: form.evidence.map(evidenceInput) });
export const reviseInput = (id: string, form: WriteForm): ItemReviseInput => ({ id, ...contentInput(form), evidence: form.evidence.map(evidenceInput), changeNote: form.changeNote });
/** `itemDerive` accepts no evidence. */
export const deriveInput = (sourceItemId: string, sourceRevisionNo: number, form: WriteForm): ItemDeriveInput => ({ sourceItemId, sourceRevisionNo, ...ownerInput(form), ...contentInput(form) });

export const ownerLine = (owner: ItemOwner, lang: Lang = 'ko'): string =>
  (owner.kind === 'software' ? itemMessages.ownerSoftwareLine(owner.modelName, String(owner.versionLabel)) : itemMessages.ownerModelLine(owner.modelName))[lang];
