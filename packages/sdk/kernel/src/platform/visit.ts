import { useState } from 'react';
import { shallowEqual } from '../stable';
import type { Registry } from '../registry/registry';
import { originAddress, type OriginAddress } from './return-origin';

/** One arrival at one screen. Compare with ===; never rebuild one from fields. */
export type ScreenVisit = {
  readonly isCurrent: () => boolean;
  /** Event time: this visit is current and its address owner's accepted applied address equals `appliedUrl`. Never a proposal. */
  readonly isCurrentAt: (appliedUrl: string) => boolean;
};

/** One accepted address of one controlled screen in one session generation. */
export type AddressEntry = {
  readonly instance: symbol;
  readonly visitKey: symbol;
  readonly accepted: string;
  /** Write base: `accepted` plus proposals the parent has not answered yet. */
  url: string;
};

function pathnameOf(url: string): string {
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

/** Arrival boundary: does the address `to` continue the visit that showed `from`? */
export function continuesVisit(from: OriginAddress | null, to: OriginAddress | null, fromUrl: string, toUrl: string): boolean {
  if (from && to) {
    return from.route.menu.id === to.route.menu.id
      && shallowEqual(from.route.params, to.route.params)
      && from.scopeId === to.scopeId;
  }
  if (!from && !to) return pathnameOf(fromUrl) === pathnameOf(toUrl);
  return false;
}

/** Controlled screens (pane, preview): one entry per accepted address in one session generation. */
export function useControlledEntry(generation: unknown, registry: Registry, instanceId: string | null, url: string): AddressEntry {
  const [state, setState] = useState<{ generation: unknown; registry: Registry; instanceId: string | null; url: string; entry: AddressEntry }>(() => ({
    generation, registry, instanceId, url,
    entry: { instance: Symbol(instanceId === null ? 'preview' : 'pane'), visitKey: Symbol('visit'), accepted: url, url },
  }));
  if (state.generation !== generation || state.registry !== registry || state.instanceId !== instanceId || state.url !== url) {
    const sameInstance = state.instanceId === instanceId;
    const sameGen = state.generation === generation;
    const sameRegistry = state.registry === registry;
    const continues = sameGen && sameRegistry && sameInstance
      && continuesVisit(originAddress(registry, state.url), originAddress(registry, url), state.url, url);
    const entry: AddressEntry = {
      instance: sameInstance ? state.entry.instance : Symbol(instanceId === null ? 'preview' : 'pane'),
      visitKey: continues ? state.entry.visitKey : Symbol('visit'),
      accepted: url,
      url,
    };
    setState({ generation, registry, instanceId, url, entry });
    return entry;
  }
  return state.entry;
}
