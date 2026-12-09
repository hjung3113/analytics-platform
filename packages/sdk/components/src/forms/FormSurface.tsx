import { useLayoutEffect, type ReactNode } from 'react';
import { useI18n, usePlatform, useSessionDraft, useUnsavedGuard } from '@ap/kernel';
import { FormSurfaceHost, type FormSurfaceGuardProps } from '@ap/ui';

function KernelGuard({ dirty, onRequest, onDiscard, attachRelease }: FormSurfaceGuardProps) {
  const release = useUnsavedGuard(dirty, { leaves: 'address', kind: 'form', onRequest, onDiscard });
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

/** Keep opt-in draft state under the Kernel's session, menu and record boundary plus the active Scope. */
export function useFormSurfaceDraft<T>(
  draftKey: string,
  defaults: T,
  options?: Parameters<typeof useSessionDraft<T>>[2],
) {
  const { scope } = usePlatform();
  const scopeReady = scope.status === 'valid' || scope.status === 'none';
  return useSessionDraft(JSON.stringify([scope.scopeId, draftKey]), defaults, {
    ...options,
    ready: scopeReady && (options?.ready ?? true),
  });
}
