import { isRecord } from '@ap/contracts';
import { addressPath, addressStateReference } from '../context/address-state-location';
import { hasPersonalSettings, withPersonalSettings } from '../links/detail-expansion';
import { isSharePath } from '../registry/registry';

/** The history-state field of an entry that shows the screen of an earlier one: the settings window opened over it (ADR-0191). Other fields stay untouched. */
export const OVER_STATE_KEY = 'apOver';
const OVER_STATE_VERSION = 1;

/**
 * `step` names the screen's step the entry shows. `back`: the entry behind is that screen, so closing the window is Back. Only the entry
 * that opening pushed has it, and it loses it once it is reached another way than straight from there; the step outlives the window.
 */
export type ScreenOver = { step: string; back?: true };

export function readOver(state: unknown): ScreenOver | undefined {
  const field = isRecord(state) ? state[OVER_STATE_KEY] : undefined;
  if (!isRecord(field) || field.v !== OVER_STATE_VERSION || typeof field.step !== 'string' || field.step === '') return;
  return { step: field.step, ...(field.back === true && { back: true }) };
}

/** `state` with just this `over`: one that an earlier window left is dropped. */
export function withOver(state: unknown, over: ScreenOver | undefined): unknown {
  if (over) return { ...(isRecord(state) ? state : {}), [OVER_STATE_KEY]: { v: OVER_STATE_VERSION, ...over } };
  if (!isRecord(state) || !(OVER_STATE_KEY in state)) return state;
  const { [OVER_STATE_KEY]: _over, ...rest } = state;
  return rest;
}

/** `over` of an entry whose window no longer closes by Back. */
export const withoutBack = (over: ScreenOver | undefined): ScreenOver | undefined => (over?.back ? { step: over.step } : over);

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
