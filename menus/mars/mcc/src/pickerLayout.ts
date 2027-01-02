export const PICKER_ROW_HEIGHT = 28;
export const PICKER_KINDS_HEIGHT = 40;
export const SEARCH_BLOCK_HEIGHT_PX = 44;
export const CHOSEN_LOADING_HEIGHT_PX = 134;

export function chosenBlockWantedHeight(count: number, loading: boolean): number {
  // Reserve the usual opening space during the read, then fit every available row.
  const rows = count > 0 ? count * PICKER_ROW_HEIGHT + 9 : 0;
  return loading ? Math.max(CHOSEN_LOADING_HEIGHT_PX, rows) : rows;
}
