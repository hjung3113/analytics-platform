import {
  type EquipmentVisualizationMenuDependencies,
  equipmentVisualizationMenuContributions,
} from './composition/equipment-visualization.js';
import { type LogMenuDependencies, logDatasetMenuContributions, logMenuContributions } from './composition/log.js';
import type { MenuDispatchContribution } from './modules/menu-dispatch/types.js';

interface BuiltInMenuDependencies extends LogMenuDependencies {
  uploads: EquipmentVisualizationMenuDependencies['uploads'];
}

/** The shipped product menus. The order is the order of the declared menu permissions; `home.notices` comes before them. */
export function builtInMenuContributions(deps: BuiltInMenuDependencies): readonly MenuDispatchContribution[] {
  const { logExplorer: { db, checkService }, knowledgeLookup, uploads } = deps;
  return [
    ...logMenuContributions(deps),
    ...equipmentVisualizationMenuContributions({ db, checkService, knowledgeLookup, uploads }),
    ...logDatasetMenuContributions(deps),
  ];
}
