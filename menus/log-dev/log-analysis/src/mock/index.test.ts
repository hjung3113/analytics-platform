import { emptyGlobal, groupId, KERNEL_PERMISSIONS, menuPermission, type MenuMeta } from '@ap/contracts';
import { createMockAdapter, setRole } from '@ap/mock-server';
import { beforeEach, describe, expect, it } from 'vitest';
import { logAnalysisMock, logAnalysisActionsMock, resetExplorer, ROUND_ID, ROUND_INVESTIGATION, setExplorerMockRoundHandoff } from './index';
import { recordsEndpoint, investigationDetailEndpoint, evidenceAdd, evidenceHandoff, periodsEndpoint, windowEndpoint } from '../endpoints';

const endpoint = (id: string) => logAnalysisMock.find(e => e.spec.id === id)!;
const input = (params: unknown) => ({ params, actor: 'engineer' as const, equipment: [], context: { ...emptyGlobal } });
beforeEach(resetExplorer);
describe('synthetic log explorer (#1473)', () => {
  it('answers bounded records in file order and uses opaque cursor paging', () => {
    const detail = endpoint(investigationDetailEndpoint.id).handle(input({ investigationId: '14730000-0000-4000-8000-000000000001' }));
    const first = endpoint(recordsEndpoint.id).handle(input({ sampleSet: detail.sampleSet, query: {}, cursor: null, limit: 50 }));
    expect(first.synthetic).toBe(true);
    expect(first.rows).toHaveLength(50);
    const second = endpoint(recordsEndpoint.id).handle(input({ sampleSet: detail.sampleSet, query: {}, cursor: first.nextCursor, limit: 50 }));
    expect(second.rows[0].line).toBe(51);
    expect(first.rows[0].text).toContain('<script>');
  });
  it.each(['absent', 'revoked', 'partial', 'truncated', 'unsupported'])('exposes the %s answered state without fabricated rows', mode => {
    const detail = endpoint(investigationDetailEndpoint.id).handle(input({ investigationId: '14730000-0000-4000-8000-000000000001' }));
    const spec = mode === 'unsupported' ? periodsEndpoint : recordsEndpoint;
    const answer = endpoint(spec.id).handle(input({ sampleSet: { ...detail.sampleSet, sourceOwner: `synthetic-${mode}` }, query: {}, cursor: null, limit: 50 }));
    expect(answer.state).toBe(({ absent: 'source_absent', revoked: 'permission_denied', partial: 'partial', truncated: 'truncated', unsupported: 'unsupported' })[mode]);
    if (mode === 'revoked' || mode === 'absent' || mode === 'unsupported') expect(answer.rows).toEqual([]);
  });
  it('stores evidence locations only, advances versions and refuses duplicate/body-bearing refs', () => {
    const action = logAnalysisActionsMock.find(a => a.spec.id === evidenceAdd.id)!;
    const id = '14730000-0000-4000-8000-000000000001';
    const ref = { fileRef: 'source-b', line: 1, fileSha256: 'b'.repeat(64) };
    expect(action.validate?.({ id, ref: { ...ref, text: 'private' } })).not.toEqual([]);
    expect(action.version?.({ actor: 'engineer', scopeId: null, input: { id, ref } })).toBe('1');
    action.handle({ actor: 'engineer', scopeId: null, input: { id, ref } });
    expect(action.version?.({ actor: 'engineer', scopeId: null, input: { id, ref } })).toBe('2');
    expect(() => action.handle({ actor: 'engineer', scopeId: null, input: { id, ref } })).toThrow();
    const detail = endpoint(investigationDetailEndpoint.id).handle(input({ investigationId: id }));
    expect(detail.evidence[0].ref).toEqual(ref);
    expect(JSON.stringify(detail.evidence)).not.toContain('private');
  });
  it('hands off the basket to the investigation\'s own Round once, then reports alreadyAttached', () => {
    const add = logAnalysisActionsMock.find(a => a.spec.id === evidenceAdd.id)!;
    const hand = logAnalysisActionsMock.find(a => a.spec.id === evidenceHandoff.id)!;
    const id = '14730000-0000-4000-8000-000000000007';
    const ref = { fileRef: 'source-b', line: 1, fileSha256: 'b'.repeat(64) };
    add.handle({ actor: 'engineer', scopeId: null, input: { id, ref } });
    const call = { actor: 'engineer' as const, scopeId: null, input: { id, refs: [ref], target: { kind: 'round', roundId: '14740000-0000-4000-8000-000000000001' } } };
    expect(hand.handle(call).data).toMatchObject({ handedOff: 1, alreadyAttached: 0 });
    expect(hand.handle(call).data).toMatchObject({ handedOff: 0, alreadyAttached: 1 });
    expect(() => hand.handle({ ...call, input: { ...call.input, id: '14730000-0000-4000-8000-000000000001' } })).toThrow();
  });
  it('does not reveal another actor’s saved investigation', () => {
    expect(endpoint(investigationDetailEndpoint.id).handle({ ...input({ investigationId: '14730000-0000-4000-8000-000000000001' }), actor: 'viewer' })).toBeNull();
  });
});

describe('synthetic window read for a Round sample list (#1475)', () => {
  it('answers the selected line for a file the explorer catalog does not know, from the supplied source owner and file', () => {
    const answer = endpoint(windowEndpoint.id).handle(input({ sourceOwner: 'synthetic-team', fileRef: 's3://synthetic/sample-01.log', line: 186, before: 1, after: 1 }));
    expect(answer.state).toBe('ok');
    expect(answer.rows.map((r: { line: number }) => r.line)).toEqual([185, 186, 187]);
    expect(answer.rows.every((r: { fileRef: string }) => r.fileRef === 's3://synthetic/sample-01.log')).toBe(true);
    expect(answer.rows[1].text).toMatch(/^186 Module 1 End Job-1/);
  });
  it('still answers no rows for a revoked or absent source owner', () => {
    for (const owner of ['synthetic-revoked', 'synthetic-absent']) {
      expect(endpoint(windowEndpoint.id).handle(input({ sourceOwner: owner, fileRef: 's3://synthetic/sample-01.log', line: 1, before: 0, after: 0 })).rows).toEqual([]);
    }
  });
});

describe('knowledge handoff mock (#1474c)', () => {
  const id = '14730000-0000-4000-8000-000000000008';
  const call = (endpointId: string, params: unknown = {}) => endpoint(`logExplorer.${endpointId}`).handle(input(params));
  const hand = () => logAnalysisActionsMock.find(a => a.spec.id === evidenceHandoff.id)!;
  it('identifies the selectable model alongside the synthetic equipment ID (#4038)', () => {
    const parsed = call('parsed', { sourceOwner: 'synthetic-ok', fileRef: 'source-b', line: 1051 });
    const model = call('handoffModels', { q: 'MX-100', page: 0, pageSize: 20 }).rows[0];
    expect(parsed.extractedFields.EquipmentId).toBe(`EQSYNTH (${model.code})`);
  });
  it('projects the seeded Round’s pickable model via handoffRoundModel while keeping handoffCheck free of roundModel', () => {
    const { roundModel } = call('handoffRoundModel', { investigationId: ROUND_INVESTIGATION });
    const { rows } = call('handoffModels', { q: null, page: 0, pageSize: 20 });
    expect(roundModel).toEqual({ id: rows[0].id, code: rows[0].code, name: rows[0].name });
    expect(call('handoffRoundModel', { investigationId: id })).toEqual({ roundModel: null });
    expect(endpoint('logExplorer.handoffRoundModel').handle({ ...input({ investigationId: ROUND_INVESTIGATION }), actor: 'viewer' })).toEqual({ roundModel: null });
    expect(call('handoffCheck', { investigationId: ROUND_INVESTIGATION })).not.toHaveProperty('roundModel');
    expect(call('handoffCheck', { investigationId: id })).not.toHaveProperty('roundModel');
  });
  it.each(['check', 'save'] as const)('uses a readable custom synthetic file in the adapter %s', async phase => {
    const menu = { id: 'log-explorer', group: groupId('logAnalysis'), permission: 'platform:view', requiresScope: false } as MenuMeta;
    const adapter = createMockAdapter({
      endpoints: logAnalysisMock, actions: logAnalysisActionsMock, registry: { menus: [menu] },
      permissions: [...KERNEL_PERMISSIONS, menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], latency: 0,
    });
    setRole('engineer');
    const sourceOwner = 'synthetic-ok';
    const ref = { fileRef: 'custom.log', line: 1, fileSha256: 'a'.repeat(64) };
    const act = (name: string, input: Record<string, unknown>, expectedVersion?: string) =>
      adapter.menuAction({ action: `logExplorer.${name}`, context: {}, input, idempotencyKey: crypto.randomUUID(), expectedVersion });
    const query = (name: string, params: Record<string, unknown>) =>
      adapter.menuQuery({ endpoint: `logExplorer.${name}`, context: {}, params });
    const created = await act('investigationCreate', { title: 'Custom sample', origin: 'standalone', sampleSet: { sourceOwner, files: [{ fileRef: ref.fileRef, sha256: ref.fileSha256, order: 1 }] } });
    expect(created.outcome).toBe('ok');
    const { id } = created.data as { id: string };
    const location = { fileRef: ref.fileRef, line: ref.line };
    expect(await query('window', { sourceOwner, ...location, before: 0, after: 0 })).toMatchObject({ outcome: 'ok', data: { rows: [expect.objectContaining(location)] } });
    if (phase === 'check') {
      expect(await query('handoffCheck', { investigationId: id, ref: location })).toMatchObject({ outcome: 'ok', data: { refs: [{ ...location, status: 'ok' }] } });
    } else {
      const target = { kind: 'knowledgeDraft', mode: 'create', owner: { modelId: '14740000-0000-4000-8000-000000000010' }, title: 'Custom sample draft', observation: 'Observation' };
      expect(await act('evidenceHandoff', { id, refs: [ref], add: ref, target }, '1')).toMatchObject({ outcome: 'ok', version: '2', data: { handedOff: 1 } });
    }
  });
  it('checks a seeded mismatch and unresolved ref without source bodies', () => {
    const check = call('handoffCheck', { investigationId: id });
    expect(check).toMatchObject({ state: 'ok', refs: expect.arrayContaining([expect.objectContaining({ status: 'hash_mismatch' }), expect.objectContaining({ status: 'unresolved' })]) });
    expect(check.refs.every((r: object) => Object.keys(r).length === 3)).toBe(true);
  });
  it('creates and appends with de-duplication and updates the caller-only list', () => {
    const detail = call('investigationDetail', { investigationId: id });
    const refs = detail.evidence.slice(0, 2).map(({ ref }: { ref: unknown }) => ref);
    const target = { kind: 'knowledgeDraft', mode: 'create', owner: { modelId: call('handoffModels', { q: null, page: 0, pageSize: 20 }).rows[0].id }, title: '새 합성 초안', observation: '관찰 사실' };
    const created = hand().handle({ actor: 'engineer', scopeId: null, input: { id, refs, target } });
    expect(created.data).toMatchObject({ targetKind: 'knowledgeDraft', handedOff: 2 });
    const appended = hand().handle({ actor: 'engineer', scopeId: null, input: { id, refs, target: { kind: 'knowledgeDraft', mode: 'append', draftId: created.data.targetId, draftExpectedVersion: created.data.draftVersion } } });
    expect(appended.data.draftVersion).not.toBe(created.data.draftVersion);
    expect(call('handoffDrafts').rows.find((r: { draftId: string }) => r.draftId === created.data.targetId).evidenceCount).toBe(2);
    expect(endpoint('logExplorer.handoffDrafts').handle({ ...input({}), actor: 'viewer' }).rows).toEqual([]);
  });
  it('exposes a reproducible field refusal and draft conflict for capture', () => {
    const detail = call('investigationDetail', { investigationId: id });
    const target = { kind: 'knowledgeDraft', mode: 'create', owner: { modelId: '14740000-0000-4000-8000-000000000010' }, title: '[field-error]', observation: '관찰 사실' };
    expect(() => hand().handle({ actor: 'engineer', scopeId: null, input: { id, refs: [detail.evidence[0].ref], target } })).toThrow();
    expect(() => hand().handle({ actor: 'engineer', scopeId: null, input: { id, refs: [detail.evidence[0].ref], target: { ...target, title: '[conflict]' } } })).toThrow();
  });
  it.each(['conflict', 'field-error'])('matches a %s marker inside a title', marker => {
    const detail = call('investigationDetail', { investigationId: id });
    const target = { kind: 'knowledgeDraft', mode: 'create', owner: { modelId: '14740000-0000-4000-8000-000000000010' }, title: `검사 [${marker}] 재현`, observation: '관찰 사실' };
    expect(() => hand().handle({ actor: 'engineer', scopeId: null, input: { id, refs: [detail.evidence[0].ref], target } })).toThrow();
  });
  it('forwards fresh Round handoffs with a timestamp to the owning lifecycle mock store and skips duplicates (C2 / #4133)', () => {
    const received: { roundId: string; count: number; actor: string; at: string }[] = [];
    setExplorerMockRoundHandoff((roundId, refs, actor, at) => {
      received.push({ roundId, count: refs.length, actor, at });
    });
    try {
      const add = logAnalysisActionsMock.find(a => a.spec.id === evidenceAdd.id)!;
      const ref = { fileRef: 'source-b', line: 42, fileSha256: 'b'.repeat(64) };
      add.handle({ actor: 'engineer', scopeId: null, input: { id: ROUND_INVESTIGATION, ref } });
      const first = hand().handle({ actor: 'engineer', scopeId: null, input: { id: ROUND_INVESTIGATION, refs: [ref], target: { kind: 'round', roundId: ROUND_ID } } });
      expect(first.data).toMatchObject({ targetKind: 'round', handedOff: 1, alreadyAttached: 0 });
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({ roundId: ROUND_ID, count: 1, actor: 'engineer' });
      expect(Number.isNaN(Date.parse(received[0]!.at))).toBe(false);

      const second = hand().handle({ actor: 'engineer', scopeId: null, input: { id: ROUND_INVESTIGATION, refs: [ref], target: { kind: 'round', roundId: ROUND_ID } } });
      expect(second.data).toMatchObject({ targetKind: 'round', handedOff: 0, alreadyAttached: 1 });
      expect(received).toHaveLength(1);
    } finally {
      setExplorerMockRoundHandoff(null);
    }
  });
  it('checks an unstored sample-set candidate in handoffCheck when open and below cap (#4038 b)', () => {
    const emptyId = '14730000-0000-4000-8000-000000000001';
    expect(call('handoffCheck', { investigationId: emptyId, ref: { fileRef: 'source-b', line: 5 } })).toEqual({
      state: 'ok',
      refs: [{ fileRef: 'source-b', line: 5, status: 'ok' }],
    });
    expect(call('handoffCheck', { investigationId: emptyId, ref: { fileRef: 'source-b', line: 2000 } })).toEqual({
      state: 'ok',
      refs: [{ fileRef: 'source-b', line: 2000, status: 'unresolved' }],
    });
    expect(call('handoffCheck', { investigationId: emptyId, ref: { fileRef: 'outside.log', line: 5 } })).toEqual({
      state: 'ok',
      refs: [],
    });
    const archive = logAnalysisActionsMock.find(a => a.spec.id === 'logExplorer.investigationArchive')!;
    archive.handle({ actor: 'engineer', scopeId: null, input: { id: emptyId } });
    expect(call('handoffCheck', { investigationId: emptyId, ref: { fileRef: 'source-b', line: 5 } })).toEqual({
      state: 'ok',
      refs: [],
    });
  });
  it('adds a fresh line and creates a draft atomically via evidenceHandoff.add, and leaves state untouched on refusal (#4038 b)', () => {
    const freshId = '14730000-0000-4000-8000-000000000001';
    const ref = { fileRef: 'source-b', line: 7, fileSha256: 'b'.repeat(64) };
    const target = { kind: 'knowledgeDraft' as const, mode: 'create' as const, owner: { modelId: '14740000-0000-4000-8000-000000000010' }, title: '원자 추가 초안', observation: '관찰 사실' };

    expect(hand().validate?.({ id: freshId, refs: [ref], add: { ...ref, note: 'x' }, target })).not.toEqual([]);
    expect(hand().validate?.({ id: freshId, refs: [ref], add: ref, target: { kind: 'round', roundId: ROUND_ID } })).not.toEqual([]);
    expect(hand().validate?.({ id: freshId, refs: [{ ...ref, line: 8 }], add: ref, target })).not.toEqual([]);

    expect(() => hand().handle({ actor: 'engineer', scopeId: null, input: { id: freshId, refs: [{ ...ref, line: 2000 }], add: { ...ref, line: 2000 }, target } })).toThrow();
    expect(() => hand().handle({ actor: 'engineer', scopeId: null, input: { id: freshId, refs: [ref], add: ref, target: { ...target, title: '[field-error]' } } })).toThrow();
    expect(call('investigationDetail', { investigationId: freshId }).evidence).toEqual([]);
    expect(call('investigationDetail', { investigationId: freshId }).version).toBe('1');

    const created = hand().handle({ actor: 'engineer', scopeId: null, input: { id: freshId, refs: [ref], add: ref, target } });
    expect(created.version).toBe('2');
    expect(created.data).toMatchObject({ targetKind: 'knowledgeDraft', handedOff: 1, draftVersion: '1' });
    const after = call('investigationDetail', { investigationId: freshId });
    expect(after.version).toBe('2');
    expect(after.evidence.map((e: { ref: unknown }) => e.ref)).toEqual([ref]);

    expect(() => hand().handle({ actor: 'engineer', scopeId: null, input: { id: freshId, refs: [ref], add: ref, target } })).toThrow();
    const held = hand().handle({ actor: 'engineer', scopeId: null, input: { id: freshId, refs: [ref], target: { ...target, title: '기존 줄 재사용' } } });
    expect(held.version).toBe('2');
    expect(call('investigationDetail', { investigationId: freshId }).evidence).toHaveLength(1);
  });
});
