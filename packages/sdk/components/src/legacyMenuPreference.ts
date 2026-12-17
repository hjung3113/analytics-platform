import type { Registry } from '@ap/kernel';

/** The old user/menu boundary can move to any other colon followed by a known menu ID. */
export function legacyMenuPreferenceOwner(
  userId: string, menuId: string, registry?: Pick<Registry, 'has' | 'successorOf'>,
): string | null {
  const owner = `${userId}:${menuId}`;
  for (let i = owner.indexOf(':', 1); i >= 0 && i < owner.length - 1; i = owner.indexOf(':', i + 1)) {
    if (i === userId.length) continue;
    const candidate = owner.slice(i + 1);
    if (!registry || registry.has(candidate) || registry.successorOf(candidate)) return null;
  }
  return owner;
}
