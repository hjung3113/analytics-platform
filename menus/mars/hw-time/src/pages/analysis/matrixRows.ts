import type { HwTimeMatrix, HwTimeMatrixCell } from '../../endpoints';

/** Join observations to the eligible matrix rows without assigning a judgement to a missing cell. */
export function matrixRows(matrix: HwTimeMatrix, eligibleModules: ReadonlySet<string>) {
  const modules = matrix.modules.filter(id => eligibleModules.has(id));
  const observations = new Map<string, Map<string, HwTimeMatrixCell>>();
  for (const cell of matrix.cells) {
    if (!eligibleModules.has(cell.moduleId)) continue;
    let byModule = observations.get(cell.equipmentId);
    if (!byModule) {
      byModule = new Map();
      observations.set(cell.equipmentId, byModule);
    }
    byModule.set(cell.moduleId, cell);
  }
  return matrix.equipment.flatMap(equipmentId => {
    const byModule = observations.get(equipmentId);
    return modules.map(moduleId => ({ equipmentId, moduleId, observation: byModule?.get(moduleId) }));
  });
}
