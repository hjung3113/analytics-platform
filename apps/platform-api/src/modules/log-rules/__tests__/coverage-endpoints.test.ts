import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadCoverageCatalog = vi.fn();
vi.mock('../repositories/coverage-read.js', () => ({ loadCoverageCatalog: (...a: unknown[]) => loadCoverageCatalog(...a) }));

import { defined } from '../../../test-support/defined.js';
import type { CoverageKnowledge, OptionKnowledge } from '../deps.js';
import { coverageEndpoints } from '../coverage-endpoints.js';

const MODEL_ID = '00000000-0000-4000-8000-000000000001';
const SOFTWARE_ID = '00000000-0000-4000-8000-000000000002';
const ACTOR = { actor_id: 'actor-1', workspace_id: 'ws-1' } as never;
const PIN_WITH_EXTRA = {
  revisionId: 'rev-1',
  changeSetDigest: 'a'.repeat(64),
  leaked: 'provider-only',
};
const MODEL_ROW_WITH_EXTRA = {
  id: MODEL_ID,
  code: 'M-1',
  name: 'Model 1',
  active: true,
  vendorName: 'Vendor A',
  leaked: 'provider-only',
};
const SOFTWARE_ROW_WITH_EXTRA = {
  id: SOFTWARE_ID,
  versionLabel: '1.0.0',
  name: 'SW 1',
  active: true,
  leaked: 'provider-only',
};

function makeEndpoints(knowledgeLookup: CoverageKnowledge & OptionKnowledge) {
  const db = {
    transaction: async <T>(fn: (tx: never) => Promise<T>) => fn({} as never),
  } as never;
  const [coverage, modelOptions, softwareOptions, coverageSummary] = coverageEndpoints({
    db,
    checkService: {} as never,
    knowledgeLookup,
  });
  return { coverage, modelOptions, softwareOptions, coverageSummary };
}

function handlerArgs(params: Record<string, unknown>) {
  return {
    actor: ACTOR,
    scopes: [],
    sessionVersion: async () => 'v1',
    context: {},
    params,
    correlationId: 'corr-1',
  };
}

beforeEach(() => loadCoverageCatalog.mockReset());

describe('coverageEndpoints knowledgeLookup boundary copy', () => {
  it('strips extra provider keys and preserves declared field order on modelOptions and softwareOptions', async () => {
    const endpoints = makeEndpoints({
      listEffectiveRequirements: vi.fn(),
      listModels: vi.fn().mockResolvedValue({ rows: [MODEL_ROW_WITH_EXTRA], total: 1 }),
      listSoftware: vi.fn().mockResolvedValue([SOFTWARE_ROW_WITH_EXTRA]),
    });

    const models = await endpoints.modelOptions.handle(handlerArgs({ page: 0, pageSize: 20 }));
    expect(models).toEqual({
      outcome: 'ok',
      data: {
        rows: [{ id: MODEL_ID, code: 'M-1', name: 'Model 1', active: true, vendorName: 'Vendor A' }],
        total: 1,
        page: 0,
        pageSize: 20,
      },
    });
    const modelRow = defined(models.outcome === 'ok' ? models.data.rows[0] : undefined, 'modelRow');
    expect(Object.keys(modelRow)).toEqual(['id', 'code', 'name', 'active', 'vendorName']);
    expect('leaked' in modelRow).toBe(false);

    const software = await endpoints.softwareOptions.handle(handlerArgs({ modelId: MODEL_ID }));
    expect(software).toEqual({
      outcome: 'ok',
      data: {
        rows: [{ id: SOFTWARE_ID, versionLabel: '1.0.0', name: 'SW 1', active: true }],
      },
    });
    const softwareRow = defined(software.outcome === 'ok' ? software.data.rows[0] : undefined, 'softwareRow');
    expect(Object.keys(softwareRow)).toEqual(['id', 'versionLabel', 'name', 'active']);
    expect('leaked' in softwareRow).toBe(false);
  });

  it.each([
    {
      label: 'computable coverage',
      spec: { state: 'ok' as const, specPin: PIN_WITH_EXTRA, requirements: [{ key: 'm', kind: 'module' as const, moduleKey: 'm' }] },
      catalog: {
        received: true,
        revisions: [{ ruleSetKey: 'RS', revision: '1', resultRef: '1', revisionDigest: 'd'.repeat(64) }],
        rules: [{ ruleSetKey: 'RS', revision: '1', ruleKey: 'R1', support: 'supported' as const, requirementIds: ['m'] }],
      },
    },
    {
      label: 'no_catalog coverage',
      spec: { state: 'ok' as const, specPin: PIN_WITH_EXTRA, requirements: [{ key: 'm', kind: 'module' as const, moduleKey: 'm' }] },
      catalog: { received: false, revisions: [], rules: [] },
    },
    {
      label: 'ambiguous_key coverage',
      spec: { state: 'ambiguous_key' as const, specPin: PIN_WITH_EXTRA, requirements: [] as [], ambiguousKeys: ['a/b/c'] },
      catalog: { received: false, revisions: [], rules: [] },
    },
  ])('strips extra provider keys and preserves declared field order on specPin ($label)', async ({ spec, catalog }) => {
    loadCoverageCatalog.mockResolvedValue(catalog);
    const endpoints = makeEndpoints({
      listEffectiveRequirements: vi.fn().mockResolvedValue(spec),
      listModels: vi.fn(),
      listSoftware: vi.fn(),
    });

    const result = await endpoints.coverage.handle(handlerArgs({ modelId: MODEL_ID }));
    expect(result.outcome).toBe('ok');
    const specPin = defined(result.outcome === 'ok' && result.data ? result.data.specPin : undefined, 'specPin');
    expect(specPin).toEqual({ revisionId: 'rev-1', changeSetDigest: 'a'.repeat(64) });
    expect(Object.keys(specPin)).toEqual(['revisionId', 'changeSetDigest']);
    expect('leaked' in specPin).toBe(false);
  });
});
