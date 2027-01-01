export const PICKER_ROW_HEIGHT = 28;
export const PICKER_CHOSEN_MAX_VISIBLE = 4.5;
export const PICKER_CHOSEN_MIN_VISIBLE = 1.5;
export const PICKER_RESULTS_MIN_VISIBLE = 1.5;
export const PICKER_CHOSEN_PADDING = 8;
export const PICKER_RESULTS_PADDING = 8;
export const PICKER_RESULTS_MAX_HEIGHT = 288;
export const PICKER_KINDS_HEIGHT = 40;
export const PICKER_BORDER_PX = 2;

export const PICKER_CHOSEN_MIN_HEIGHT = Math.round(PICKER_CHOSEN_MIN_VISIBLE * PICKER_ROW_HEIGHT) + PICKER_CHOSEN_PADDING;
export const PICKER_RESULTS_MIN_HEIGHT = Math.round(PICKER_RESULTS_MIN_VISIBLE * PICKER_ROW_HEIGHT) + PICKER_RESULTS_PADDING;
export const PICKER_RESERVED_HEIGHT = PICKER_BORDER_PX + PICKER_KINDS_HEIGHT + PICKER_RESULTS_MIN_HEIGHT;

export function chosenBlockWantedHeight(count: number, loading: boolean): number {
  if (!loading && count <= 0) return 0;
  const rows = loading ? PICKER_CHOSEN_MAX_VISIBLE : Math.min(count, PICKER_CHOSEN_MAX_VISIBLE);
  return Math.round(rows * PICKER_ROW_HEIGHT) + PICKER_CHOSEN_PADDING;
}

/**
 * Computes the chosen-bar block height once from the available room and its wanted rows,
 * reserving kinds and at least 1.5 result rows, without regard to messages.
 */
export function chosenBlockHeight(room: number, wanted: number): number {
  const clampedWanted = Math.max(0, Math.floor(wanted));
  if (clampedWanted <= 0) return 0;
  const chosenMin = Math.min(clampedWanted, PICKER_CHOSEN_MIN_HEIGHT);
  const available = Math.floor(room) - PICKER_RESERVED_HEIGHT;
  return Math.min(clampedWanted, Math.max(chosenMin, available));
}
