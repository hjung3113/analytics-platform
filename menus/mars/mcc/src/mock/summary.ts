import { wallClockEpochMs } from '@ap/contracts';
import { splitMccChunks, type MccBarRow, type MccSummaryRow } from '../endpoints';

export type MockModule = { id: string; name: string; type: string };
export type MccVersionOf = (equipmentId: string, from: string, to: string) => string;
export type MccGenerateBars = (equipmentId: string, from: number, to: number) => MccBarRow[];

/**
 * Counts `mcc.summary` rows over `[fromStr, toStr)` directly from `generateMccBars`
 * so summary counts and busyMs always agree with the decoded bar chunks.
 */
export function summarizeMccBars(
  equipmentId: string,
  fromStr: string,
  toStr: string,
  versionOf: MccVersionOf,
  generateMccBars: MccGenerateBars,
  modules: ReadonlyMap<string, MockModule>,
): MccSummaryRow[] {
  const fromMs = wallClockEpochMs(fromStr);
  const toMs = wallClockEpochMs(toStr);
  if (fromMs === null || toMs === null || !(fromMs < toMs)) return [];

  const chunks = splitMccChunks(fromMs, toMs);
  const declaredModules = new Set<string>();
  const referencedChunkByModule = new Map<string, number>();

  const perChunk = chunks.map((chunk, chunkIdx) => {
    const version = versionOf(equipmentId, chunk.from, chunk.to);
    const bars = generateMccBars(equipmentId, chunk.fromMs, chunk.toMs);
    const byKind = new Map<
      string,
      {
        moduleId: string;
        motion: string;
        fromId: string | null;
        toId: string | null;
        started: number;
        busyMs: number;
      }
    >();

    for (let i = 0; i < bars.length; i++) {
      const row = bars[i]!;
      if (row.type === 'bar' && row.moduleId !== null && row.motion !== null) {
        const key = JSON.stringify([row.moduleId, row.motion, row.fromId, row.toId]);
        let acc = byKind.get(key);
        if (!acc) {
          acc = {
            moduleId: row.moduleId,
            motion: row.motion,
            fromId: row.fromId,
            toId: row.toId,
            started: 0,
            busyMs: 0,
          };
          byKind.set(key, acc);
        }
        if (row.start >= chunk.fromMs && row.start < chunk.toMs) {
          acc.started += 1;
        }
        const clipStart = row.start > chunk.fromMs ? row.start : chunk.fromMs;
        const clipEnd = row.end < chunk.toMs ? row.end : chunk.toMs;
        if (clipEnd > clipStart) {
          acc.busyMs += clipEnd - clipStart;
        }
        declaredModules.add(row.moduleId);
        if (row.fromId !== null && !referencedChunkByModule.has(row.fromId)) {
          referencedChunkByModule.set(row.fromId, chunkIdx);
        }
        if (row.toId !== null && !referencedChunkByModule.has(row.toId)) {
          referencedChunkByModule.set(row.toId, chunkIdx);
        }
      } else if ((row.type === 'gap' || row.type === 'unknown') && row.moduleId !== null) {
        if (!referencedChunkByModule.has(row.moduleId)) {
          referencedChunkByModule.set(row.moduleId, chunkIdx);
        }
      }
    }

    return { chunk, version, byKind, moduleOnlyIds: [] as string[] };
  });

  // Ensure every module named by a route (fromId/toId) or gap/unknown row appears as a moduleId in the answer.
  for (const [refId, chunkIdx] of referencedChunkByModule) {
    if (declaredModules.has(refId)) continue;
    if (!modules.has(refId)) continue;
    declaredModules.add(refId);
    perChunk[chunkIdx]?.moduleOnlyIds.push(refId);
  }

  // Also list every remaining Module of the equipment (even without a bar in the period) as a Module-only row,
  // so Modules met outside the period (e.g. in mcc.visitMotions) still have a name and a type.
  for (const id of modules.keys()) {
    if (declaredModules.has(id)) continue;
    declaredModules.add(id);
    perChunk[0]?.moduleOnlyIds.push(id);
  }

  // A Module can have no rows in an early chunk. Emit Module buckets in equipment order across the whole period.
  const byModule = new Map(Array.from(modules.keys(), id => [id, [] as MccSummaryRow[]]));
  const emptyRows: MccSummaryRow[] = [];
  for (const { chunk, version, byKind, moduleOnlyIds } of perChunk) {
    if (byKind.size === 0 && moduleOnlyIds.length === 0) {
      emptyRows.push({
        from: chunk.from,
        to: chunk.to,
        version,
        moduleId: null,
        moduleName: null,
        moduleType: null,
        motion: null,
        fromId: null,
        toId: null,
        started: 0,
        busyMs: 0,
      });
      continue;
    }

    for (const acc of byKind.values()) {
      const mod = modules.get(acc.moduleId)!;
      byModule.get(mod.id)!.push({
        from: chunk.from,
        to: chunk.to,
        version,
        moduleId: mod.id,
        moduleName: mod.name,
        moduleType: mod.type,
        motion: acc.motion,
        fromId: acc.fromId,
        toId: acc.toId,
        started: acc.started,
        busyMs: acc.busyMs,
      });
    }

    for (const refId of moduleOnlyIds) {
      const mod = modules.get(refId)!;
      byModule.get(mod.id)!.push({
        from: chunk.from,
        to: chunk.to,
        version,
        moduleId: mod.id,
        moduleName: mod.name,
        moduleType: mod.type,
        motion: null,
        fromId: null,
        toId: null,
        started: 0,
        busyMs: 0,
      });
    }
  }

  return [...Array.from(byModule.values()).flat(), ...emptyRows];
}
