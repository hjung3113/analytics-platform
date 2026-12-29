/** Boundary-event fixture endpoints for the chunk and summary regressions. */
import { wallClockEpochMs } from '@ap/contracts';
// eslint-disable-next-line no-restricted-imports -- the boundary-event fixture is used only by this menu's tests.
import { MockRequestError, defineMockEndpoint, type AnyMockEndpoint } from '@ap/mock-server';
import { mcc, type MccBarRow, type MccSummaryRow } from '../../endpoints';
import { baseChunkVersion, generateMccBars, generateMccSummary } from './test-support';

export { generateMccBars, generateMccSummary, splitMccChunks, SYNTHETIC_MCC_MODULES } from './test-support';

const versionGeneration = new Map<string, number>();

function versionKey(equipmentId: string, from: string, to: string): string {
  return `${equipmentId}|${from}|${to}`;
}

/** Current version of one synthetic chunk. */
export function currentMccChunkVersion(equipmentId: string, from: string, to: string): string {
  const gen = versionGeneration.get(versionKey(equipmentId, from, to)) ?? 1;
  return baseChunkVersion(equipmentId, from, to, gen);
}

/** Bumps a chunk's version so requests carrying the previous version receive `chunk_version_changed`. */
export function bumpMccChunkVersion(equipmentId: string, from: string, to: string): string {
  const key = versionKey(equipmentId, from, to);
  const next = (versionGeneration.get(key) ?? 1) + 1;
  versionGeneration.set(key, next);
  return baseChunkVersion(equipmentId, from, to, next);
}

/** Restores all chunk versions to their initial generation. */
export function resetMccChunkVersions(): void {
  versionGeneration.clear();
}

export const mccMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(mcc.summary, {
    handle: ({ equipment, context }): readonly MccSummaryRow[] => {
      const target = equipment[0];
      if (!target || !context.from || !context.to) return [];
      return generateMccSummary(target.equipmentId, context.from, context.to, currentMccChunkVersion);
    },
    isEmpty: rows => rows.length === 0,
    source: 'synthetic.mcc',
  }),
  defineMockEndpoint(mcc.bars, {
    handle: ({ equipment, params }): readonly MccBarRow[] => {
      const target = equipment[0];
      if (!target) return [];
      const expectedVersion = currentMccChunkVersion(target.equipmentId, params.from, params.to);
      if (params.version !== expectedVersion) {
        throw new MockRequestError('chunk_version_changed');
      }
      const fromMs = wallClockEpochMs(params.from);
      const toMs = wallClockEpochMs(params.to);
      if (fromMs === null || toMs === null || !(fromMs < toMs)) {
        throw new MockRequestError('chunk params from and to must be calendar times YYYY-MM-DDTHH:mm:ss');
      }
      return generateMccBars(target.equipmentId, fromMs, toMs);
    },
    source: 'synthetic.mcc',
  }),
];
