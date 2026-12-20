import { useState } from 'react';
import { shallowEqual } from '../stable';
import type { Registry } from '../registry/registry';
import { originAddress, type OriginAddress } from './return-origin';

/** One arrival at one screen. Compare with ===; never rebuild one from fields. */
export type ScreenVisit = { readonly isCurrent: () => boolean };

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

/** Controlled screens (pane, preview): a key that changes when the rendered address stops continuing the previous one. */
export function useControlledVisitKey(registry: Registry, paneId: string | null, url: string): symbol {
  const [state, setState] = useState<{ registry: Registry; paneId: string | null; url: string; key: symbol }>(() => ({
    registry, paneId, url, key: Symbol('visit'),
  }));
  if (state.registry !== registry || state.paneId !== paneId || state.url !== url) {
    const continues = state.registry === registry && state.paneId === paneId
      && continuesVisit(originAddress(registry, state.url), originAddress(registry, url), state.url, url);
    const key = continues ? state.key : Symbol('visit');
    setState({ registry, paneId, url, key });
    return key;
  }
  return state.key;
}
