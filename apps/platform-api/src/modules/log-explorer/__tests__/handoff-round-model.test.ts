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

describe('handoffCheck Round model projection (#4038)', () => {
  it.each(['verified', 'inactive', 'hidden model', 'unreadable Round', 'Round access changed', 'no intake permission', 'handoff access changed'] as const)('handles a %s model without exposing unpickable values', async state => {
    vi.mocked(getOwned).mockResolvedValue({ origin: 'round', roundId, evidence: [] } as NonNullable<Awaited<ReturnType<typeof getOwned>>>);
    vi.mocked(holdsMenuPermission).mockResolvedValue(state !== 'handoff access changed');
    const getRoundSourceBinding = vi.fn(async () => state === 'unreadable Round' ? null : { sampleSet, ownerModelId: model.id });
    if (state === 'Round access changed') getRoundSourceBinding.mockResolvedValueOnce({ sampleSet, ownerModelId: model.id }).mockResolvedValueOnce(null);
    const listModels = vi.fn(async () => ({ rows: state === 'hidden model' ? [] : [{ ...model, active: state !== 'inactive' }] }));
    const getModel = vi.fn(async () => state === 'hidden model' ? null : { id: model.id, vendorId: 'v', name: model.name, active: state !== 'inactive' });
    const deps = {
      lifecycleRead: { getRoundSampleSet: async () => sampleSet, getRoundSourceBinding },
      handoff: {
        sourceReadPort: {},
        sourceOwnerAccess: { allows: async () => true },
        currentActor: async (_tx: unknown, who: unknown) => who,
        draftIntake: { canIntake: async () => state !== 'no intake permission' },
        knowledgeLookup: { listModels, getModel },
      },
    } as unknown as InvestigationDeps;
    const endpoint = defined(handoffEndpoints(deps).find(item => item.spec.id === 'logExplorer.handoffCheck'));
    const actor = { actor_id: 'actor', workspace_id: 'workspace', role_level: 'developer' } as const;
    const result = await endpoint.handle({ actor, params: { investigationId }, scopes: [], context: {}, sessionVersion: async () => 'test', correlationId: 'test' });
    expect(getRoundSourceBinding).toHaveBeenCalledWith(deps.db, actor.workspace_id, roundId, expect.anything());
    if (state === 'verified') {
      expect(listModels).toHaveBeenCalledWith(deps.db, actor.workspace_id, { modelId: model.id, q: null, page: 0, pageSize: 1 }, actor.actor_id);
      expect(result).toMatchObject({ data: { roundModel: { id: model.id, code: model.code, name: model.name } } });
    } else if (state === 'handoff access changed') {
      expect(result).toMatchObject({ data: null });
      expect(listModels).not.toHaveBeenCalled();
    } else {
      expect(result).toMatchObject({ data: { roundModel: null } });
      expect(JSON.stringify(result)).not.toContain(model.id);
      if (state === 'unreadable Round' || state === 'Round access changed' || state === 'no intake permission') expect(listModels).not.toHaveBeenCalled();
    }
  });
});

describe('handoffCheck for one stored line (#4038)', () => {
  it.each(['stored', 'missing'] as const)('checks a %s location without reading other stored evidence', async state => {
    const chosen = { fileRef: 'synthetic', line: 1, fileSha256: 'a'.repeat(64) };
    const sample = { ...sampleSet, files: [{ fileRef: chosen.fileRef, sha256: chosen.fileSha256, order: 1 }] };
    vi.mocked(holdsMenuPermission).mockResolvedValue(true);
    vi.mocked(getOwned).mockResolvedValue({ origin: 'standalone', evidence: [chosen, { ...chosen, line: 2 }], sampleSet: sample } as NonNullable<Awaited<ReturnType<typeof getOwned>>>);
    vi.mocked(resolveHandoffRefs).mockResolvedValueOnce(state === 'stored' ? [true] : []);
    const deps = {
      handoff: {
        sourceReadPort: {},
        sourceOwnerAccess: { allows: async () => true },
        currentActor: async (_tx: unknown, who: unknown) => who,
      },
    } as unknown as InvestigationDeps;
    const endpoint = defined(handoffEndpoints(deps).find(item => item.spec.id === 'logExplorer.handoffCheck'));
    const actor = { actor_id: 'actor', workspace_id: 'workspace', role_level: 'developer' } as const;
    const ref = { fileRef: chosen.fileRef, line: state === 'stored' ? chosen.line : 3 };
    const result = await endpoint.handle({ actor, params: { investigationId, ref }, scopes: [], context: {}, sessionVersion: async () => 'test', correlationId: 'test' });
    expect(resolveHandoffRefs).toHaveBeenLastCalledWith(deps.handoff, actor, sample.sourceOwner, state === 'stored' ? [chosen] : [], undefined, undefined, undefined);
    expect(result.data).toEqual({ state: 'ok', refs: state === 'stored' ? [{ fileRef: chosen.fileRef, line: chosen.line, status: 'ok' }] : [] });
  });
  it('rejects a supplied hash in the location key', () => {
    const deps = { handoff: {} } as unknown as InvestigationDeps;
    const endpoint = defined(handoffEndpoints(deps).find(item => item.spec.id === 'logExplorer.handoffCheck'));
    expect(endpoint.validate({ investigationId, ref: { fileRef: 'synthetic', line: 1, fileSha256: 'a'.repeat(64) } }).ok).toBe(false);
  });
});
