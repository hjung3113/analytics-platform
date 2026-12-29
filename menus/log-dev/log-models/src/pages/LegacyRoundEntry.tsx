import { useEffect } from 'react';
import { PlatformPage } from '@ap/components';
import { useI18n, usePlatform } from '@ap/kernel';
import { lifecycleMessages } from '../messages';
import { mapLegacyRoundAddress } from '../round-address';

export default function LegacyRoundEntry() {
  const { registry, url, navigate, canOpen, returnOrigin } = usePlatform();
  const { tx } = useI18n();
  const href = mapLegacyRoundAddress(registry, url, returnOrigin());
  const allowed = canOpen('log-model-project');

  useEffect(() => {
    if (!href || !allowed) return;
    navigate(href, { replace: true, keepFragment: true, focus: 'page' });
  }, [allowed, href, navigate]);

  if (href && allowed) return null;
  return <PlatformPage title={tx(lifecycleMessages.pageFallback)}>
    <p role="alert" className="text-sm">{tx(lifecycleMessages.invalidId)}</p>
  </PlatformPage>;
}
