/** Client-safe mirrors of the merged X-b/X-c wire contracts. Source bodies stay in request-local UI state. */
import { defineAction, defineEndpoint, menuPermission } from '@ap/contracts';

export const INVESTIGATE_PERMISSION = menuPermission('explorer:investigate');
export const HANDOFF_PERMISSION = menuPermission('explorer:handoff');
export type SampleSet = { sourceOwner: string; files: { fileRef: string; order: number; sha256: string }[] };
export type SourceQuery = { text?: string; logType?: string; module?: string; event?: string; context?: Record<string, string> };
export type SourceRow = { fileRef: string; fileOrder: number; line: number; text: string; truncated: boolean; timestamp: string | null; timeReversal: boolean; synthetic: boolean };
export type EvidenceRef = { fileRef: string; line: number; fileSha256: string; note?: string };
/** Maximum stored evidence locations per investigation; pinned to server EVIDENCE_REFS_MAX by menu-source-row-drift.test.ts. */
export const EVIDENCE_REFS_MAX = 100;
export type SourceState = 'ok' | 'partial' | 'truncated' | 'unsupported' | 'permission_denied' | 'source_absent';
export type SourceAnswer = { state: SourceState; reason: string | null; synthetic: boolean; label: string | null };
export type RecordsPage = SourceAnswer & { rows: SourceRow[]; nextCursor: string | null; partial: boolean; truncated: boolean };
export type WindowPage = SourceAnswer & { rows: SourceRow[]; truncated: boolean };
export type ParsedLine = SourceAnswer & { extractedFields: Record<string, string> | null; parserIn: string | null; parserOut: string | null; truncated: boolean };
export type PeriodRow = { fileRef: string; startLine: number; endLine: number | null; state: string; incomplete: boolean; synthetic: boolean };
export type PeriodsPage = SourceAnswer & { rows: PeriodRow[]; nextCursor: string | null };
export type PagedRead = { sampleSet: SampleSet; query: SourceQuery; cursor: string | null; limit: number };
export type InvestigationFilters = Record<string, string | number | boolean | null | (string | number | boolean | null)[]>;
export type InvestigationSummary = { id: string; title: string; origin: 'standalone' | 'round'; roundId: string | null; status: 'open' | 'archived'; version: string; evidenceCount: number; createdAt: string; updatedAt: string };
export type Investigation = Omit<InvestigationSummary, 'evidenceCount'> & { filters: InvestigationFilters; sampleSet: SampleSet | null; sampleSetState: 'inline' | 'round' | 'round_unavailable'; canInvestigate: boolean; handoff: { round: boolean; knowledgeDraft: boolean }; evidence: { ref: EvidenceRef; state: { code: 'available' } | { code: 'no_access'; reason: string }; sourceAccess: 'unchecked' }[] };
const read = <P, T>(name: string, paramKeys: Record<keyof P & string, true>) => defineEndpoint<P, T>({ id: `logExplorer.${name}`, menuId: 'log-explorer', paramKeys, permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false });
export const investigationsEndpoint = read<{ status?: 'open' | 'archived'; page: number; pageSize: number }, { rows: InvestigationSummary[]; total: number }>('investigations', { status: true, page: true, pageSize: true });
export const investigationDetailEndpoint = read<{ investigationId: string }, Investigation | null>('investigationDetail', { investigationId: true });
export const recordsEndpoint = read<PagedRead, RecordsPage>('records', { sampleSet: true, query: true, cursor: true, limit: true });
export const windowEndpoint = read<{ sourceOwner: string; fileRef: string; line: number; before: number; after: number; roundId?: string }, WindowPage>('window', { sourceOwner: true, fileRef: true, line: true, before: true, after: true, roundId: true });
export const parsedEndpoint = read<{ sourceOwner: string; fileRef: string; line: number }, ParsedLine>('parsed', { sourceOwner: true, fileRef: true, line: true });
export const periodsEndpoint = read<PagedRead, PeriodsPage>('periods', { sampleSet: true, query: true, cursor: true, limit: true });
export type HandoffCheck = { state: 'ok' | 'source_forbidden' | 'source_unavailable'; refs: { fileRef: string; line: number; status: 'ok' | 'hash_mismatch' | 'unresolved' }[] };
export type HandoffRoundModel = { roundModel: RoundDraftModel | null };
export type HandoffDraft = { draftId: string; title: string; ownerLabel: string; status: string; evidenceCount: number; version: string; updatedAt: string };
export type HandoffModel = { id: string; code: string; name: string; vendorName: string; active: boolean };
export type RoundDraftModel = Pick<HandoffModel, 'id' | 'code' | 'name'>;
export type HandoffSoftware = { id: string; versionLabel: string; name: string; active: boolean };
const handoffRead = <P, T>(name: string, paramKeys: Record<keyof P & string, true>) => defineEndpoint<P, T>({ id: `logExplorer.${name}`, menuId: 'log-explorer', paramKeys, permission: HANDOFF_PERMISSION, requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false });
export const handoffCheckEndpoint = handoffRead<{ investigationId: string; ref?: Pick<EvidenceRef, 'fileRef' | 'line'> }, HandoffCheck | null>('handoffCheck', { investigationId: true, ref: true });
export const handoffRoundModelEndpoint = handoffRead<{ investigationId: string }, HandoffRoundModel>('handoffRoundModel', { investigationId: true });
export const handoffDraftsEndpoint = handoffRead<Record<string, never>, { rows: HandoffDraft[] }>('handoffDrafts', {});
export const handoffModelsEndpoint = handoffRead<{ q: string | null; page: number; pageSize: number }, { rows: HandoffModel[]; total: number }>('handoffModels', { q: true, page: true, pageSize: true });
export const handoffSoftwareEndpoint = handoffRead<{ modelId: string }, HandoffSoftware[]>('handoffSoftware', { modelId: true });
export const explorerEndpoints = [investigationsEndpoint, investigationDetailEndpoint, recordsEndpoint, windowEndpoint, parsedEndpoint, periodsEndpoint, handoffCheckEndpoint, handoffRoundModelEndpoint, handoffDraftsEndpoint, handoffModelsEndpoint, handoffSoftwareEndpoint] as const;
const write = <I, T>(name: string, inputKeys: Record<keyof I & string, true>, concurrency: 'none' | 'version', permission: typeof INVESTIGATE_PERMISSION | typeof HANDOFF_PERMISSION = INVESTIGATE_PERMISSION) => defineAction<I, T>({ id: `logExplorer.${name}`, menuId: 'log-explorer', inputKeys, permission, requiresScope: false, concurrency, invalidates: [investigationsEndpoint, investigationDetailEndpoint] });
export type CreateInput = { title: string; origin: 'standalone'; sampleSet: SampleSet; roundId?: never } | { title: string; origin: 'round'; roundId: string; sampleSet?: never };
export const investigationCreate = write<CreateInput, { id: string; version: string }>('investigationCreate', { title: true, origin: true, sampleSet: true, roundId: true }, 'none');
export const investigationUpdate = write<{ id: string; title?: string; filters?: InvestigationFilters }, { version: string }>('investigationUpdate', { id: true, title: true, filters: true }, 'version');
export const evidenceAdd = write<{ id: string; ref: EvidenceRef }, { version: string }>('evidenceAdd', { id: true, ref: true }, 'version');
export const evidenceRemove = write<{ id: string; ref: Pick<EvidenceRef, 'fileRef' | 'line'> }, { version: string }>('evidenceRemove', { id: true, ref: true }, 'version');
export const investigationArchive = write<{ id: string }, { version: string }>('investigationArchive', { id: true }, 'version');
export type HandoffRef = Pick<EvidenceRef, 'fileRef' | 'line' | 'fileSha256'>;
export type HandoffTarget = { kind: 'round'; roundId: string }
  | { kind: 'knowledgeDraft'; mode: 'create'; owner: { modelId: string } | { softwareId: string }; title: string; observation: string }
  | { kind: 'knowledgeDraft'; mode: 'append'; draftId: string; draftExpectedVersion: string };
export type HandoffInput = { id: string; refs: HandoffRef[]; target: HandoffTarget; add?: HandoffRef };
export type HandoffResult = { targetKind: 'round'; targetId: string; handedOff: number; alreadyAttached: number; byStatus: { match: number; hash_mismatch: number; unresolved: number } }
  | { targetKind: 'knowledgeDraft'; targetId: string; handedOff: number; draftVersion: string };
export const evidenceHandoff = defineAction<HandoffInput, HandoffResult>({
  id: 'logExplorer.evidenceHandoff',
  menuId: 'log-explorer',
  inputKeys: { id: true, refs: true, target: true, add: true },
  permission: HANDOFF_PERMISSION,
  requiresScope: false,
  concurrency: 'version',
  invalidates: [investigationsEndpoint, investigationDetailEndpoint, handoffCheckEndpoint],
});
export const explorerActions = [investigationCreate, investigationUpdate, evidenceAdd, evidenceRemove, investigationArchive, evidenceHandoff] as const;
export { isUuid } from '@ap/contracts';
