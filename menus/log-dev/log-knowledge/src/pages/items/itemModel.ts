import { isUuid, type EvidenceFile, type EvidenceSourceKind } from '../../endpoints';
/**
 * Pure model of the item screens (#1197 s2): vocabulary labels (ADR-0109), the item number and owner wording, the
 * default list filter and the `rev` page-key rule. No React, so it is unit-tested without a DOM and node s3 reuses it.
 */
import { encodeFilterParams, type ColumnFilter, type Text } from '@ap/contracts';
import { formatListTime, type Lang } from '@ap/kernel';
import {
  ITEM_TYPE_LABEL, PROCESSING_LABEL, PUBLICATION_LABEL, VERIFICATION_LABEL,
  type ItemOwner, type ItemRow, type ItemTypeCode, type ProcessingState, type PublicationState, type VerificationState,
} from '../../endpoints';
import { itemBadgeMessages, itemMessages, modelsMessages } from '../../messages';
import { itemStateMessages } from '../../itemStateMessages';

export { ITEM_TYPE_LABEL, PROCESSING_LABEL, PUBLICATION_LABEL, VERIFICATION_LABEL };

/** The three state axes of an item. They are never merged (ADR-0109, design §7.2): each has its own label and badge. */
export type Axis = 'publication' | 'verification' | 'processing';
export const AXIS_LABEL: Record<Axis, string> = {
  publication: itemBadgeMessages.axis.publication.ko,
  verification: itemBadgeMessages.axis.verification.ko,
  processing: itemBadgeMessages.axis.processing.ko,
};

export function stateLabel(axis: Axis, value: string, lang: Lang = 'ko'): string {
  const table: Record<string, Text> = itemStateMessages[axis];
  return table[value]?.[lang] ?? value;
}
export const itemTypeText = (code: string, lang: Lang = 'ko'): string => (itemStateMessages.type as Record<string, Text>)[code]?.[lang] ?? code;

export const typeLabel = (code: string): string => itemTypeText(code);

/** `KI-<n>`, the number users search and speak by. */
export const itemNoLabel = (itemNo: number): string => `KI-${itemNo}`;

/** 「MX-200」 for a model-owned item, 「MX-200 / v3.2.1」 for a SW-owned one. */
export const ownerText = (owner: ItemOwner): string => (owner.kind === 'software' ? `${owner.modelName} / ${owner.versionLabel}` : owner.modelName);
export const ownerKindText = (owner: Pick<ItemOwner, 'kind'>, lang: Lang = 'ko'): string => itemBadgeMessages.ownerKind[owner.kind][lang];

/** An item the default list hides: only an explicit 발행 상태 condition shows it, so the row stays visible but muted. */
export const isRowMuted = (row: Pick<ItemRow, 'publicationState'>): boolean => row.publicationState !== 'published';

/** The pinned 발행 상태 filter the list opens with. */
export const PUBLISHED_ONLY: ColumnFilter = { id: 'publicationState', op: 'in', value: ['published'] };
export const defaultFilterParams = (): string[] => encodeFilterParams([PUBLISHED_ONLY]);

/** Model ids of the address's `ownerModelId in [...]` conditions (raw `filter` params `id:op:v1~v2`); anything else is ignored. */
export function chosenOwnerModelIds(rawFilters: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of rawFilters) {
    const [id, op, value] = raw.split(':', 3) as [string, string | undefined, string | undefined];
    if (id !== 'ownerModelId' || op !== 'in' || !value) continue;
    for (const v of value.split('~')) if (isUuid(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Page key `rev`: a positive integer revision number up to the server's inclusive bound (`REVISION_NO_MAX`, item-endpoints.ts); an absent key reads the latest. */
export const REVISION_NO_MAX = 1_000_000;
export const isRevisionParam = (raw: string): boolean => /^[1-9]\d{0,6}$/.test(raw) && Number(raw) <= REVISION_NO_MAX;
export const revisionOf = (raw: string | null): number | null => (raw !== null && isRevisionParam(raw) ? Number(raw) : null);

/** A server instant for the viewer: kernel list notation (06 kernel §6.3) in the viewer's zone, never a slice of the ISO text. */
export const instantText = (iso: string, timeZone?: string): string => formatListTime(iso, { timeZone });

export type { ItemTypeCode, ProcessingState, PublicationState, VerificationState };

/** Korean label of an evidence source kind; an unknown kind shows as sent. */
export const EVIDENCE_KIND_LABEL: Record<EvidenceSourceKind, Text> = { log_file: itemMessages.logFile, spec: modelsMessages.spec, image: itemMessages.image, validation_run: itemMessages.validationRun, other: itemMessages.other, attachment: itemMessages.attachmentEvidence };
export const evidenceKindLabel = (kind: string, lang: Lang = 'ko'): string => (EVIDENCE_KIND_LABEL as Record<string, Text>)[kind]?.[lang] ?? kind;

/** The rows an `attachment` pointer cites (#3808 f): its `locator` is `[<sheet>!]<from>[-<to>]` (the server's row-span rule). */
export type RowSpan = { sheet: string | null; from: number; to: number };
const ROW_SPAN = /^(?:(?<sheet>[^!]+)!)?(?<from>[1-9]\d*)(?:-(?<to>[1-9]\d*))?$/;
/** The row span of a locator, or null when it is not one (the caller then shows the locator as sent). */
export function parseRowSpan(locator: string): RowSpan | null {
  const groups = ROW_SPAN.exec(locator)?.groups;
  if (!groups) return null;
  const from = Number(groups.from);
  const to = groups.to === undefined ? from : Number(groups.to);
  return to < from ? null : { sheet: groups.sheet ?? null, from, to };
}
/** «Sheet1 · 3–7행», «3–7행», «3행». */
export function rowSpanText(span: RowSpan): Text {
  const rows = itemMessages.rowSpan(span.from, span.to);
  return span.sheet === null ? rows : itemMessages.sheetRows(span.sheet, rows);
}
/** The rows a locator cites, or the locator as sent when it is not a row span (never dropped). */
export function rowsText(locator: string, tx: (text: Text) => string): string {
  const span = parseRowSpan(locator);
  return span === null ? locator : tx(rowSpanText(span));
}
/** The name of the file an `attachment` pointer cites while it is an active file of the Item; null once it is gone (a gone file is not named). */
export const citedFileName = (file: Partial<EvidenceFile>): string | null => (file.deleted === false && typeof file.fileName === 'string' ? file.fileName : null);
