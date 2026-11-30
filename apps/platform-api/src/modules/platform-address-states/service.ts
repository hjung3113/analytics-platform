import {
  addressStateId, ADDRESS_STATE_ID_PATTERN, ADDRESS_STATE_TTL_MS, isAddressStateHref, menuSlug, isWellFormedText,
  type AddressStateOpenResult, type AddressStateStore,
} from '@ap/contract-schemas/address-state-policy';

import type { Db } from '../../db/client.js';
import * as repository from './repository.js';

type Put = { menuId: string; href: string; id?: string | undefined };
type PutReply = ReturnType<AddressStateStore['put']>;
export const unavailable = { ok: false, reason: 'unavailable' } as const;
const invalid = { ok: false, reason: 'invalid' } as const;
const cutoffAt = (at: number) => new Date(at - ADDRESS_STATE_TTL_MS);

interface AddressStateServiceDeps {
  db: Db;
  menuSpaces?: ReadonlyMap<string, string> | undefined;
  now?: (() => number) | undefined;
}

export function createAddressStateService({ db, menuSpaces, now = Date.now }: AddressStateServiceDeps) {
  // The server's declaration snapshot carries the space and ID of scoped menus. Their canonical prefixes
  // follow ADR-0093. The app Registry resolves full paths, aliases and space-less menus.
  const menuPaths = new Map([...(menuSpaces ?? [])].map(([id, space]) => [id, `/${space}/${menuSlug(id)}`]));
  const menusByPath = new Map([...menuPaths].map(([id, path]) => [path, id]));

  function matchesMenu(href: string, menuId: string) {
    const pathname = href.slice(0, href.indexOf('?'));
    const [, space, slug] = pathname.split('/');
    const prefix = `/${space}/${slug}`;
    const expectedPath = menuPaths.get(menuId);
    const registeredMenu = menusByPath.get(prefix);
    return (expectedPath === undefined || expectedPath === prefix)
      && (registeredMenu === undefined || registeredMenu === menuId);
  }

  // Puts and opens track ordinary navigation. Neither operation creates audit events.
  async function put(workspaceId: string, input: Put): PutReply {
    const { href, menuId } = input;
    if (!isAddressStateHref(href) || !menuId.trim() || !isWellFormedText(menuId) || !matchesMenu(href, menuId)) return invalid;
    const id = addressStateId(href);
    if (input.id !== undefined && input.id !== id) return invalid;

    const timestamp = now();
    const at = new Date(timestamp);
    return db.transaction(async tx => {
      await repository.deleteExpired(tx, workspaceId, cutoffAt(timestamp));
      const row = await repository.upsert(tx, { workspaceId, id, menuId, href, createdAt: at, lastUsedAt: at });
      return row ? { ok: true, value: row } : { ok: false, reason: 'conflict' };
    });
  }

  async function open(workspaceId: string, id: unknown): Promise<AddressStateOpenResult> {
    if (typeof id !== 'string' || !ADDRESS_STATE_ID_PATTERN.test(id)) return unavailable;
    const timestamp = now();
    const cutoff = cutoffAt(timestamp);
    const at = new Date(timestamp);
    return db.transaction(async tx => {
      await repository.deleteExpired(tx, workspaceId, cutoff, id);
      const row = await repository.touchLive(tx, workspaceId, id, cutoff, at);
      return row ? { ok: true, value: row } : unavailable;
    });
  }

  return { put, open, purgeExpired: (workspaceId: string) => repository.deleteExpired(db, workspaceId, cutoffAt(now())) };
}
