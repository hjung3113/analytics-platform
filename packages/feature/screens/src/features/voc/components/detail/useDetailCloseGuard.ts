import { useFormSurface } from '@ap/ui';
import * as React from 'react';

export interface DetailCloseGuardOptions {
  /** Dirty state held by lifted draft text while the detail body is temporarily unmounted for a re-read. */
  liftedDirty?: boolean;
  /** Clears lifted draft text when a route discard confirms while the body is unmounted. */
  onLiftedDiscard?: () => void;
}

/** REV-1 #6: the composer reports its dirty state; closing the panel or leaving the row asks once. */
export function useDetailCloseGuard(
  onClose: () => void,
  recordKey: string,
  options?: DetailCloseGuardOptions,
) {
  const [composerDirty, setComposerDirty] = React.useState(false);
  const [dirtyConfirmOpen, setDirtyConfirmOpen] = React.useState(false);
  const discardRef = React.useRef<(() => void) | null>(null);
  const setDiscardHandler = React.useCallback((handler: (() => void) | null) => {
    discardRef.current = handler;
  }, []);
  const nestedDiscardRef = React.useRef<(() => void) | null>(null);
  const liftedDiscardRef = React.useRef(options?.onLiftedDiscard);
  React.useLayoutEffect(() => {
    liftedDiscardRef.current = options?.onLiftedDiscard;
  });
  // A different record starts clean (the guard outlives the keyed body that reports into it).
  const [guardedKey, setGuardedKey] = React.useState(recordKey);
  if (guardedKey !== recordKey) {
    setGuardedKey(recordKey);
    setComposerDirty(false);
    setDirtyConfirmOpen(false);
  }

  const effectiveDirty = composerDirty || options?.liftedDirty === true;

  const surface = useFormSurface({
    values: { effectiveDirty, recordKey },
    dirty: effectiveDirty,
    active: true,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onRouteDiscard: () => {
      discardRef.current?.();
      liftedDiscardRef.current?.();
      nestedDiscardRef.current?.();
      setComposerDirty(false);
      setDirtyConfirmOpen(false);
    },
  });

  function requestClose() {
    if (effectiveDirty) {
      setDirtyConfirmOpen(true);
    } else {
      onClose();
    }
  }

  function confirmClose() {
    setDirtyConfirmOpen(false);
    surface.markSaved();
    nestedDiscardRef.current?.();
    // The comment stays dirty until the detail is gone: another form in it can still hold this close.
    onClose();
  }

  function cancelClose() {
    setDirtyConfirmOpen(false);
  }

  return {
    setComposerDirty,
    setDiscardHandler,
    dirtyConfirmOpen,
    requestClose,
    confirmClose,
    cancelClose,
    guard: surface.confirmation,
    nestedDiscardRef,
  };
}

export type DetailCloseGuard = ReturnType<typeof useDetailCloseGuard>;
