import { isRecord } from '@ap/contracts';
import { addressPath, addressStateReference } from '../context/address-state-location';
import { hasPersonalSettings, withPersonalSettings } from '../links/detail-expansion';
import { isSharePath } from '../registry/registry';

/** The history-state field of the entry that opening the settings window pushed over the shown screen (ADR-0191). Other fields stay untouched. */
export const OVER_STATE_KEY = 'apOver';
const OVER_STATE_VERSION = 1;

/** The settings window over the shown screen. `over` names the step of the screen the entry behind shows, so closing is Back; absent for one that a link opened. */
export type ScreenWindow = { over?: string };

function readOver(state: unknown): string | undefined {
  const field = isRecord(state) ? state[OVER_STATE_KEY] : undefined;
  return isRecord(field) && field.v === OVER_STATE_VERSION && typeof field.step === 'string' && field.step !== '' ? field.step : undefined;
}

/** `state` as the entry of `window` holds it; one without `over` keeps no field that an earlier window left. */
export function withOver(state: unknown, window: ScreenWindow | undefined): unknown {
  if (window?.over !== undefined) return { ...(isRecord(state) ? state : {}), [OVER_STATE_KEY]: { v: OVER_STATE_VERSION, step: window.over } };
  if (!isRecord(state) || !(OVER_STATE_KEY in state)) return state;
  const { [OVER_STATE_KEY]: _over, ...rest } = state;
  return rest;
}

/** A share link that is not resolved yet, long or short, shows no screen a window could be over. `short`: addresses are kept short. */
const isUnresolvedShare = (url: string, short: boolean) => isSharePath(addressPath(url)) || (short && addressStateReference(url) !== null);

/** An address without the window's key, and the window it says is open. */
export function splitWindow(raw: string, state: unknown, short: boolean): { url: string; window?: ScreenWindow } {
  if (!hasPersonalSettings(raw) || isUnresolvedShare(raw, short)) return { url: raw };
  const over = readOver(state);
  return { url: withPersonalSettings(raw, false), window: over === undefined ? {} : { over } };
}

/** The address an entry of `window` has. */
export const windowHref = (url: string, window: ScreenWindow | undefined) => (window ? withPersonalSettings(url, true) : url);
export const canHoldWindow = (url: string, short: boolean) => !isUnresolvedShare(url, short);
