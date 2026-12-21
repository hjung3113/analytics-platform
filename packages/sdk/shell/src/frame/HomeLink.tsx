import { PlatformLink, useI18n } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { Button } from '@ap/ui';

/** Where home is: the platform home (`registry.platformHome`) when that menu can be opened, else the sidebar space home when that menu can be opened, else null. */
export function useHomeHref(): string | null {
  return useHostPlatformSelector(({ resolveLink, sidebarSpace, registry }) => {
    const platformHome = registry.platformHome;
    const opened = platformHome !== null ? resolveLink(platformHome.id) : null;
    if (opened?.allowed) return opened.href;
    const fallback = sidebarSpace ? resolveLink(sidebarSpace.homeMenuId) : null;
    return fallback?.allowed ? fallback.href : null;
  });
}

/** Home control for kernel and error views: nothing where there is no home to open. */
export function HomeLink({ quiet = false }: { quiet?: boolean } = {}) {
  const { t } = useI18n();
  const href = useHomeHref();
  if (href === null) return null;
  return <Button asChild size="sm" variant={quiet ? 'link' : 'secondary'}><PlatformLink href={href}>{t('home')}</PlatformLink></Button>;
}
