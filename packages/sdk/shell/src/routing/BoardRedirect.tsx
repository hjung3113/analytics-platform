import { Link2Off } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { StateMessage } from '@ap/components';
import { pathFor, useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { Button } from '@ap/ui';
import { useHomeHref } from '../frame/HomeLink';
import { SHELL_MESSAGES } from '../messages';
import { useMenuTabsContext, type BoardRedirectRequest } from '../tabs/menuPick';

/**
 * Redirects legacy `/board` and `/board?sheet=<id>` addresses to the requested or active saved layout as a tab,
 * falling back to the platform home by guarded `replace` when neither can open or tabs are disabled (#4523).
 * One mounted arrival has one owner and ends in: an opened saved-layout tab, home, or a stayed page with a button to go home.
 */
export function BoardRedirect() {
  const { url, navigate, registry, accessibleSpaces } = useHostPlatformSelector(
    ({ url, navigate, registry, accessibleSpaces }) => ({ url, navigate, registry, accessibleSpaces }),
    'shallow',
  );
  const homeHref = useHomeHref();
  const menuTabs = useMenuTabsContext();
  const { t } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const [stayedUrl, setStayedUrl] = useState<string | null>(null);
  const mounted = useRef(false);
  const activeUrl = useRef(url);
  const dispatched = useRef<string | null>(null);

  useLayoutEffect(() => { activeUrl.current = url; }, [url]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const fallbackHome = homeHref
    ?? (registry.platformHome ? pathFor(registry.platformHome, {}) : null)
    ?? (accessibleSpaces[0] ? pathFor(registry.menuById(accessibleSpaces[0].homeMenuId), {}) : '/');

  useEffect(() => {
    if (dispatched.current === url) return;
    let cancelled = false;
    let started = false;
    const isAlive = () => mounted.current && !cancelled && activeUrl.current === url;
    const markStarted = () => { started = true; dispatched.current = url; };
    const onStayed = () => { if (isAlive()) setStayedUrl(url); };
    const goHome = () => {
      if (!isAlive()) return;
      markStarted();
      navigate(fallbackHome, { replace: true, guard: true, focus: 'page', onRefused: onStayed, onCancelled: onStayed });
    };
    if (!menuTabs) {
      goHome();
      return () => { if (!started) cancelled = true; };
    }
    const q = url.indexOf('?');
    const sheetId = q === -1 ? null : new URLSearchParams(url.slice(q + 1)).get('sheet');
    const request: BoardRedirectRequest = {
      sheetId,
      isAlive,
      goHome,
      onStayed: () => { markStarted(); onStayed(); },
    };
    if (menuTabs.openBoard(request) === 'started') markStarted();
    return () => { if (!started) cancelled = true; };
  }, [url, menuTabs, navigate, fallbackHome]);

  if (stayedUrl !== url) return null;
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
          navigate(fallbackHome, { replace: true, guard: true, focus: 'page' });
        }}>{t('goToHome')}</Button>}
      />
    </div>
  </div>;
}
