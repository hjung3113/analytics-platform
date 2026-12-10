/**
 * In-memory knowledge items of the mock server (ADR-0109, #1197 s2): a deterministic synthetic seed of ~30 items over the
 * synthetic catalog (`store.ts`), shaped like the real `knowledge.item*` tables (item, revision + evidence, assessment
 * events, links). Module state like the catalog store; `resetItems()` restores the seed. Pure data — the reads are in
 * `index.ts`; the write actions (`itemActions.ts`, #1197 s3a) change this same store through the mutators at the end.
 */
import { all, byId } from './store';
import type { RowReference } from '@ap/contracts';
import type { ItemActivityEntry, ItemRelation } from '../endpoints';

export type ItemRec = {
  id: string; itemNo: number; ownerModelId: string | null; ownerSoftwareId: string | null;
  verificationState: string; processingState: string; publicationState: string; rowVersion: number;
  createdBy: string; createdAt: string; updatedAt: string; revisions: RevisionRec[]; assessments: AssessmentRec[];
  comments: CommentRec[];
  /** Files linked by `itemAttachFiles` (#3808 f), oldest first: the one store `itemDetail.files`, the 첨부 activity entries and the `attachment` evidence check read. */
  attachments: ItemFileRec[];
  attachmentDeletions?: ItemFileDeletion[];
  /** The module / event targets each revision is about (#1196 f), by revision number; a revise that sends none carries the previous revision's. */
  subjects: Record<number, SubjectRec[]>;
};
/** A comment as stored: its row citations as written (#3808 f); the activity read adds each file's name and state. */
export type CommentRec = Omit<Extract<ItemActivityEntry, { kind: 'comment' }>, 'references'> & { references: RowReference[] };
/** One file linked to an Item (the server's `knowledge_item` attachment): `actorId` linked it (always its uploader), `at` is the link time. */
export type ItemFileRec = { attachmentId: string; fileName: string; sizeBytes: number; sha256: string; actorId: string; at: string; archived?: boolean };
export type ItemFileDeletion = { id: string; attachmentId: string; actorId: string; at: string; reason: string };
export const activeItemFiles = (item: ItemRec) => item.attachments.filter(file => !file.archived);
export type SubjectRec = { modelId: string; targetKind: 'module' | 'event'; targetKey: string; subjectRelation: 'about' | 'context'; specRevNoAtLink: number | null };
export type RevisionRec = {
  revisionNo: number; title: string; typeCode: string; observation: string | null; expected: string | null;
  analysisOpinion: string | null; improvement: string | null; changeNote: string | null; publishedBy: string; publishedAt: string;
  evidence: { ordinal: number; sourceKind: string; sourceOwner: string; sourceRef: string; sourceVersion: string | null; contentHash: string | null; locator: string | null; note: string | null }[];
  relations?: ItemRelation[];
};
export type AssessmentRec = {
  id: string; dimension: string; priorState: string; newState: string; rationale: string; actorId: string; basedOnRevisionNo: number; observedAt: string;
};
export type LinkRec = { kind: 'derived_from' | 'related'; sourceItemId: string; targetItemId: string; sourceRevisionNo: number | null };

const itemUuid = (n: number): string => `00000005-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const assessmentUuid = (n: number): string => `00000006-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const ACTORS = ['3c9d41e0-5a7b-4c2e-9b1f-0000000000a1', '8e12f7a4-6d3c-4f0b-8a55-0000000000a2'] as const;
/**
 * The fictional people the seeded items name (creators, publishers, assessors). The app's mock assembly adds them to the one
 * mock people list, so the item detail shows their names; the signed-in user's own writes carry the session's id (3763i R2-1).
 */
export const logKnowledgePeople = [
  { userId: ACTORS[0], displayName: '정다은', affiliation: '로그분석팀' },
  { userId: ACTORS[1], displayName: '최유진', affiliation: '설비기술팀' },
] as const;
const day = (d: number, hour = 9): string => `2026-10-${String(d).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;

let items: ItemRec[] = [];
let links: LinkRec[] = [];
let nextItemNo = 1;
let nextAssessmentNo = 1;

const TYPES = ['anomaly', 'needs_check', 'behavior_note', 'guideline'] as const;
const VERIFICATIONS = ['not_checked', 'observed', 'verified', 'disputed'] as const;
const PROCESSINGS = ['open', 'under_investigation', 'resolved'] as const;
const TOPICS = [
  '챔버 압력 로그 지연', '로트 시작 이벤트 중복', '레시피 로드 경고 반복', '웨이퍼 반입 타임아웃', '가스 유량 센서 값 튐',
  '알람 코드 0x2F 해석', '정비 후 첫 로트 지연', '인터락 해제 순서', '온도 램프 기준', '로그 파일 회전 시점',
];

export function resetItems(): void {
  const models = all('model'), software = all('software');
  const modelId = (code: string) => models.find(m => m.code === code)!.id;
  const softwareId = (code: string, parent: string) => software.find(s => s.code === code && s.parentId === modelId(parent))!.id;
  // Owners the seed cycles through: four models and four SW versions (one of them inactive).
  const owners: { model: string | null; software: string | null }[] = [
    { model: modelId('A-100'), software: null }, { model: modelId('A-200'), software: null },
    { model: modelId('B-10'), software: null }, { model: modelId('B-20'), software: null },
    { model: null, software: softwareId('v1.0', 'A-100') }, { model: null, software: softwareId('v2.0', 'A-100') },
    { model: null, software: softwareId('v1.0', 'A-200') }, { model: null, software: softwareId('v3.1', 'B-10') },
  ];
  items = []; links = [];
  let assessmentSeq = 0;
  const revision = (n: number, title: string, type: string, withEvidence: boolean, note: string | null): RevisionRec => ({
    revisionNo: n, title, typeCode: type,
    observation: `${title}: 로그에서 같은 구간이 ${n + 1}회 연속 관찰됨. 재현 조건은 정비 직후 첫 로트.`,
    expected: '해당 구간은 한 번만 기록되고 다음 이벤트가 이어져야 한다.',
    analysisOpinion: type === 'guideline' ? null : '제어기 재시작 타이밍과 겹치는 것으로 보이나 원인은 확정되지 않았다.',
    improvement: type === 'anomaly' ? '이벤트 중복 제거 규칙을 로그 수집 단계에 둔다.' : null,
    changeNote: note, publishedBy: ACTORS[n % 2]!, publishedAt: day(2 + n * 3),
    evidence: withEvidence ? [
      { ordinal: 1, sourceKind: 'log_file', sourceOwner: 'MARS', sourceRef: `logs/${title.length}-0${n}.log`, sourceVersion: `v${n}`, contentHash: 'sha256:9f2c41ab77d0', locator: 'L120-L148', note: '중복 구간 발췌' },
      { ordinal: 2, sourceKind: 'spec', sourceOwner: 'Wiki', sourceRef: 'manuals/chamber-pressure', sourceVersion: null, contentHash: null, locator: '§4.2', note: null },
    ].slice(0, 1 + (n % 2)) : [],
  });
  for (let n = 1; n <= 30; n++) {
    const owner = owners[(n - 1) % owners.length]!;
    const type = TYPES[(n - 1) % TYPES.length]!;
    const revCount = n === 1 ? 3 : n % 7 === 0 ? 2 : 1;
    const title = `${TOPICS[(n - 1) % TOPICS.length]!}${n > TOPICS.length ? ` (${Math.ceil(n / TOPICS.length)})` : ''}`;
    const evidence = n !== 4;
    const revisions = Array.from({ length: revCount }, (_, k) => revision(k + 1, k + 1 === revCount ? title : `${title} 초안 ${k + 1}`, type, evidence, k === 0 ? null : `${k + 1}차 보완`));
    const verification = n === 1 ? 'disputed' : VERIFICATIONS[(n - 1) % VERIFICATIONS.length]!;
    const processing = n === 1 ? 'under_investigation' : PROCESSINGS[(n - 1) % PROCESSINGS.length]!;
    const assessments: AssessmentRec[] = [];
    const assess = (dimension: string, prior: string, next: string, rationale: string, based: number, d: number) =>
      assessments.push({ id: assessmentUuid(++assessmentSeq), dimension, priorState: prior, newState: next, rationale, actorId: ACTORS[d % 2]!, basedOnRevisionNo: based, observedAt: day(d, 10) });
    if (n === 1) {
      assess('verification', 'not_checked', 'observed', '현장 로그에서 같은 현상을 확인', 1, 4);
      assess('verification', 'observed', 'verified', '두 번째 설비에서도 재현', 2, 8);
      assess('verification', 'verified', 'disputed', '정비 이력과 맞지 않는다는 이견', 3, 12);
      assess('processing', 'open', 'under_investigation', '원인 조사 시작', 3, 13);
    } else if (verification !== 'not_checked') {
      assess('verification', 'not_checked', verification, '로그 대조 결과', 1, 5);
    }
    const lastAssessed = assessments.at(-1)?.observedAt;
    const updatedAt = [revisions.at(-1)!.publishedAt, lastAssessed ?? ''].sort().at(-1)!;
    items.push({
      id: itemUuid(n), itemNo: n, ownerModelId: owner.model, ownerSoftwareId: owner.software,
      verificationState: verification, processingState: processing, publicationState: n === 3 ? 'archived' : 'published',
      rowVersion: 1, createdBy: ACTORS[0]!, createdAt: day(1), updatedAt, revisions, assessments, comments: [], attachments: [], subjects: {},
    });
  }
  seedSubjects(modelId);
  // Synthetic order-search fixtures, without adding Items or changing the existing list seed.
  for (const [n, kind, reverse] of [[1, 'observed', false], [2, 'expected', false], [5, 'observed', false], [6, 'observed', true]] as const) {
    const rec = items.find(item => item.itemNo === n)!;
    rec.revisions.at(-1)!.relations = [{ ordinal: 1, kind, source: reverse ? 'CHAMBER/PROCESS_START' : 'CHAMBER/STEP_PROCESS', predicate: 'before', target: reverse ? 'CHAMBER/STEP_PROCESS' : 'CHAMBER/PROCESS_START', resolved: false, sourceLabel: null, targetLabel: null }];
  }
  seedFiles();
  items.find(item => item.itemNo === 1)!.revisions.at(-1)!.relations!.push({ ordinal: 2, kind: 'expected', source: 'CHAMBER/PROCESS_START', predicate: 'before', target: 'CHAMBER/CUSTOM_READY', resolved: false, sourceLabel: null, targetLabel: null });
  // KI-5 (SW-owned) was derived from KI-1 at its revision 2; KI-2 and KI-6 are related.
  links.push({ kind: 'derived_from', sourceItemId: itemUuid(5), targetItemId: itemUuid(1), sourceRevisionNo: 2 });
  links.push({ kind: 'related', sourceItemId: itemUuid(2), targetItemId: itemUuid(6), sourceRevisionNo: null });
  nextItemNo = items.length + 1; nextAssessmentNo = assessmentSeq + 1;
}

/**
 * File fixtures (#3808 f): KI-8 has two files, and its latest Revision cites rows 3–7 of the first one (an `attachment` pointer with the
 * file's SHA-256, as the server stores it). No other Item has files, so the 첨부 region and filter stay off everywhere else.
 */
function seedFiles(): void {
  const rec = items.find(item => item.itemNo === 8)!;
  const file = (n: number, fileName: string, sizeBytes: number, sha256: string, at: string): ItemFileRec =>
    ({ attachmentId: `0000000a-0000-4000-8000-${n.toString(16).padStart(12, '0')}`, fileName, sizeBytes, sha256, actorId: ACTORS[1], at });
  rec.attachments = [
    file(1, 'chamber-pressure-rows.csv', 18_432, '5f0c2a9e41b7d3c8a6e29f14b0d7c3e8a1f6b92d4c07e5a3b8f1d6c29e4a7b05', day(4, 10)),
    file(2, 'robot-handoff-trace.log', 5_120, 'c3a81f6d0b92e4a75d1c8f3b6e09a2d47b5c1e8f39a6d0b2c7e4f15a8d3b6c90', day(4, 11)),
  ];
  const cited = rec.attachments[0]!;
  const evidence = rec.revisions.at(-1)!.evidence;
  evidence.push({ ordinal: evidence.length + 1, sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: cited.attachmentId, sourceVersion: null, contentHash: cited.sha256, locator: '3-7', note: '압력 급변 구간' });
}

/** Subject fixtures over the spec'd models (A-100, B-10): resolved, `gone` (B-10's second revision removed ROBOT/CALIBRATE; ROBOT/GHOST never existed) and `no_spec` (A-200 has no published spec). */
function seedSubjects(modelId: (code: string) => string): void {
  const a = modelId('A-100'), b = modelId('B-10'), none = modelId('A-200');
  const link = (n: number, revisionNo: number, rows: [string, 'module' | 'event', string, 'about' | 'context', number | null][]) => {
    items.find(i => i.itemNo === n)!.subjects[revisionNo] = rows.map(([model, targetKind, targetKey, subjectRelation, specRevNoAtLink]) => ({ modelId: model, targetKind, targetKey, subjectRelation, specRevNoAtLink }));
  };
  link(1, 1, [[a, 'event', 'CHAMBER/START', 'about', 1]]);
  link(1, 2, [[a, 'event', 'CHAMBER/START', 'about', 1]]);
  link(1, 3, [[a, 'event', 'CHAMBER/START', 'about', 1], [a, 'module', 'ROBOT', 'context', 1], [a, 'event', 'ROBOT/GHOST', 'about', 1]]);
  link(2, 1, [[none, 'event', 'CHAMBER/START', 'about', null]]);
  link(3, 1, [[b, 'event', 'CHAMBER/START', 'about', 2]]);
  link(5, 1, [[a, 'module', 'ROBOT', 'about', 1]]);
  link(9, 1, [[a, 'event', 'CHAMBER/START', 'context', 1]]);
  link(11, 1, [[b, 'event', 'CHAMBER/START', 'about', 2], [b, 'event', 'ROBOT/CALIBRATE', 'about', 1]]);
}
resetItems();

export const allItems = (): ItemRec[] => items;
export const itemById = (id: unknown): ItemRec | undefined => (typeof id === 'string' ? items.find(i => i.id === id.toLowerCase()) : undefined);
export const allLinks = (): LinkRec[] => links;
export const latestRevision = (rec: ItemRec): RevisionRec => rec.revisions[rec.revisions.length - 1]!;

/** The row's owner as the reads show it: the model (directly, or through the SW version) and the SW version when SW-owned. */
export function ownerOf(rec: ItemRec) {
  const sw = rec.ownerSoftwareId === null ? null : byId(rec.ownerSoftwareId)!;
  const model = byId(rec.ownerModelId ?? sw!.parentId)!;
  return sw === null
    ? { kind: 'model' as const, modelId: model.id, modelName: model.name }
    : { kind: 'software' as const, modelId: model.id, modelName: model.name, softwareId: sw.id, versionLabel: sw.code };
}

// ---- mutators (the write actions, #1197 s3a) ---------------------------------------------------------------------
// Plain store changes; the rules (validation, refusals, outcomes) live in `itemActions.ts`. The server writes through
// `repositories/item-write.ts`; here a bump of `rowVersion` and `updatedAt` marks every successful change.

export type EvidenceRec = RevisionRec['evidence'][number];
/** The normalised content of one revision (blank optional texts are already null, title trimmed). */
export type RevisionContent = Pick<RevisionRec, 'title' | 'typeCode' | 'observation' | 'expected' | 'analysisOpinion' | 'improvement'>;

const now = (): string => new Date().toISOString();
const bump = (rec: ItemRec): ItemRec => { rec.rowVersion += 1; rec.updatedAt = now(); return rec; };
const revisionOf = (actor: string, revisionNo: number, content: RevisionContent, changeNote: string | null, evidence: readonly Omit<EvidenceRec, 'ordinal'>[]): RevisionRec => ({
  revisionNo, ...content, changeNote, publishedBy: actor, publishedAt: now(),
  evidence: evidence.map((e, i) => ({ ordinal: i + 1, ...e })),
});

/** A new published item (`not_checked`, `open`) with revision 1 by `actor` (the acting session's user id); the number is the next of the workspace counter. */
export function insertItem(actor: string, owner: { modelId: string | null; softwareId: string | null }, content: RevisionContent, evidence: readonly Omit<EvidenceRec, 'ordinal'>[], subjects: readonly SubjectRec[] = []): ItemRec {
  const itemNo = nextItemNo++;
  const at = now();
  const rec: ItemRec = {
    id: itemUuid(itemNo), itemNo, ownerModelId: owner.modelId, ownerSoftwareId: owner.softwareId,
    verificationState: 'not_checked', processingState: 'open', publicationState: 'published', rowVersion: 1,
    createdBy: actor, createdAt: at, updatedAt: at, revisions: [revisionOf(actor, 1, content, null, evidence)], assessments: [], comments: [], attachments: [], subjects: { 1: subjects.map(s => ({ ...s })) },
  };
  items.push(rec);
  return rec;
}
/** Appends revision `latest + 1`; the evidence belongs to it, the earlier revisions stay as they are. `subjects` omitted carries the previous revision's links (link-time spec revision included); a list, even empty, replaces them. */
export function appendRevision(actor: string, rec: ItemRec, content: RevisionContent, changeNote: string, evidence: readonly Omit<EvidenceRec, 'ordinal'>[], subjects?: readonly SubjectRec[]): ItemRec {
  const previous = latestRevision(rec).revisionNo;
  const relations = structuredClone(latestRevision(rec).relations ?? []);
  rec.revisions.push(revisionOf(actor, previous + 1, content, changeNote, evidence));
  latestRevision(rec).relations = relations;
  rec.subjects[previous + 1] = (subjects ?? rec.subjects[previous] ?? []).map(s => ({ ...s }));
  return bump(rec);
}
/** One assessment event (prior = the current projection, based on the latest revision) and the dimension's new projection. */
export function appendAssessment(actor: string, rec: ItemRec, dimension: 'verification' | 'processing', newState: string, rationale: string): ItemRec {
  const prior = dimension === 'verification' ? rec.verificationState : rec.processingState;
  rec.assessments.push({
    id: assessmentUuid(nextAssessmentNo++), dimension, priorState: prior, newState, rationale,
    actorId: actor, basedOnRevisionNo: latestRevision(rec).revisionNo, observedAt: now(),
  });
  if (dimension === 'verification') rec.verificationState = newState; else rec.processingState = newState;
  return bump(rec);
}
export function setPublicationState(rec: ItemRec, state: 'published' | 'archived'): ItemRec {
  rec.publicationState = state;
  return bump(rec);
}
/** `derived_from`: the new item (source of the link) points at the original at the revision it was derived from. */
export function insertDerivedLink(newItemId: string, originalItemId: string, originalRevisionNo: number): void {
  links.push({ kind: 'derived_from', sourceItemId: newItemId, targetItemId: originalItemId, sourceRevisionNo: originalRevisionNo });
}
