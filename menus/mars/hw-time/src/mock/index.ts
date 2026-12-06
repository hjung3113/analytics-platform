/** Mock endpoint list exported only to the platform-web dev assembly. */
import { hwTimeMock as existing } from './hwTime';
import { hwTimeOverviewMock } from './overview';
import { hwTimeNewPanelMock } from './newPanels';
import { MAX_EQUIPMENT_ROWS } from './syntheticEquipment';

/** Keep the shared fixed-selection limit, including selections offered by time-domain recovery (06 §6.4, #2868). */
export const hwTimeMock = [...existing, ...hwTimeOverviewMock, ...hwTimeNewPanelMock].map(endpoint => ({
  ...endpoint,
  maxFixedEquipment: MAX_EQUIPMENT_ROWS,
}));
