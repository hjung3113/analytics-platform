import { describe, expect, it, vi } from 'vitest';
import { defined } from '../../../test-support/defined.js';
import { holdsMenuPermission } from '../../platform-port/permissions.js';
import type { InvestigationDeps } from '../deps.js';
import { handoffEndpoints } from '../handoff-endpoints.js';
import { resolveHandoffRefs } from '../handoff-source.js';
import { getOwned } from '../repositories/investigation-read.js';

vi.mock('../repositories/investigation-read.js', () => ({ getOwned: vi.fn() }));
vi.mock('../handoff-source.js', () => ({ resolveHandoffRefs: vi.fn(async () => []) }));
vi.mock('../../platform-port/permissions.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../platform-port/permissions.js')>(),
  holdsMenuPermission: vi.fn(),
}));

const investigationId = '40380000-0000-4000-8000-000000000001';
const roundId = '40380000-0000-4000-8000-000000000002';
const model = { id: '40380000-0000-4000-8000-000000000003', code: 'SYN-A', name: 'Synthetic model A', vendorName: 'Synthetic', active: true };
const sampleSet = { sourceOwner: 'synthetic', files: [] };

const fakeDb = () => {
  const db = {
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };
  return db;
};

describe('handoffRoundModel projection (#4038 C1)', () => {
  it.each([
    'verified',
    'inactive',
    'hidden model',
    'unreadable Round',
    'no owner model',
    'no intake permission',
    'standalone',
    'unknown investigation',
  ] as const)('handles %s without exposing unpickable values and uses the exact model choice lookup', async state => {
    vi.mocked(getOwned).mockResolvedValue(
      state === 'unknown investigation'
        ? null
        : state === 'standalone'
          ? ({ origin: 'standalone', roundId: null, sampleSet, evidence: [] } as NonNullable<Awaited<ReturnType<typeof getOwned>>>)
          : ({ origin: 'round', roundId, evidence: [] } as NonNullable<Awaited<ReturnType<typeof getOwned>>>),
    );
    const getRoundSourceBinding = vi.fn(async () =>
      state === 'unreadable Round'
        ? null
        : { sampleSet, ownerModelId: state === 'no owner model' ? null : model.id },
    );
    const getActiveModelChoice = vi.fn(async () => state === 'hidden model' || state === 'inactive'
      ? null
      : { id: model.id, code: model.code, name: model.name });
    const listModels = vi.fn();
    const getModel = vi.fn();
    const db = fakeDb();
    const deps = {
      db,
      lifecycleRead: { getRoundSampleSet: async () => sampleSet, getRoundSourceBinding },
      handoff: {
        sourceReadPort: {},
        sourceOwnerAccess: { allows: async () => true },
        currentActor: async (_tx: unknown, who: unknown) => who,
        draftIntake: { canIntake: async () => state !== 'no intake permission' },
        knowledgeLookup: { listModels, getModel, getActiveModelChoice },
      },
    } as unknown as InvestigationDeps;
    const endpoint = defined(handoffEndpoints(deps).find(item => item.spec.id === 'logExplorer.handoffRoundModel'));
    const actor = { actor_id: 'actor', workspace_id: 'workspace', role_level: 'developer' } as const;
    const result = await endpoint.handle({
      actor,
      params: { investigationId },
      scopes: [],
      context: {},
      sessionVersion: async () => 'test',
      correlationId: 'test',
    });
    expect(getModel).not.toHaveBeenCalled();
    expect(listModels).not.toHaveBeenCalled();
    if (state === 'verified') {
      expect(getRoundSourceBinding).toHaveBeenCalledWith(deps.db, actor.workspace_id, roundId, expect.anything());
      expect(getActiveModelChoice).toHaveBeenCalledWith(deps.db, actor.workspace_id, model.id, actor.actor_id);
      expect(result).toEqual({ outcome: 'ok', data: { roundModel: { id: model.id, code: model.code, name: model.name } } });
    } else {
      expect(result).toEqual({ outcome: 'ok', data: { roundModel: null } });
      expect(JSON.stringify(result)).not.toContain(model.id);
      if (state === 'unreadable Round' || state === 'no owner model' || state === 'no intake permission' || state === 'standalone' || state === 'unknown investigation') {
        expect(getActiveModelChoice).not.toHaveBeenCalled();
      }
    }
  });
});

describe('handoffCheck for one stored or candidate line (#4038)', () => {
  it.each(['stored', 'candidate', 'outside-sample'] as const)('checks a %s location without reading other stored evidence or roundModel', async state => {
    const chosen = { fileRef: 'synthetic', line: 1, fileSha256: 'a'.repeat(64) };
    const sample = { ...sampleSet, files: [{ fileRef: chosen.fileRef, sha256: chosen.fileSha256, order: 1 }] };
    vi.mocked(holdsMenuPermission).mockResolvedValue(true);
    vi.mocked(getOwned).mockResolvedValue({ status: 'open', origin: 'standalone', evidence: [chosen, { ...chosen, line: 2 }], sampleSet: sample } as NonNullable<Awaited<ReturnType<typeof getOwned>>>);
    vi.mocked(resolveHandoffRefs).mockResolvedValueOnce(state === 'outside-sample' ? [] : [true]);
    const db = fakeDb();
    const deps = {
      db,
      lifecycleRead: { getRoundSampleSet: vi.fn(), getRoundSourceBinding: vi.fn() },
      handoff: {
        sourceReadPort: {},
        sourceOwnerAccess: { allows: async () => true },
        currentActor: async (_tx: unknown, who: unknown) => who,
      },
    } as unknown as InvestigationDeps;
    const endpoint = defined(handoffEndpoints(deps).find(item => item.spec.id === 'logExplorer.handoffCheck'));
    const actor = { actor_id: 'actor', workspace_id: 'workspace', role_level: 'developer' } as const;
    const ref = state === 'stored'
      ? { fileRef: chosen.fileRef, line: chosen.line }
      : state === 'candidate'
        ? { fileRef: chosen.fileRef, line: 3 }
        : { fileRef: 'other-file', line: 3 };
    const expectedRef = state === 'stored'
      ? [chosen]
      : state === 'candidate'
        ? [{ fileRef: chosen.fileRef, line: 3, fileSha256: chosen.fileSha256 }]
        : [];
    const result = await endpoint.handle({ actor, params: { investigationId, ref }, scopes: [], context: {}, sessionVersion: async () => 'test', correlationId: 'test' });
    expect(resolveHandoffRefs).toHaveBeenLastCalledWith(deps.handoff, actor, sample.sourceOwner, expectedRef, undefined, undefined, undefined);
    expect(result.data).toEqual({
      state: 'ok',
      refs: state === 'outside-sample' ? [] : [{ fileRef: ref.fileRef, line: ref.line, status: 'ok' }],
    });
    expect(result.data).not.toHaveProperty('roundModel');
    expect(db.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  it('rejects a supplied hash in the location key', () => {
    const deps = { handoff: {} } as unknown as InvestigationDeps;
    const endpoint = defined(handoffEndpoints(deps).find(item => item.spec.id === 'logExplorer.handoffCheck'));
    expect(endpoint.validate({ investigationId, ref: { fileRef: 'synthetic', line: 1, fileSha256: 'a'.repeat(64) } }).ok).toBe(false);
  });
});
