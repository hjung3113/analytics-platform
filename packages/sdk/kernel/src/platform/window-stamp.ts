import { isRecord } from '@ap/contracts';
import { addressPath, addressStateReference } from '../context/address-state-reference';
import { hasPersonalSettings, withPersonalSettings } from '../links/detail-expansion';
import { isSharePath } from '../registry/registry';

/** The history-state field of an entry that shows the screen of an earlier one: the settings window opened over it (ADR-0191). Other fields stay untouched. */
export const OVER_STATE_KEY = 'apOver';
const OVER_STATE_VERSION = 1;

/** `step` names the screen's step the entry shows; it outlives the window. */
export type ScreenOver = { step: string };

function readField(state: unknown) {
  const field = isRecord(state) ? state[OVER_STATE_KEY] : undefined;
  return isRecord(field) && field.v === OVER_STATE_VERSION && typeof field.step === 'string' && field.step !== '' ? { step: field.step, back: field.back === true } : undefined;
}
export function readOver(state: unknown): ScreenOver | undefined {
  const field = readField(state);
  return field && { step: field.step };
}
/** The entry says that the one behind it is the screen its window is over. A document trusts that only where it loads; from then on it knows itself (`paired`). */
export const saysBack = (state: unknown) => readField(state)?.back === true;

/** `state` with just this `over`: one that an earlier window left is dropped. */
export function withOver(state: unknown, over: ScreenOver | undefined, back: boolean): unknown {
  if (over) return { ...(isRecord(state) ? state : {}), [OVER_STATE_KEY]: { v: OVER_STATE_VERSION, step: over.step, ...(back && { back }) } };
  if (!isRecord(state) || !(OVER_STATE_KEY in state)) return state;
  const { [OVER_STATE_KEY]: _over, ...rest } = state;
  return rest;
}

/** A share link that is not resolved yet, long or short, shows no screen a window could be over. `short`: addresses are kept short. */
const isUnresolvedShare = (url: string, short: boolean) => isSharePath(addressPath(url)) || (short && addressStateReference(url) !== null);

/** An address without the window's key, and whether it says the window is open. */
export function splitWindow(raw: string, short: boolean): { url: string; window?: true } {
  if (!hasPersonalSettings(raw) || isUnresolvedShare(raw, short)) return { url: raw };
  return { url: withPersonalSettings(raw, false), window: true };
}

/** The address of an entry with or without the window. */
export const windowHref = (url: string, window: boolean | undefined) => (window ? withPersonalSettings(url, true) : url);
export const canHoldWindow = (url: string, short: boolean) => !isUnresolvedShare(url, short);
