import {
  createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState,
  type ComponentProps, type ComponentType, type FormEvent, type KeyboardEvent, type ReactNode,
} from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '../components/Button';
import { ButtonReason } from '../components/ButtonReason';
import { DirtyConfirmation } from '../feedback/DirtyConfirmation';
import { KeyboardShortcut } from '../components/KeyboardShortcut';
import { useSurfacePaused } from '../SurfacePauseScope';
import { useImeEnterGuard } from './useImeEnterGuard';
import { useValidatedSubmit, type ValidationErrors } from './useValidatedSubmit';
import { FORM_SURFACE_MESSAGES as copy } from './formSurfaceMessages';

/** Host integration for guard registration in the form's own screen or pane context. */
export interface FormSurfaceGuardProps {
  dirty: boolean;
  /** `useFormSurface` `leaves`; omitted = `'address'`. */
  leaves?: 'path' | 'address' | { pageKeys: readonly string[] } | undefined;
  onRequest: () => void;
  onDiscard: () => void;
  attachRelease: (release: (() => void) | null) => void;
}

const SurfaceHost = createContext<{ lang: 'ko' | 'en'; Guard?: ComponentType<FormSurfaceGuardProps> | undefined } | null>(null);

export function FormSurfaceHost({
  lang, Guard, children,
}: { lang: 'ko' | 'en'; Guard?: ComponentType<FormSurfaceGuardProps>; children: ReactNode }) {
  const parent = useContext(SurfaceHost);
  const guard = Guard ?? parent?.Guard;
  const value = useMemo(() => ({ lang, Guard: guard }), [lang, guard]);
  return <SurfaceHost.Provider value={value}>{children}</SurfaceHost.Provider>;
}

const dirtyStandaloneForms = new Set<symbol>();

function confirmDocumentExit(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = '';
}

function DocumentExitGuard({ dirty, attachRelease }: FormSurfaceGuardProps) {
  useLayoutEffect(() => {
    if (!dirty) return;
    const entry = Symbol();
    if (dirtyStandaloneForms.size === 0) window.addEventListener('beforeunload', confirmDocumentExit);
    dirtyStandaloneForms.add(entry);
    const release = () => {
      if (dirtyStandaloneForms.delete(entry) && dirtyStandaloneForms.size === 0) {
        window.removeEventListener('beforeunload', confirmDocumentExit);
      }
    };
    attachRelease(release);
    return () => {
      release();
      attachRelease(null);
    };
  }, [dirty, attachRelease]);
  return null;
}

type SubmitBlock = string | { describedBy: string };

type DirtySource<T> = { dirty: boolean; defaults?: never } | { defaults: T; dirty?: never };

export type FormSurfaceOptions<T> = DirtySource<T> & {
  values: T;
  /** Clear the previous write outcome before validating an accepted submit attempt. */
  onSubmitAttempt?: () => void;
  validate?: (values: T) => ValidationErrors<T>;
  /** Return the write's promise. Handle write failures beside the input before it settles. */
  onSubmit: (values: T) => void | Promise<void>;
  onClose?: () => void;
  /** Override cleanup before the Kernel replays a confirmed navigation. */
  onRouteDiscard?: () => void;
  /**
   * Which address moves drop the form, so its host asks first. `'address'` (default) asks before every pushed address change;
   * `'path'` suits a form that stays open while its screen changes page keys; `{ pageKeys }` asks when leaving the path or
   * changing any named page key.
   */
  leaves?: 'path' | 'address' | { pageKeys: readonly string[] } | undefined;
  /** Dialog or Sheet owns Escape and mount autofocus. Bind the returned handlers to it. */
  modal?: boolean;
  /** Set false when the owner keeps a closed or inactive form mounted. */
  active?: boolean;
  /** A reason to block writing. Pressing still runs field validation. */
  disabledReason?: SubmitBlock | undefined;
};

const fields = [
  'input:not([type=hidden])', 'select', 'textarea', '[contenteditable=true]',
  '[role=combobox]', '[role=radio]', '[role=checkbox]', '[data-form-field]',
].join(',');
function focusFirstField(form: HTMLFormElement | null): boolean {
  for (const field of form?.querySelectorAll<HTMLElement>(fields) ?? []) {
    if (field.matches(':disabled,[aria-disabled=true]') || field.closest('[hidden],[inert]')) continue;
    field.focus({ preventScroll: true });
    if (field.ownerDocument.activeElement === field) return true;
  }
  return false;
}

function sameFields<T>(values: T, defaults: T): boolean {
  if (Object.is(values, defaults)) return true;
  if (!values || !defaults || typeof values !== 'object' || typeof defaults !== 'object') return false;
  const keys = Object.keys(values) as Array<keyof T>;
  return keys.length === Object.keys(defaults).length &&
    keys.every(key => Object.hasOwn(defaults, key) && Object.is(values[key], defaults[key]));
}

/**
 * Where an open form puts its `requestExit`, for an owner whose tab, row or filter change drops the form; null while no form is open.
 * The owner goes through `requestFormExit`. An address change that replaces is not held, so nothing else asks there.
 */
export type FormExitRef = { current: ((proceed: () => void) => void) | null };

/** Asks the open form before its text is lost; proceeds at once when no form is open. */
export function requestFormExit(form: FormExitRef | undefined, proceed: () => void): void {
  if (form?.current) form.current(proceed);
  else proceed();
}

/** Shared write behavior. The surface owner retains its layout and data mutation. */
export function useFormSurface<T>({
  values, defaults, dirty: declaredDirty, validate, onSubmitAttempt, onSubmit, onClose, onRouteDiscard = onClose, modal = false,
  active = true, disabledReason, leaves,
}: FormSurfaceOptions<T>) {
  const host = useContext(SurfaceHost);
  const lang = host?.lang ?? 'ko';
  const Guard = host?.Guard ?? DocumentExitGuard;
  const paused = useSurfacePaused();
  const enabled = active && !paused;
  const dirty = active && (declaredDirty ?? !sameFields(values, defaults));
  const [exit, setExit] = useState<(() => void) | null>(null);
  if (exit && (!enabled || !dirty)) setExit(null);
  const [confirmedExits, setConfirmedExits] = useState(0);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const ime = useImeEnterGuard();

  const releaseNavigationGuard = useRef<(() => void) | null>(null);
  const attachRelease = useCallback((release: (() => void) | null) => {
    releaseNavigationGuard.current = release;
  }, []);

  function markSaved() {
    releaseNavigationGuard.current?.();
  }

  function requestExit(proceed = onClose) {
    if (!enabled || !proceed || exit) return;
    if (dirty) setExit(() => proceed);
    else proceed();
  }

  const attachForm = useCallback((node: HTMLFormElement | null) => {
    form.current = node;
    if (enabled && !modal) focusFirstField(node);
  }, [enabled, modal]);

  const { handleSubmit, ...validation } = useValidatedSubmit<T>({
    validate: current => validate?.(current) ?? {},
    onValid: async current => {
      if (disabledReason) return;
      inFlight.current = true;
      setPending(true);
      try {
        await onSubmit(current);
      } finally {
        inFlight.current = false;
        setPending(false);
      }
    },
  });

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    if (event.key === 'Escape' && !modal && onClose) {
      event.preventDefault();
      event.stopPropagation();
      requestExit();
      return;
    }
    ime.onKeyDown(event);
    // A held Enter would send a refused write again as soon as it settles.
    const { target } = event;
    if (event.key === 'Enter' && event.repeat && (target instanceof HTMLInputElement || target instanceof HTMLButtonElement)
      && target.type !== 'button' && target.type !== 'reset') event.preventDefault();
  }

  function onKeyDownCapture(event: KeyboardEvent<HTMLFormElement>) {
    if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const composing = ime.isComposingEnter(event);
    event.preventDefault();
    if (event.repeat || composing) return;
    const formElement = event.currentTarget;
    const submitter = Array.from(formElement.elements).find((element): element is HTMLButtonElement =>
      element instanceof HTMLButtonElement && element.type === 'submit' && !element.matches(':disabled'),
    );
    if (submitter) formElement.requestSubmit(submitter);
  }

  return {
    ...validation,
    dirty,
    pending,
    requestExit,
    markSaved,
    onOpenChange: (open: boolean) => { if (!open) requestExit(); },
    onOpenAutoFocus: (event: Event) => { if (focusFirstField(form.current)) event.preventDefault(); },
    formProps: {
      ref: attachForm,
      noValidate: true,
      onKeyDown,
      onKeyDownCapture,
      onCompositionStart: ime.onCompositionStart,
      onCompositionEnd: ime.onCompositionEnd,
      onSubmit: (event: FormEvent<HTMLFormElement>) => {
        if (event.target !== event.currentTarget || event.defaultPrevented) return;
        event.preventDefault();
        if (!enabled || inFlight.current) return;
        onSubmitAttempt?.();
        handleSubmit(values)(event);
      },
    },
    submitProps: { pending, disabledReason },
    confirmation: (
      <>
        {/* A confirmed exit releases the guard. A form that is still here with text afterwards needs a new one. */}
        <Guard key={confirmedExits} dirty={dirty} leaves={leaves} attachRelease={attachRelease}
          onRequest={() => setExit(null)}
          onDiscard={() => onRouteDiscard?.()}
        />
        <DirtyConfirmation open={enabled && dirty && exit !== null}
          title={copy.title[lang]} message={copy.consequence[lang]}
          confirmLabel={copy.discard[lang]} cancelLabel={copy.keep[lang]}
          onCancel={() => setExit(null)}
          onConfirm={() => {
            setExit(null);
            releaseNavigationGuard.current?.();
            exit?.();
            setConfirmedExits(count => count + 1);
          }}
        />
      </>
    ),
  };
}

type FormSurfaceSubmitProps = Omit<ComponentProps<typeof Button>, 'asChild' | 'disabled' | 'disabledReason' | 'loading' | 'type'> & {
  pending: boolean;
  disabledReason?: SubmitBlock | undefined;
};

/** A submit control that remains focusable and lets the form validate on press. */
export function FormSurfaceSubmit({
  pending, disabledReason, children, 'aria-describedby': describedBy, ...buttonProps
}: FormSurfaceSubmitProps) {
  const reasonId = useId();
  const lang = useContext(SurfaceHost)?.lang ?? 'ko';
  const reason = pending ? copy.saving[lang] : disabledReason;
  const visibleReason = typeof reason === 'string' ? reason : undefined;
  const reasonDescription = typeof reason === 'object' ? reason.describedBy : visibleReason && reasonId;
  const description = [reasonDescription, describedBy].filter(Boolean).join(' ');
  const button = (
    <Button {...buttonProps} type="submit" aria-keyshortcuts="Control+Enter Meta+Enter" aria-busy={pending || undefined}
      aria-disabled={pending || Boolean(disabledReason) || undefined} aria-describedby={description || undefined}
    >
      {children}
      <span aria-hidden className="relative inline-flex items-center justify-center">
        <KeyboardShortcut className={pending ? 'invisible' : ''}>Ctrl/⌘ + Enter</KeyboardShortcut>
        {pending && <Loader2 className="absolute size-4 animate-spin" />}
      </span>
    </Button>
  );
  return (
    <span className="ap-button-with-reason relative inline-flex min-w-0 flex-col items-start gap-1">
      {button}
      <ButtonReason role="status" id={pending ? reasonId : undefined}>
        {pending ? visibleReason : null}
      </ButtonReason>
      {!pending && visibleReason && <ButtonReason id={reasonId}>{visibleReason}</ButtonReason>}
    </span>
  );
}
