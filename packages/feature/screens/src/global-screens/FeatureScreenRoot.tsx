import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactElement, type ReactNode, useCallback, useLayoutEffect, useMemo } from 'react';

import { type HostSeam, HostSeamProvider, registerMountedHostNotice } from '../lib/host/host-seam';
import { evictDeniedVocRead } from '../features/voc/hooks/evictDeniedVocRead';

export function FeatureScreenRoot({
  client,
  host,
  registerPageNotice = false,
  children,
}: {
  client: QueryClient;
  host: HostSeam;
  /** Opt in for the page host so auxiliary roots cannot take over late failure notices. */
  registerPageNotice?: boolean;
  children: ReactNode;
}): ReactElement {
  const { notify } = host;
  useLayoutEffect(() => {
    if (registerPageNotice && notify) return registerMountedHostNotice(notify);
  }, [registerPageNotice, notify]);
  const clearDeniedVocRead = useCallback((listKeyHash: string) => evictDeniedVocRead(client, listKeyHash), [client]);
  const hostWithDenial = useMemo(() => ({ ...host, clearDeniedVocRead }), [host, clearDeniedVocRead]);
  return (
    <QueryClientProvider client={client}>
      <HostSeamProvider value={hostWithDenial}>{children}</HostSeamProvider>
    </QueryClientProvider>
  );
}
