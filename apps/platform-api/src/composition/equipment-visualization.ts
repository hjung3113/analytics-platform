// The equipment visualization product's contributions to the server (#4466 slice 2a): menus and audit
// events. Only the shipped assembly (`../server.ts`, `../menu-contributions.ts`) imports this file.

import { EQV_AUDIT_EVENTS } from '../modules/eqv/audit-events.js';
import { type EqvContributionDeps, eqvContribution } from '../modules/eqv/index.js';
import type { MenuDispatchContribution } from '../modules/menu-dispatch/index.js';

export const equipmentVisualizationAuditEvents = [EQV_AUDIT_EVENTS] as const;

export type EquipmentVisualizationMenuDependencies = EqvContributionDeps;

export function equipmentVisualizationMenuContributions(
  deps: EquipmentVisualizationMenuDependencies,
): readonly MenuDispatchContribution[] {
  return [eqvContribution(deps)];
}
