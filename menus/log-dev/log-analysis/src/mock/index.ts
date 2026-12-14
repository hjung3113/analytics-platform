/** Synthetic request-local Source answers, never imported by a production assembly. */
import { defineMockEndpoint, defineMockAction, MockActionInvalid, MockRequestError, type AnyMockEndpoint, type AnyMockAction, type RoleId } from '@ap/mock-server';
import { EVIDENCE_REFS_MAX, investigationDetailEndpoint, investigationsEndpoint, recordsEndpoint, windowEndpoint, parsedEndpoint, periodsEndpoint, investigationCreate, investigationUpdate, evidenceAdd, evidenceRemove, investigationArchive, evidenceHandoff, type Investigation, type SampleSet, type SourceRow, type SourceAnswer, type PagedRead, type EvidenceRef, handoffCheckEndpoint, handoffRoundModelEndpoint, handoffDraftsEndpoint, handoffModelsEndpoint, handoffSoftwareEndpoint, type HandoffDraft, type HandoffRef } from '../endpoints';

type Owned = { actor: string; row: Investigation };
let investigations: Owned[] = [];
let cursors = new Map<string, { binding: string; offset: number }>();
let serial = 0;
/** The mock holds both receiving rights; the screen still gates the Round item on `origin === 'round'`. Handed-off locations per investigation, to answer alreadyAttached. */
const HANDOFF_RIGHTS = { round: true, knowledgeDraft: true };
export const ROUND_ID = '14740000-0000-4000-8000-000000000001';
export const ROUND_INVESTIGATION = '14730000-0000-4000-8000-000000000007';
type MockDraft = HandoffDraft & { actor: string; pointers: Set<string> };
let drafts: MockDraft[] = [];
const MODEL_ID = '14740000-0000-4000-8000-000000000010';
const SOFTWARE_ID = '14740000-0000-4000-8000-000000000011';
const MODEL_CODE = 'MX-100';
const models = [{ id: MODEL_ID, code: MODEL_CODE, name: '식각 설비', vendorName: '합성 설비사', active: true }];
const seededRound = { id: ROUND_ID, ownerModelId: MODEL_ID };
const software = [{ id: SOFTWARE_ID, versionLabel: '3.2', name: '제어 SW', active: true }];
const pointerKey = (ref: HandoffRef) => `${ref.fileRef}:${ref.line}:${ref.fileSha256}`;
let handed = new Map<string, Map<string, string>>();
type RoundHandoffSink = (roundId: string, refs: readonly HandoffRef[], actor: RoleId, at: string) => void;
let roundHandoffSink: RoundHandoffSink | null = null;
export function setExplorerMockRoundHandoff(sink: RoundHandoffSink | null) {
  roundHandoffSink = sink;
}
const stamp = '2026-11-08T00:45:00.000Z';
const files = ['source-b', 'source-a', 'source-d', 'source-c'].map((fileRef, i) => ({ fileRef, order: i + 1, sha256: 'badc'[i].repeat(64) }));
const modes = ['ok', 'partial', 'absent', 'revoked', 'truncated', 'unsupported'];
export function resetExplorer() {
  serial = 0; cursors = new Map();
  investigations = modes.map((mode, i) => ({ actor: 'engineer', row: { id: `14730000-0000-4000-8000-00000000000${i + 1}`, title: i === 0 ? '합성 샘플 · 파일 4개' : `합성 상태 · ${mode}`, origin: 'standalone', roundId: null, status: 'open', version: '1', createdAt: stamp, updatedAt: stamp, filters: {}, sampleSet: { sourceOwner: `synthetic-${mode}`, files }, sampleSetState: 'inline', canInvestigate: true, handoff: HANDOFF_RIGHTS, evidence: [] } }));
  handed = new Map();
  investigations.push({ actor: 'engineer', row: { id: ROUND_INVESTIGATION, title: '합성 차수 조사', origin: 'round', roundId: seededRound.id, status: 'open', version: '1', createdAt: stamp, updatedAt: stamp, filters: {}, sampleSet: { sourceOwner: 'synthetic-ok', files }, sampleSetState: 'round', canInvestigate: true, handoff: HANDOFF_RIGHTS, evidence: [] } });
  drafts = [
    { draftId: '14740000-0000-4000-8000-000000000020', title: '초기화 이후 응답 지연 확인', ownerLabel: 'MX-100', status: 'draft', evidenceCount: 4, version: '1', updatedAt: stamp, actor: 'engineer', pointers: new Set(Array.from({ length: 4 }, (_, i) => `seed:${i}`)) },
    { draftId: '14740000-0000-4000-8000-000000000021', title: '제어 SW 재시도 위치 확인', ownerLabel: 'MX-100 · 제어 SW 3.2', status: 'changes_requested', evidenceCount: 19, version: '1', updatedAt: stamp, actor: 'engineer', pointers: new Set(Array.from({ length: 19 }, (_, i) => `seed:${i}`)) },
  ];
  investigations.push({ actor: 'engineer', row: { ...structuredClone(investigations[0]!.row), id: '14730000-0000-4000-8000-000000000008', title: '합성 지식 초안 넘기기', evidence: [
    { ref: { fileRef: 'source-b', line: 124, fileSha256: 'b'.repeat(64), note: '시작 위치' }, state: { code: 'available' }, sourceAccess: 'unchecked' },
    { ref: { fileRef: 'source-d', line: 318, fileSha256: 'e'.repeat(64), note: '샘플 목록과 다른 해시' }, state: { code: 'available' }, sourceAccess: 'unchecked' },
    { ref: { fileRef: 'source-c', line: 2000, fileSha256: 'c'.repeat(64) }, state: { code: 'available' }, sourceAccess: 'unchecked' },
  ] } });

}
resetExplorer();
const owned = (id: string, actor: string) => investigations.find(r => r.actor === actor && r.row.id.toLowerCase() === id.toLowerCase())?.row ?? null;
const SEED_ACTOR = 'engineer';
function summaries(params: { status?: 'open' | 'archived'; page: number; pageSize: number }, actor: string) {
  const rows = investigations.filter(r => r.actor === actor && (!params.status || r.row.status === params.status)).map(({ row }) => { const { sampleSet: _set, sampleSetState: _state, canInvestigate: _can, evidence, filters: _filters, ...summary } = row; return { ...summary, evidenceCount: evidence.length }; });
  return { rows: rows.slice(params.page * params.pageSize, (params.page + 1) * params.pageSize), total: rows.length };
}
const detailOf = (id: string, actor: string) => { const row = owned(id, actor); return row ? structuredClone(row) : null; };
const modeOf = (owner: string): SourceAnswer => ({ state: owner === 'synthetic-revoked' ? 'permission_denied' : owner === 'synthetic-absent' ? 'source_absent' : owner === 'synthetic-partial' ? 'partial' : owner === 'synthetic-truncated' ? 'truncated' : owner === 'synthetic-unsupported' ? 'unsupported' : owner.startsWith('synthetic-') ? 'ok' : 'source_absent', reason: null, synthetic: owner.startsWith('synthetic-'), label: owner.startsWith('synthetic-') ? '합성' : null });
const readable = (answer: SourceAnswer) => ['ok', 'partial', 'truncated'].includes(answer.state);
const LINES_PER_FILE = 1250;
function resolveWindow(sourceOwner: string, location: { fileRef: string; line: number; before?: number; after?: number }) {
  const answer = modeOf(sourceOwner);
  const known = files.find(file => file.fileRef === location.fileRef);
  const file = known ?? { fileRef: location.fileRef, order: 1, sha256: '' };
  const set = { sourceOwner, files: known ? files : [file] };
  const firstLine = Math.max(1, location.line - (location.before ?? 0));
  const lastLine = Math.min(LINES_PER_FILE, location.line + (location.after ?? 0));
  const lineCount = readable(answer) ? Math.max(0, lastLine - firstLine + 1) : 0;
  return { answer, set, start: (file.order - 1) * LINES_PER_FILE + firstLine - 1, lineCount };
}
function rowAt(set: SampleSet, index: number): SourceRow {
  const file = [...set.files].sort((a, b) => a.order - b.order)[Math.floor(index / LINES_PER_FILE)]!;
  const line = index % LINES_PER_FILE + 1;
  const truncated = set.sourceOwner === 'synthetic-truncated';
  return { fileRef: file.fileRef, fileOrder: file.order, line, timestamp: `2026-11-08T09:${String(Math.floor(line / 60) % 60).padStart(2, '0')}:${String(line % 60).padStart(2, '0')}`, text: `${line} Module ${line % 2 + 1} ${line % 2 ? 'Start' : 'End'} Job-${line % 3 + 1}${line === 1 ? ' payload="<script>synthetic</script>"' : ''}${truncated ? ' · '.repeat(2600) : ''}`.slice(0, 8000), truncated, timeReversal: line === 127, synthetic: true };
}
function records(params: PagedRead, actor: string) {
  const answer = modeOf(params.sampleSet.sourceOwner);
  if (!readable(answer)) return { ...answer, rows: [], nextCursor: null, partial: false, truncated: false };
  const binding = JSON.stringify([actor, params.sampleSet, params.query, params.limit]);
  const cursor = params.cursor ? cursors.get(params.cursor) : null;
  if (params.cursor && cursor?.binding !== binding) throw new MockRequestError('cursor_invalid');
  let offset = cursor?.offset ?? 0;
  const end = params.sampleSet.files.length * 1250;
  const result: SourceRow[] = [];
  while (offset < end && result.length < params.limit) {
    const row = rowAt(params.sampleSet, offset++);
    const q = params.query;
    if (q.text && !row.text.includes(q.text)) continue;
    if (q.module && q.module !== `Module ${row.line % 2 + 1}`) continue;
    if (q.event && q.event !== (row.line % 2 ? 'Start' : 'End')) continue;
    if (q.logType && q.logType !== (row.line % 5 ? 'EVENT' : 'STATE')) continue;
    if (q.context && Object.entries(q.context).some(([k, v]) => k !== 'job' || v !== `Job-${row.line % 3 + 1}`)) continue;
    result.push(row);
  }
  let nextCursor: string | null = null;
  if (offset < end) { nextCursor = `synthetic-cursor-${++serial}`; cursors.set(nextCursor, { binding, offset }); }
  return { ...answer, rows: result, nextCursor, partial: answer.state === 'partial', truncated: answer.state === 'truncated' };
}
const pagedValidate = ({ params }: { params: PagedRead }) => !params.sampleSet?.files?.length || params.sampleSet.files.length > 1000 || !Number.isInteger(params.limit) || params.limit < 1 || params.limit > 200 ? 'invalid_request' : null;
export const logAnalysisMock: readonly AnyMockEndpoint[] = [
  // The seed gives investigations to `engineer` only. An outcome check reading as another actor compares with that seed (MP-03).
  defineMockEndpoint(investigationsEndpoint, { mart: false, handle: ({ params, actor }) => summaries(params, actor), isEmpty: data => data.total === 0, probeSample: ({ params }) => summaries(params, SEED_ACTOR) }),
  defineMockEndpoint(investigationDetailEndpoint, { mart: false, handle: ({ params, actor }) => detailOf(params.investigationId, actor), isEmpty: data => data === null, probeSample: ({ params }) => detailOf(params.investigationId, SEED_ACTOR) }),
  defineMockEndpoint(handoffCheckEndpoint, { mart: false, handle: ({ params, actor }) => {
    const row = owned(params.investigationId, actor); if (!row) return null;
    if (!row.sampleSet) return { state: 'source_unavailable', refs: [] };
    const sample = row.sampleSet;
    const source = modeOf(sample.sourceOwner);
    if (source.state === 'permission_denied') return { state: 'source_forbidden', refs: [] };
    if (!source.synthetic || source.state === 'unsupported') return { state: 'source_unavailable', refs: [] };
    const selected = params.ref;
    const evidence = selected ? row.evidence.filter(({ ref }) => ref.fileRef === selected.fileRef && ref.line === selected.line) : row.evidence;
    if (selected && evidence.length === 0) {
      const sampleFile = row.canInvestigate && row.status === 'open' && row.evidence.length < EVIDENCE_REFS_MAX
        ? sample.files.find(file => file.fileRef === selected.fileRef)
        : undefined;
      if (!sampleFile) return { state: 'ok', refs: [] };
      const missing = resolveWindow(sample.sourceOwner, selected).lineCount === 0;
      return { state: 'ok', refs: [{ fileRef: selected.fileRef, line: selected.line, status: missing ? 'unresolved' as const : 'ok' as const }] };
    }
    const refs = evidence.map(({ ref }) => {
      const location = { fileRef: ref.fileRef, line: ref.line };
      const file = sample.files.find(file => file.fileRef === ref.fileRef);
      if (resolveWindow(sample.sourceOwner, location).lineCount === 0) return { ...location, status: 'unresolved' as const };
      const status = file?.sha256 === ref.fileSha256 ? 'ok' as const : 'hash_mismatch' as const;
      return { ...location, status };
    });
    return { state: 'ok', refs };
  } }),
  defineMockEndpoint(handoffRoundModelEndpoint, { mart: false, handle: ({ params, actor }) => {
    const row = owned(params.investigationId, actor);
    if (!row || row.origin !== 'round' || !row.handoff.knowledgeDraft || row.roundId !== seededRound.id) return { roundModel: null };
    const model = models.find(candidate => candidate.id === seededRound.ownerModelId && candidate.active);
    return { roundModel: model ? { id: model.id, code: model.code, name: model.name } : null };
  } }),
  defineMockEndpoint(handoffDraftsEndpoint, { mart: false, handle: ({ actor }) => ({ rows: drafts.filter(row => row.actor === actor).slice(0, 50).map(({ actor: _actor, pointers: _pointers, ...row }) => row) }) }),
  defineMockEndpoint(handoffModelsEndpoint, { mart: false, handle: ({ params }) => { const rows = models.filter(row => !params.q || `${row.code} ${row.name}`.toLocaleLowerCase().includes(params.q.toLocaleLowerCase())); return { rows: rows.slice(params.page * params.pageSize, (params.page + 1) * params.pageSize), total: rows.length }; } }),
  defineMockEndpoint(handoffSoftwareEndpoint, { mart: false, handle: ({ params }) => params.modelId === MODEL_ID ? software : [] }),
  defineMockEndpoint(recordsEndpoint, { mart: false, validate: pagedValidate, handle: ({ params, actor }) => records(params, actor) }),
  defineMockEndpoint(windowEndpoint, { mart: false, handle: ({ params }) => {
    const { answer, set, start, lineCount } = resolveWindow(params.sourceOwner, params);
    return { ...answer, rows: Array.from({ length: lineCount }, (_, i) => rowAt(set, start + i)), truncated: answer.state === 'truncated' };
  } }),
  defineMockEndpoint(parsedEndpoint, { mart: false, handle: ({ params }) => { const answer = modeOf(params.sourceOwner); return { ...answer, extractedFields: readable(answer) ? { Module: `Module ${params.line % 2 + 1}`, Event: params.line % 2 ? 'Start' : 'End', 'Context 키': `Job-${params.line % 3 + 1}`, EquipmentId: `EQSYNTH (${MODEL_CODE})` } : null, parserIn: readable(answer) ? `${params.fileRef}:${params.line} · 합성 Parser` : null, parserOut: readable(answer) ? JSON.stringify({ module: `Module ${params.line % 2 + 1}`, event: params.line % 2 ? 'Start' : 'End' }) : null, truncated: answer.state === 'truncated' }; } }),
  defineMockEndpoint(periodsEndpoint, { mart: false, validate: pagedValidate, handle: ({ params }) => { const answer = modeOf(params.sampleSet.sourceOwner); return { ...answer, rows: readable(answer) ? params.sampleSet.files.flatMap(file => Array.from({ length: 8 }, (_, i) => ({ fileRef: file.fileRef, startLine: i * 150 + 1, endLine: i === 7 ? null : (i + 1) * 150, state: i === 0 || i === 7 ? 'incomplete' : 'period', incomplete: i === 0 || i === 7, synthetic: true }))).slice(0, params.limit) : [], nextCursor: null }; } }),
];
const invalid = (code: string, path = ['ref']) => { throw new MockActionInvalid([{ path, code }]); };
const open = (id: string, actor: string) => { const row = owned(id, actor); if (!row || row.status !== 'open') return invalid('illegal_transition'); return row; };
const touch = (row: Investigation) => { row.version = String(Number(row.version) + 1); return { data: { version: row.version }, version: row.version }; };
const version = ({ input, actor }: { input: { id: string }; actor: string }) => owned(input.id, actor)?.version ?? null;
const refErrors = (input: { ref: EvidenceRef }) => Object.keys(input.ref).some(k => !['fileRef', 'line', 'fileSha256', 'note'].includes(k)) || !input.ref.fileRef || !Number.isInteger(input.ref.line) || input.ref.line < 1 || !/^[0-9a-f]{64}$/.test(input.ref.fileSha256) ? [{ path: ['ref'], code: 'malformed' }] : [];
const handoffAddErrors = (add: HandoffRef | undefined, refs: HandoffRef[], target: { kind?: string; mode?: string } | undefined) => {
  if (add === undefined) return [];
  if (!add || typeof add !== 'object' || Array.isArray(add)) return [{ path: ['add'], code: 'malformed' }];
  if ('note' in add) return [{ path: ['add', 'note'], code: 'malformed' }];
  if (Object.keys(add).some(k => !['fileRef', 'line', 'fileSha256'].includes(k)) || !add.fileRef || !Number.isInteger(add.line) || add.line < 1 || !/^[0-9a-f]{64}$/.test(add.fileSha256)) {
    return [{ path: ['add'], code: 'malformed' }];
  }
  const matchesRef = Array.isArray(refs) && refs.length === 1 && refs[0]!.fileRef === add.fileRef && refs[0]!.line === add.line && refs[0]!.fileSha256 === add.fileSha256;
  if (target?.kind !== 'knowledgeDraft' || target.mode !== 'create' || !matchesRef) return [{ path: ['add'], code: 'malformed' }];
  return [];
};
export const logAnalysisActionsMock: readonly AnyMockAction[] = [
  defineMockAction(investigationCreate, { handle: ({ input, actor }) => { const id = `14730000-0000-4000-8001-${String(++serial).padStart(12, '0')}`; const row: Investigation = input.origin === 'round' ? { id, title: input.title, origin: 'round', roundId: input.roundId, status: 'open', version: '1', createdAt: stamp, updatedAt: stamp, filters: {}, sampleSet: { sourceOwner: 'synthetic-ok', files }, sampleSetState: 'round', canInvestigate: true, handoff: HANDOFF_RIGHTS, evidence: [] } : { id, title: input.title, origin: 'standalone', roundId: null, status: 'open', version: '1', createdAt: stamp, updatedAt: stamp, filters: {}, sampleSet: input.sampleSet, sampleSetState: 'inline', canInvestigate: true, handoff: HANDOFF_RIGHTS, evidence: [] }; investigations.unshift({ actor, row }); return { data: { id, version: '1' }, version: null }; } }),
  defineMockAction(investigationUpdate, { version, handle: ({ input, actor }) => { const row = open(input.id, actor); if (input.title !== undefined) row.title = input.title; if (input.filters !== undefined) row.filters = structuredClone(input.filters); return touch(row); } }),
  defineMockAction(evidenceAdd, { version, validate: refErrors, handle: ({ input, actor }) => { const row = open(input.id, actor); if (row.evidence.length >= EVIDENCE_REFS_MAX) return invalid('too_many'); if (row.evidence.some(e => e.ref.fileRef === input.ref.fileRef && e.ref.line === input.ref.line)) return invalid('duplicate'); row.evidence.push({ ref: { ...input.ref }, state: { code: 'available' }, sourceAccess: 'unchecked' }); return touch(row); } }),
  defineMockAction(evidenceRemove, { version, handle: ({ input, actor }) => { const row = open(input.id, actor); const at = row.evidence.findIndex(e => e.ref.fileRef === input.ref.fileRef && e.ref.line === input.ref.line); if (at < 0) return invalid('not_found'); row.evidence.splice(at, 1); return touch(row); } }),
  defineMockAction(evidenceHandoff, { version, validate: ({ refs, target, add }) => !Array.isArray(refs) || refs.length < 1 || refs.length > EVIDENCE_REFS_MAX ? [{ path: ['refs'], code: 'malformed' }] : !['round', 'knowledgeDraft'].includes(target?.kind) ? [{ path: ['target'], code: 'not_available' }] : handoffAddErrors(add, refs, target), handle: ({ input, actor }) => {
    const row = open(input.id, actor);
    if (input.target.kind === 'knowledgeDraft') {
      const target = input.target;
      if (!row.handoff.knowledgeDraft) return invalid('forbidden', ['target']);
      if (input.add) {
        if (!row.canInvestigate) return invalid('forbidden', ['add']);
        if (row.evidence.some(e => e.ref.fileRef === input.add!.fileRef && e.ref.line === input.add!.line)) return invalid('duplicate', ['add']);
        if (row.evidence.length >= EVIDENCE_REFS_MAX) return invalid('too_many', ['add']);
      }
      const sample = row.sampleSet;
      if (!sample) return invalid('source_unavailable', ['refs']);
      const source = modeOf(sample.sourceOwner);
      if (source.state === 'permission_denied') return invalid('source_forbidden', ['refs']);
      if (!source.synthetic || source.state === 'unsupported') return invalid('source_unavailable', ['refs']);
      for (const [i, ref] of input.refs.entries()) {
        if (!input.add && !row.evidence.some(e => pointerKey(e.ref) === pointerKey(ref))) return invalid('not_in_investigation', ['refs', String(i)]);
        if (resolveWindow(sample.sourceOwner, ref).lineCount === 0) return invalid('unresolved', ['refs', String(i)]);
      }
      if (target.mode === 'create') {
        if (target.title.includes('[conflict]')) return invalid('conflict', ['expectedVersion']);
        if (target.title.includes('[field-error]')) return invalid('too_long', ['title']);
        if (!target.title.trim()) return invalid('required', ['title']);
        if (!target.observation.trim()) return invalid('required_one', ['observation']);
        if (!('modelId' in target.owner && target.owner.modelId === MODEL_ID) && !('softwareId' in target.owner && target.owner.softwareId === SOFTWARE_ID)) return invalid('not_found', ['target', 'owner']);
        if (input.refs.length > 20) return invalid('too_many', ['refs']);
        const draftId = `14740000-0000-4000-8001-${String(++serial).padStart(12, '0')}`;
        drafts.unshift({ draftId, title: target.title, ownerLabel: 'softwareId' in target.owner ? 'MX-100 · 3.2' : 'MX-100', status: 'draft', evidenceCount: input.refs.length, version: '1', updatedAt: stamp, actor, pointers: new Set(input.refs.map(pointerKey)) });
        if (input.add) {
          row.evidence.push({ ref: { ...input.add }, state: { code: 'available' }, sourceAccess: 'unchecked' });
          row.version = String(Number(row.version) + 1);
        }
        return { data: { targetKind: 'knowledgeDraft' as const, targetId: draftId, handedOff: input.refs.length, draftVersion: '1' }, version: row.version };
      }
      const draft = drafts.find(d => d.actor === actor && d.draftId === target.draftId);
      if (!draft) return invalid('not_found', ['target', 'draftId']);
      if (draft.version !== target.draftExpectedVersion) return invalid('conflict', ['expectedVersion']);
      const pointers = new Set([...draft.pointers, ...input.refs.map(pointerKey)]);
      if (pointers.size > 20) return invalid('too_many', ['refs']);
      draft.pointers = pointers; draft.evidenceCount = pointers.size; draft.version = String(Number(draft.version) + 1);
      drafts = [draft, ...drafts.filter(d => d !== draft)];
      return { data: { targetKind: 'knowledgeDraft' as const, targetId: draft.draftId, handedOff: input.refs.length, draftVersion: draft.version }, version: row.version };
    }
    if (row.origin !== 'round' || row.roundId !== input.target.roundId) return invalid('forbidden', ['target']);
    const keys = input.refs.map(r => `${r.fileRef}:${r.line}`);
    if (keys.some(k => !row.evidence.some(e => `${e.ref.fileRef}:${e.ref.line}` === k))) return invalid('not_in_investigation', ['refs']);
    const seen = handed.get(row.id) ?? new Map<string, string>();
    const freshRefs = input.refs.filter((r, i) => !seen.has(keys[i]!));
    const handedAt = new Date().toISOString();
    for (const ref of freshRefs) seen.set(`${ref.fileRef}:${ref.line}`, handedAt);
    handed.set(row.id, seen);
    if (freshRefs.length > 0) roundHandoffSink?.(input.target.roundId, freshRefs, actor, handedAt);
    return { data: { targetKind: 'round' as const, targetId: input.target.roundId, handedOff: freshRefs.length, alreadyAttached: keys.length - freshRefs.length, byStatus: { match: freshRefs.length, hash_mismatch: 0, unresolved: 0 } }, version: row.version };
  } }),
  defineMockAction(investigationArchive, { version, handle: ({ input, actor }) => { const row = open(input.id, actor); row.status = 'archived'; return touch(row); } }),
];

export { logAnalysisWriteSamples } from './write-samples';
