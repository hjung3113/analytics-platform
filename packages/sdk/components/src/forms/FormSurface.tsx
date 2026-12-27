import { useLayoutEffect, type ReactNode } from 'react';
import { useI18n, useUnsavedGuard } from '@ap/kernel';
import { FormSurfaceHost, type FormSurfaceGuardProps } from '@ap/ui';

function KernelGuard({ dirty, leaves = 'address', onRequest, onDiscard, attachRelease }: FormSurfaceGuardProps) {
  const release = useUnsavedGuard(dirty, { leaves, kind: 'form', onRequest, onDiscard });
  useLayoutEffect(() => {
    attachRelease(release);
    return () => attachRelease(null);
  }, [attachRelease, release]);
  return null;
}

/** Opt in to Kernel navigation guarding where the host renders a leave-request presenter. */
export function KernelFormSurfaceHost({ children }: { children: ReactNode }) {
  const lang = useI18n().lang;
  return <FormSurfaceHost lang={lang} Guard={KernelGuard}>{children}</FormSurfaceHost>;
}
