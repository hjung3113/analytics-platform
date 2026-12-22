// The equipment visualization product's contributions to the server (#4466 slice 2a): menus only. Only the shipped menu
// list (`../menu-contributions.ts`) imports this file.

import { type EqvContributionDeps, eqvContribution } from '../modules/eqv/index.js';
import type { MenuDispatchContribution } from '../modules/menu-dispatch/index.js';

export type EquipmentVisualizationMenuDependencies = EqvContributionDeps;

export function equipmentVisualizationMenuContributions(
  deps: EquipmentVisualizationMenuDependencies,
): readonly MenuDispatchContribution[] {
  return [eqvContribution(deps)];
}
