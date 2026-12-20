import { menuPermissions, type Permission, type SpaceDef } from '@ap/contracts';
import type { MenuEntry } from './registry';

/** Permission wall for a registered menu. Space entry comes before any menu requirements. */
export function menuAccess(space: SpaceDef | null, menu: MenuEntry, can: (permission: Permission) => boolean) {
  if (space?.permission !== undefined && !can(space.permission)) return { deniedSpace: space } as const;
  return { missing: menuPermissions(menu).filter(permission => !can(permission)) } as const;
}
