import { useEffect, useRef } from 'react';
import { pathFor } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { useHomeHref } from '../frame/HomeLink';
import { useMenuTabsContext } from '../tabs/menuPick';

/**
 * Redirects legacy `/board` and `/board?sheet=<id>` addresses to the named saved layout as a tab (or active/first openable sheet),
 * falling back to the platform home by `replace` when nothing can open or tabs are disabled (#4523).
 */
export function BoardRedirect() {
  const { url, navigate, registry, accessibleSpaces } = useHostPlatformSelector(
    ({ url, navigate, registry, accessibleSpaces }) => ({ url, navigate, registry, accessibleSpaces }),
    'shallow',
  );
  const homeHref = useHomeHref();
  const menuTabs = useMenuTabsContext();
  const handled = useRef<string | null>(null);

  const fallbackHome = homeHref
    ?? (registry.platformHome ? pathFor(registry.platformHome, {}) : null)
    ?? (accessibleSpaces[0] ? pathFor(registry.menuById(accessibleSpaces[0].homeMenuId), {}) : '/');

  useEffect(() => {
    if (handled.current === url) return;
    handled.current = url;
    const goHome = () => { navigate(fallbackHome, { replace: true, focus: 'page' }); };
    if (!menuTabs) {
      goHome();
      return;
    }
    const q = url.indexOf('?');
    const sheetId = q === -1 ? null : new URLSearchParams(url.slice(q + 1)).get('sheet');
    menuTabs.openBoard(sheetId, goHome);
  }, [url, menuTabs, navigate, fallbackHome]);

  return null;
}
