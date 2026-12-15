import { useEffect } from 'react';
import { PlatformPage } from '@ap/components';
import { useI18n, usePlatform } from '@ap/kernel';
import { lifecycleMessages } from '../messages';
import { mapLegacyRoundAddress } from '../round-address';

export default function LegacyRoundEntry() {
  const { registry, url, location, navigate, canOpen, returnOrigin } = usePlatform();
  const { tx } = useI18n();
  const href = mapLegacyRoundAddress(registry, url, returnOrigin());
  const allowed = canOpen('log-model-project');

  useEffect(() => {
    if (!href || !allowed) return;
    const fragment = location.readFragment?.();
    if (navigate(href, { replace: true, focus: 'page' }) && fragment && !location.readFragment?.()) {
      // The Kernel writes the app address and history state. Restore the fragment on that same entry.
      const { history, location: { pathname, search } } = window;
      history.replaceState(history.state, '', pathname + search + fragment);
    }
  }, [allowed, href, location, navigate]);

  if (href && allowed) return null;
  return <PlatformPage title={tx(lifecycleMessages.pageFallback)}>
    <p role="alert" className="text-sm">{tx(lifecycleMessages.invalidId)}</p>
  </PlatformPage>;
}
