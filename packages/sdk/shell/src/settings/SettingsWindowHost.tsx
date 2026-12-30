import { createContext, useContext, useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, ServerCrash } from 'lucide-react';
import { StateMessage } from '@ap/components';
import { useI18n } from '@ap/kernel';
import { createScreenModule, useHostPlatformSelector, useOverlayState } from '@ap/kernel/host';
import { Button, Dialog, DialogContentBare, DialogTitle, TransientOverlayScope, isFocusUnclaimed } from '@ap/ui';
import { ScreenLoading } from '../frame/ScreenLoading';
import { ScreenPartBody } from '../frame/screenPart';
import { useSessionKey } from '../frame/sessionKey';
import { RegionRetry, ShellBoundary } from '../frame/ShellBoundary';
import { WINDOW_BACK, WINDOW_FAILED, WINDOW_FAILED_BODY, WINDOW_RELOAD, WINDOW_TITLE } from './windowText';

/** What Escape does before it closes the window; returns whether it did something. The import preview sets it while it is open. */
export type EscapeFirst = RefObject<(() => boolean) | null>;

const settingsWindow = createScreenModule(() => import('./SettingsWindow'));

/** A failed download can only be tried again by a reload, which also ends what is unsaved on the covered screen, so it says so (`screenPart` just says «retry»). */
function SettingsWindow({ escapeFirst }: { escapeFirst: EscapeFirst }) {
  const { tx } = useI18n();
  return <ShellBoundary fallback={({ retry, reloadRequired }) => reloadRequired
    ? <div data-shell-boundary className="p-6"><StateMessage compact tone="danger" icon={<ServerCrash className="size-4" aria-hidden />} title={tx(WINDOW_FAILED)} body={tx(WINDOW_FAILED_BODY)}
      action={<Button type="button" variant="secondary" size="sm" onClick={retry}>{tx(WINDOW_RELOAD)}</Button>} /></div>
    : <RegionRetry onRetry={retry} />}>
    <ScreenPartBody module={settingsWindow} pending={<ScreenLoading />}>{({ default: Body }) => <Body escapeFirst={escapeFirst} />}</ScreenPartBody>
  </ShellBoundary>;
}

const HostAbove = createContext(false);

/** The window for a part that can also be drawn without `AppShell`: a host around it already holds the window, and without one this brings its own. */
export function SettingsWindowFallback({ children }: { children: ReactNode }) {
  return useContext(HostAbove) ? children : <SettingsWindowHost>{children}</SettingsWindowHost>;
}

/**
 * The personal settings window over the whole shell (#4648, ADR-0191). The shell passes what the window covers: it stays mounted at its size, and
 * its open menus and popovers close. A dialog that is open there keeps its input and waits below the window, but the command palette closes.
 * `isolate` keeps the layers of the covered screen together: its toasts (z-100) lie below the window (z-50), and the wrapper still has no box.
 */
export function SettingsWindowHost({ children }: { children: ReactNode }) {
  const { settingsOpen, setSettingsOpen } = useHostPlatformSelector(({ settingsOpen, setSettingsOpen }) => ({ settingsOpen, setSettingsOpen }), 'shallow');
  const covered = useRef<HTMLDivElement>(null);
  const open = useRef(settingsOpen);
  useLayoutEffect(() => { open.current = settingsOpen; }, [settingsOpen]);
  useEffect(() => {
    // An Escape pressed in the window does one thing, however long it is held, also when that thing closed the window. This listener stays for as long
    // as the host, so it is ahead of every layer on `document` and of a drag that starts later on `window`, and ends the repeats for all of them.
    let pressedHere = false;
    const stopHeld = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (!event.repeat) pressedHere = open.current;
      else if (pressedHere || open.current) event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', stopHeld, true);
    return () => window.removeEventListener('keydown', stopHeld, true);
  }, []);
  return <HostAbove value>
    <div ref={covered} className={settingsOpen ? 'contents *:isolate' : 'contents'}><TransientOverlayScope active={!settingsOpen} keepModals>{children}</TransientOverlayScope></div>
    {settingsOpen && <WindowFrame covered={covered} onClose={() => setSettingsOpen(false)} />}
  </HostAbove>;
}

/** Radix learns from a listener on `document` that an arrow key is down, and selects the radio button it moves to only then. */
const movesInRadioGroup = ({ key, target }: ReactKeyboardEvent) => key.startsWith('Arrow') && target instanceof Element && target.closest('[role="radiogroup"]') !== null;

/** The frame is here and not in the lazy part, so the window takes the focus at once and a failed download still has its way back. */
function WindowFrame({ covered, onClose }: { covered: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const { tx } = useI18n();
  const sessionKey = useSessionKey();
  const { paletteOpen } = useOverlayState();
  const setPaletteOpen = useHostPlatformSelector(platform => platform.setPaletteOpen);
  // The palette lies above every dialog, and going forward in the history can open this window under it.
  useLayoutEffect(() => { if (paletteOpen) setPaletteOpen(false); }, [paletteOpen, setPaletteOpen]);
  const title = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const escapeFirst = useRef<(() => boolean) | null>(null);
  useEffect(() => {
    let last: HTMLElement | null = null;
    // The dialog's focus trap rests while a question is open above it. Focus that question gives back to the covered screen returns here.
    const onFocusIn = ({ target }: FocusEvent) => {
      if (!(target instanceof HTMLElement)) return;
      if (content.current?.contains(target)) last = target;
      else if (covered.current?.contains(target)) (last?.isConnected ? last : title.current)?.focus();
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [covered]);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContentBare ref={content} aria-describedby={undefined} className="fixed inset-0 z-50"
      onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus(); }}
      onCloseAutoFocus={event => {
        const opener = document.querySelector<HTMLElement>('[data-settings-opener]');
        if (!opener) return;
        event.preventDefault();
        // A screen that opened instead may have taken the focus already.
        if (isFocusUnclaimed()) opener.focus();
      }}
      onEscapeKeyDown={event => {
        // This key is used up here: the covered screen closes its own drawer on Escape. `onKeyDown` below is too late when the window is gone by then.
        event.stopPropagation();
        if (escapeFirst.current?.()) event.preventDefault();
      }}
      onInteractOutside={event => event.preventDefault()}
      // The covered screen listens for its keys on `document` and `window`. A key pressed in this window is not meant for it.
      onKeyDown={event => { if (!movesInRadioGroup(event)) event.stopPropagation(); }}>
      <div className="flex h-full flex-col bg-surface-canvas text-text-primary">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border-chrome bg-surface-card px-4">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}><ArrowLeft className="size-4" aria-hidden />{tx(WINDOW_BACK)}</Button>
          <DialogTitle asChild><h1 ref={title} tabIndex={-1} className="t-section-title focus:outline-hidden">{tx(WINDOW_TITLE)}</h1></DialogTitle>
        </header>
        {/* What a person chose or read from a file is this session's alone. */}
        <SettingsWindow key={sessionKey} escapeFirst={escapeFirst} />
      </div>
    </DialogContentBare>
  </Dialog>;
}
