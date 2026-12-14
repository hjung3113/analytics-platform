/** Mock endpoint list exported only to the platform-web dev assembly. */
import { hwTimeMock as existing } from './hwTime';
import { hwTimeOverviewMock } from './overview';
import { hwTimeNewPanelMock } from './newPanels';
import { MAX_EQUIPMENT_ROWS } from './syntheticEquipment';

/** Example server fixed-selection row cap (24, including time-domain recovery exclusions, 06 §6.4, #2868); distinct from `limits.maxEquipment` (64). */
export const hwTimeMock = [...existing, ...hwTimeOverviewMock, ...hwTimeNewPanelMock].map(endpoint => ({
  ...endpoint,
  maxFixedEquipment: MAX_EQUIPMENT_ROWS,
}));
