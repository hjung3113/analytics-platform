import { buildQuery, isAnswered, type ApiResponse, type GlobalContext, type Pair } from '@ap/contracts';

/** Chart pins: the workspace itself drops a retired one from the address, so they are the one page key that no person's act stands for. */
export const PINS_KEY = 'pins';

/** The applied analysis as the URL codec writes it, in one key order and without pins. */
const addressOf = (global: GlobalContext, page: readonly Pair[]) =>
  buildQuery(global, page.filter(([key]) => key !== PINS_KEY).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** The address a saved view was opened at, when that opening took the picked equipment away, and the session it was opened in. */
export type EquipmentClearOpening = { readonly owner: string; readonly address: string };

export function equipmentClearOpening(owner: string, after: { readonly global: GlobalContext; readonly page: readonly Pair[] }): EquipmentClearOpening {
  return { owner, address: addressOf(after.global, after.page) };
}

/**
 * The notice lasts while the screen is still at the address the opening made. It names no list of changes that end it, so none can be forgotten (#4764):
 * conditions, drill, checks, equipment and every other key count, whoever adds one later.
 */
export function equipmentClearHolds(opened: EquipmentClearOpening | null, owner: string, global: GlobalContext, page: readonly Pair[]): boolean {
  return opened !== null && opened.owner === owner && opened.address === addressOf(global, page);
}

/**
 * Whether an answer may explain that selected equipment does not match the conditions. Every confirmed finding says that data is missing or late (06 §19),
 * and then absence from the answer proves nothing; an `unknown` finding is no such statement.
 */
export function isConclusivePopulation(response: Pick<ApiResponse<unknown>, 'outcome' | 'assessments'> | null | undefined): boolean {
  return !!response && isAnswered(response.outcome) && !response.assessments.some(finding => finding.state === 'confirmed');
}
