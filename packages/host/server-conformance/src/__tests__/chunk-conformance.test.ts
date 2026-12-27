import { describe, expect, it } from 'vitest';
import {
  chunkParamsProblem, defineEndpoint, menuPermission,
  type ApiResponse, type MenuQuery, type PlatformAdapter,
} from '@ap/contracts';
import { planServerConformance, runServerConformance, type ServerConformanceHarness } from '../index';

const chunkEndpoint = defineEndpoint<{ from: string; to: string; version: string }, unknown>({
  id: 'syn.bars',
  menuId: 'syn',
  paramKeys: { from: true, to: true, version: true },
  permission: menuPermission('analytics:view'),
  requiresScope: false,
  context: { time: 'apply' },
  kinds: ['coverage'],
  limits: { maxRows: 100 },
  mergeTimeDomain: false,
  chunk: { maxMinutes: 30 },
});

describe('server-conformance chunk refusals', () => {
  it.each([30, Number.MAX_SAFE_INTEGER])('isolates each refusal with a maxMinutes of %s', async maxMinutes => {
    const spec = { ...chunkEndpoint, chunk: { maxMinutes } };
    let simulateStaleVersion = false;
    const adapter = {
      menuQuery: async (req: MenuQuery): Promise<ApiResponse<unknown>> => {
        if (req.endpoint !== chunkEndpoint.id) {
          return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'c', message: 'unknown' };
        }
        const problem = simulateStaleVersion ? 'chunk_version_changed' : chunkParamsProblem(
          spec.chunk,
          req.context,
          (req.params ?? {}) as Record<string, unknown>,
        );
        if (problem) {
          return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'c', message: problem };
        }
        return {
          outcome: 'empty',
          data: [],
          assessments: [{ kind: 'coverage', state: 'unknown', reason: 'source_unavailable' }],
          trust: null,
          correlationId: 'c',
        };
      },
    } as unknown as PlatformAdapter;

    const harness: ServerConformanceHarness = {
      adapter,
      context: { scopeId: 'MEM', from: '2026-09-25T00:00:00', to: '2026-09-25T08:00:00' },
      foreignScopeId: 'OTHER',
      cases: [{
        spec,
        params: { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1' },
      }],
      ports: {
        entity: { ref: { type: 'equipment', id: 'EQ-1', scopeId: 'MEM' }, permission: menuPermission('analytics:view') },
        annotation: { chartId: 'c1', from: '2026-09-25T00:00:00', to: '2026-09-25T01:00:00', permission: menuPermission('analytics:view') },
        usage: { name: 'entry', menuId: 'syn', spaceId: null, path: '/syn', at: 1, sessionId: 's1' },
        clientError: { correlationId: 'c1', menuId: 'syn', spaceId: null, path: '/syn', name: 'Error' },
        otherGrantedScopeId: 'OTHER-GRANTED',
      },
      implemented: ['menuQuery'],
      asGranted: (run) => run(),
      asConsole: (run) => run(),
      asOtherAnnotator: (run) => run(),
      withoutPermission: async (_permission, run) => run(),
    };

    const planned = planServerConformance(harness);
    const chunkChecks = planned.filter((check) => check.id.startsWith('syn.bars · chunk '));
    expect(chunkChecks.map((check) => check.id)).toEqual([
      'syn.bars · chunk from before context.from → error',
      'syn.bars · chunk to after context.to → error',
      ...(maxMinutes === 30 ? ['syn.bars · chunk window longer than maxMinutes → error'] : []),
      'syn.bars · chunk reversed window (from >= to) → error',
      'syn.bars · chunk impossible calendar date → error',
      'syn.bars · chunk blank version → error',
      'syn.bars · chunk version over 200 chars → error',
    ]);

    const results = await runServerConformance(harness);
    const chunkResults = results.filter((result) => result.id.startsWith('syn.bars · chunk '));
    expect(chunkResults.map(result => [result.id, result.status])).toEqual(chunkChecks.map(check => [check.id, 'passed']));
    simulateStaleVersion = true;
    const failures = await Promise.all(chunkChecks.map(check => check.run()));
    expect(failures).toEqual(chunkChecks.map(() => expect.stringContaining('got error (chunk_version_changed)')));
  });
});
