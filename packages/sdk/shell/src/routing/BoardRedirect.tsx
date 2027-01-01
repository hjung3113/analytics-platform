import { Link2Off } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { StateMessage } from '@ap/components';
import { pathFor, useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector, useMainArrival } from '@ap/kernel/host';
import { Button } from '@ap/ui';
import { useHomeHref } from '../frame/HomeLink';
import { SHELL_MESSAGES } from '../messages';
import { useMenuTabsContext } from '../tabs/menuPick';

/**
 * Redirects legacy `/board` and `/board?sheet=<id>` addresses to the requested or active saved layout as a tab,
 * falling back to the platform home by guarded `replace` when neither can open or tabs are disabled (#4523).
 * Acts only while the Kernel still holds this arrival as the accepted entry.
 */
export function BoardRedirect() {
  const { url, navigate, registry, accessibleSpaces } = useHostPlatformSelector(
    ({ url, navigate, registry, accessibleSpaces }) => ({ url, navigate, registry, accessibleSpaces }),
    'shallow',
  );
  const isCurrent = useMainArrival();
  const homeHref = useHomeHref();
  const menuTabs = useMenuTabsContext();
  const { t } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const [stayed, setStayed] = useState<(() => boolean) | null>(null);
  const acted = useRef<(() => boolean) | null>(null);

  const fallbackHome = homeHref
    ?? (registry.platformHome ? pathFor(registry.platformHome, {}) : null)
    ?? (accessibleSpaces[0] ? pathFor(registry.menuById(accessibleSpaces[0].homeMenuId), {}) : '/');

  useEffect(() => {
    if (!isCurrent || acted.current === isCurrent || !isCurrent()) return;
    acted.current = isCurrent;
    const onStayed = () => { if (isCurrent()) setStayed(() => isCurrent); };
    const goHome = () => {
      if (!isCurrent()) return;
      navigate(fallbackHome, { replace: true, guard: true, focus: 'page', run: isCurrent, onRefused: onStayed, onCancelled: onStayed });
    };
    if (!menuTabs) {
      goHome();
      return;
    }
    const q = url.indexOf('?');
    const sheetId = q === -1 ? null : new URLSearchParams(url.slice(q + 1)).get('sheet');
    menuTabs.openBoard({ sheetId, isCurrent, goHome, onStayed });
  }, [isCurrent, url, menuTabs, navigate, fallbackHome]);

  if (!isCurrent || stayed !== isCurrent) return null;
  return <div data-platform-page className="flex min-h-full flex-col">
    <header data-canvas-band className="flex h-[50px] shrink-0 items-center border-b border-border-chrome bg-surface-band px-4">
      <h1 tabIndex={0} className="min-w-0 truncate t-section-title text-text-primary">{m('boardRedirectStayedTitle')}</h1>
    </header>
    <div data-platform-page-content tabIndex={-1} className="p-6">
      <StateMessage
        icon={<Link2Off className="size-4" aria-hidden />}
        title={m('boardRedirectStayedTitle')}
        body={m('boardRedirectStayedBody')}
        action={<Button type="button" size="sm" variant="secondary" onClick={() => {
          if (!isCurrent()) return;
          navigate(fallbackHome, { replace: true, guard: true, focus: 'page', run: isCurrent });
        }}>{t('goToHome')}</Button>}
      />
    </div>
  </div>;
}
