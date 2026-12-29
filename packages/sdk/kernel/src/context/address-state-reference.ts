// Apart from the location: the stamps of an entry read these, and the location reads the stamps when it judges a write.
import { ADDRESS_STATE_KEY } from '@ap/contracts';
import { isBoardPath, isSharePath } from '../registry/registry';

export const addressPath = (href: string) => href.split('?')[0] ?? '';

export function addressStateReference(href: string): { path: string; id: string } | null {
  const q = href.indexOf('?');
  if (q < 0) return null;
  const path = href.slice(0, q);
  if (isBoardPath(path) || isSharePath(path)) return null;
  const params = new URLSearchParams(href.slice(q + 1));
  if (!params.has(ADDRESS_STATE_KEY)) return null;
  const ids = params.getAll(ADDRESS_STATE_KEY);
  return { path, id: ids.length === 1 && params.size === 1 ? ids[0] ?? '' : '' };
}
