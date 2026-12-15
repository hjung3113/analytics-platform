import type { DIAGNOSTIC_ITEM_ORIGINS } from './enums/log-lifecycle.js';

export type OpinionEvidence = { fileRef: string; line: number; fileSha256: string };
export type OpinionScale = { grades: { key: string; label: string }[]; marks: { key: string; label: string }[] };

/** `logLifecycle.evidenceStates` keeps the excerpt and Source axes independent and body-free. */
export type ExcerptState = 'not_submitted' | 'not_loaded' | 'no_permission' | 'unknown';
export type SourceState = 'no_permission' | 'hash_mismatch' | 'not_checked';
export type EvidenceStateRow = { ruleResultId: string; evidenceIndex: number; evidenceRef: OpinionEvidence; excerptState: ExcerptState; sourceState: SourceState };

export type DiagnosticBodyState = 'live' | 'erased_retention' | 'erased_admin';
export type DiagnosticIdentity = { producer: string; itemKey: string; origin: (typeof DIAGNOSTIC_ITEM_ORIGINS)[number]; ruleResultId: string | null; bodyState: DiagnosticBodyState };
export type DiagnosticListRow = DiagnosticIdentity & { title: string | null; evidenceCount: number; tableCount: number; rowCounts: number[] };
export type DiagnosticList = { access: 'granted' | 'no_permission'; documents: { producer: string; producerVersion: string; schemaVersion: 1; itemCount: number; createdAt: string }[]; rows: DiagnosticListRow[]; total: number };
export type DiagnosticTable = { tableKey: string; title: string | null; columns: { key: string; label: string | null; type: 'string' | 'number' | 'boolean' }[]; totalRows: number; rowOffset: number; rows: Record<string, string | number | boolean | null>[] };
export type DiagnosticItem = DiagnosticIdentity & { title: string | null; explanation: string | null; evidenceRefs: OpinionEvidence[]; tables: DiagnosticTable[] };
