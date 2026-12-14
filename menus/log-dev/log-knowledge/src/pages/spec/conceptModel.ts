/**
 * Pure view model of the concept mapping review (#1196 e, design v0.6 §15.4 / §15.6): grouping and sorting of mappings,
 * Korean/English words (the wire words `equivalent` / `related` are never shown), the reject-reason rule, the version
 * conflict recovery and the field-error texts. No JSX, no hooks.
 */
import type { ActionResult, FieldError } from '@ap/contracts';
import { CONCEPT_LIMITS, conceptRefusalRefresh, type ConceptKind, type ConceptMappingRow, type ConceptRelation, type ConceptReviewState, type ConceptSuggestion } from '../../endpoints';
import { commonMessages, specMessages } from '../../messages';

export type Words = { ko: string; en: string };
export const CONCEPT_RELATION_LABEL: Record<ConceptRelation, Words> = { equivalent: specMessages.sameConcept, related: specMessages.relatedConcept };
export const CONCEPT_STATE_LABEL: Record<ConceptReviewState, Words> = { proposed: specMessages.awaitingReview, confirmed: specMessages.mappingConfirmed, rejected: specMessages.mappingRejected };
export const CONCEPT_ORIGIN_LABEL: Record<ConceptMappingRow['origin'], Words> = { human: specMessages.proposedByAPerson, similarity: specMessages.proposedBySimilarity };
export const CONCEPT_TARGET_STATE_LABEL: Record<ConceptMappingRow['targetState'], Words> = { present: specMessages.inTheCurrentSpecification, target_gone: commonMessages.targetGone };
export const CONCEPT_KIND_LABEL: Record<ConceptKind, Words> = { module: specMessages.module, event: specMessages.eventKind };
export const REJECT_REASON_MAX = CONCEPT_LIMITS.rejectReason;

const STATE_RANK: Record<ConceptReviewState, number> = { proposed: 0, confirmed: 1, rejected: 2 };
/** Proposed queue first, then confirmed, then rejected; newest proposal first inside a state; `id` ends every tie. */
export const compareMappings = (a: ConceptMappingRow, b: ConceptMappingRow): number =>
  STATE_RANK[a.reviewState] - STATE_RANK[b.reviewState] || b.proposedAt.localeCompare(a.proposedAt) || a.id.localeCompare(b.id);
export const sortMappings = (rows: readonly ConceptMappingRow[]): ConceptMappingRow[] => [...rows].sort(compareMappings);
export const proposedQueue = (rows: readonly ConceptMappingRow[]): ConceptMappingRow[] => sortMappings(rows.filter(r => r.reviewState === 'proposed'));

export type ConceptCounts = Record<ConceptReviewState, number> & { total: number };
const emptyCounts = (): ConceptCounts => ({ proposed: 0, confirmed: 0, rejected: 0, total: 0 });
/** Rows per target (Event or Module key) by review state: the count beside each Event of the tree. */
export function countsByTarget(rows: readonly ConceptMappingRow[]): Map<string, ConceptCounts> {
  const out = new Map<string, ConceptCounts>();
  for (const r of rows) { const c = out.get(r.targetKey) ?? emptyCounts(); c[r.reviewState] += 1; c.total += 1; out.set(r.targetKey, c); }
  return out;
}
/** The Event-filtered concept tab (`event=<targetKey>`): that target's rows; no key = every row. */
export const filterByTarget = (rows: readonly ConceptMappingRow[], targetKey: string | null): ConceptMappingRow[] =>
  targetKey ? rows.filter(r => r.targetKey === targetKey) : [...rows];

export type ConceptGroup = { conceptId: string; conceptLabel: string; kind: ConceptKind; rows: ConceptMappingRow[]; counts: ConceptCounts; hasProposed: boolean; hasGone: boolean };
/** Rows grouped by concept; groups with a proposed row come first (the queue), then by label. */
export function groupByConcept(rows: readonly ConceptMappingRow[]): ConceptGroup[] {
  const map = new Map<string, ConceptGroup>();
  for (const r of sortMappings(rows)) {
    const g = map.get(r.conceptId) ?? { conceptId: r.conceptId, conceptLabel: r.conceptLabel, kind: r.kind, rows: [], counts: emptyCounts(), hasProposed: false, hasGone: false };
    g.rows.push(r); g.counts[r.reviewState] += 1; g.counts.total += 1;
    g.hasProposed ||= r.reviewState === 'proposed'; g.hasGone ||= r.targetState === 'target_gone';
    map.set(r.conceptId, g);
  }
  return [...map.values()].sort((a, b) => Number(b.hasProposed) - Number(a.hasProposed) || a.conceptLabel.localeCompare(b.conceptLabel) || a.conceptId.localeCompare(b.conceptId));
}

/** A `target_gone` row can be rejected but never confirmed (the server re-checks the key at confirm time). */
export const canConfirm = (r: ConceptMappingRow): boolean => r.reviewState === 'proposed' && r.targetState === 'present';
export const canReject = (r: ConceptMappingRow): boolean => r.reviewState !== 'rejected';

export type MappingLabels = { relation: Words; state: Words; origin: Words; targetState: Words; targetName: string; gone: boolean; score: number | null };
export function mappingLabels(r: ConceptMappingRow): MappingLabels {
  return { relation: CONCEPT_RELATION_LABEL[r.relationKind], state: CONCEPT_STATE_LABEL[r.reviewState], origin: CONCEPT_ORIGIN_LABEL[r.origin], targetState: CONCEPT_TARGET_STATE_LABEL[r.targetState], targetName: r.targetName ?? r.targetKey, gone: r.targetState === 'target_gone', score: r.origin === 'similarity' ? r.similarityScore : null };
}

export type ReviewAction = 'confirm' | 'reject';
export type ReviewDraft = { ok: true; reason: string | null } | { ok: false; error: 'required' | 'too_long' };
/** A reason is needed (≥ 1 character after trimming, ≤ 500 code points) only when rejecting; a confirm sends none. */
export function reviewDraft(action: ReviewAction, reason: string): ReviewDraft {
  if (action === 'confirm') return { ok: true, reason: null };
  const text = reason.trim();
  if (text === '') return { ok: false, error: 'required' };
  if ([...text].length > REJECT_REASON_MAX) return { ok: false, error: 'too_long' };
  return { ok: true, reason: text };
}

export type ReviewOutcome =
  | { kind: 'done' }
  | { kind: 'conflict'; keepReason: true; message: Words }
  | { kind: 'invalid'; fieldErrors: Record<string, Words> }
  | { kind: 'refresh'; message: Words }
  | { kind: 'failed'; message: Words };
/** What the drawer does with a write answer. A conflict keeps the typed reason and asks for a re-read before retrying. */
export function reviewOutcome(result: Pick<ActionResult<unknown>, 'outcome' | 'fieldErrors'>): ReviewOutcome {
  switch (result.outcome) {
    case 'ok': return { kind: 'done' };
    case 'conflict': return { kind: 'conflict', keepReason: true, message: specMessages.reviewWriteConflict };
    case 'invalid': return result.fieldErrors.some(error => conceptRefusalRefresh.codes.some(code => code === error.code))
      ? { kind: 'refresh', message: specMessages.reviewTargetNotFound }
      : { kind: 'invalid', fieldErrors: conceptFieldErrors(result.fieldErrors) };
    case 'forbidden': return { kind: 'refresh', message: specMessages.specWriteDenied };
    case 'not_found': return { kind: 'refresh', message: specMessages.reviewTargetNotFound };
    case 'unknown': return { kind: 'refresh', message: specMessages.conceptResultUnknown };
    case 'error': return { kind: 'failed', message: specMessages.conceptResultUnknown };
  }
}

export type ConflictRecovery =
  | { status: 'row_missing' }
  | { status: 'already_decided'; row: ConceptMappingRow }
  | { status: 'retry'; row: ConceptMappingRow; version: string };
/** After a `conflict`: find the row again in the re-read list. Still proposed = retry with its new version; decided meanwhile = show that. */
export function recoverConflict(stale: Pick<ConceptMappingRow, 'id'>, fresh: readonly ConceptMappingRow[]): ConflictRecovery {
  const row = fresh.find(r => r.id === stale.id);
  if (!row) return { status: 'row_missing' };
  return row.reviewState === 'proposed' ? { status: 'retry', row, version: String(row.version) } : { status: 'already_decided', row };
}

const CODE_TEXT: Record<string, Words> = {
  required: commonMessages.fieldRequired,
  too_long: specMessages.valueTooLong,
  malformed: specMessages.checkTheFormat,
  required_one: specMessages.chooseOneConcept,
  same_target: specMessages.sameTargetPair,
  not_found: specMessages.notFound,
  none_published: specMessages.noReleasedSpecification,
  kind_mismatch: specMessages.conceptKindMismatch,
  already_mapped: specMessages.targetAlreadyMapped,
  already_rejected: specMessages.rejectedPairExcludedFromProposals,
  already_confirmed: specMessages.equivalentMappingConfirmed,
};
/** Field errors keyed by wire path (`pairWith.target`), with texts for the closed code vocabulary. */
export function conceptFieldErrors(errors: readonly FieldError[]): Record<string, Words> {
  const out: Record<string, Words> = {};
  for (const e of errors) out[e.path.join('.')] ??= CODE_TEXT[e.code] ?? commonMessages.invalid;
  return out;
}

/** Computed pairs already represented by stored mappings appear only once in the review queue. */
export function unmappedSuggestions(rows: readonly ConceptMappingRow[], suggestions: readonly ConceptSuggestion[]): ConceptSuggestion[] {
  return suggestions.filter(s => !rows.some(r => r.modelId === s.source.modelId && r.targetKey === s.source.targetKey && rows.some(p => p.conceptId === r.conceptId && p.modelId === s.candidate.modelId && p.targetKey === s.candidate.targetKey)));
}
