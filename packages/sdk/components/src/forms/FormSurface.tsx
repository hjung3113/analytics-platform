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

/** The platform's FormSurface host, including the Kernel navigation guard. */
export function KernelFormSurfaceHost({ children }: { children: ReactNode }) {
  const lang = useI18n().lang;
  return <FormSurfaceHost lang={lang} Guard={KernelGuard}>{children}</FormSurfaceHost>;
}

/** Keep opt-in draft state under the Kernel's session, menu and record boundary plus the active Scope. */
export function useFormSurfaceDraft<T>(
  draftKey: string,
  defaults: T,
  options?: { ready?: boolean; isEqual?: (value: T, defaults: T) => boolean },
) {
  const { scope } = usePlatform();
  return useSessionDraft(JSON.stringify([scope.scopeId, draftKey]), defaults, options);
}
