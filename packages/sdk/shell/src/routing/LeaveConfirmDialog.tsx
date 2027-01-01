import { useRef } from 'react';
import { useI18n } from '@ap/kernel';
import { useHostPlatformSelector, useLeaveRequest, useOverlayState, type LeaveRequest } from '@ap/kernel/host';
import { OPEN_WINDOW } from '../frame/settled';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, FORM_SURFACE_MESSAGES, isFocusUnclaimed } from '@ap/ui';

// Shell-owned copy, localized through the same tx port as Registry/menu text.
const copy = {
  title: { ko: '저장하지 않은 변경이 있습니다', en: 'You have unsaved changes' },
  consequence: { ko: '이동하면 변경이 사라집니다.', en: 'Leaving will discard them.' },
  destination: { ko: '{name}{particle} 이동', en: 'Go to {name}' },
  stay: { ko: '머무르기', en: 'Stay' },
  leave: { ko: '변경 버리고 이동', en: 'Discard changes and leave' },
};

/** A menu item disappears when its menu closes; follow Radix's `aria-labelledby` chain out to the control that opened it. */
function starterOf(active: Element | null): HTMLElement | null {
  if (!(active instanceof HTMLElement) || isFocusUnclaimed()) return null;
  let control: HTMLElement = active;
  const seen = new Set<HTMLElement>();
  for (;;) {
    const menu: HTMLElement | null = control.closest<HTMLElement>('[role="menu"]');
    if (!menu) return control;
    const labelId: string | null = menu.getAttribute('aria-labelledby');
    const trigger: HTMLElement | null = labelId ? menu.ownerDocument.getElementById(labelId) : null;
    if (!trigger || seen.has(trigger)) return control;
    seen.add(trigger);
    control = trigger;
  }
}

/** One host for every Kernel-held navigation; the Kernel alone owns the pending request. */
export function LeaveConfirmDialog() {
  const request = useLeaveRequest();
  return request ? <PendingLeave request={request} /> : null;
}

function PendingLeave({ request }: { request: LeaveRequest }) {
  const { tx } = useI18n();
  const { setPaletteOpen, route } = useHostPlatformSelector(({ setPaletteOpen, route }) => ({ setPaletteOpen, route }), 'shallow');
  const { paletteSession, paletteOpen } = useOverlayState();
  const safe = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const confirmed = useRef(false);
  // A move inside the current menu (a page key the menu guards) has nowhere else to name: the line would read as leaving.
  const destination = request.destination !== null && request.destination !== route?.menu.label ? request.destination : null;
  const name = destination ? tx(destination) : '';
  const last = name.charCodeAt(name.length - 1);
  const jong = last >= 0xac00 && last <= 0xd7a3 ? (last - 0xac00) % 28 : 0;
  const particle = jong !== 0 && jong !== 8 ? '으로' : '로';
  const detail = typeof request.message === 'string' ? request.message : request.message ? tx(request.message) : null;
  const question = request.kind === 'form'
    ? { ...FORM_SURFACE_MESSAGES, stay: FORM_SURFACE_MESSAGES.keep, leave: FORM_SURFACE_MESSAGES.discard }
    : copy;
  const confirm = () => {
    confirmed.current = true;
    // Release the palette's arrival-focus gate only after the person decides to leave.
    if (paletteOpen) {
      paletteSession?.select();
      setPaletteOpen(false);
    }
    request.confirm();
  };
  return <AlertDialog open onOpenChange={open => { if (!open) request.cancel(); }}>
    <AlertDialogContent role="alertdialog" above
      onOpenAutoFocus={event => {
        event.preventDefault();
        // §26: the control that started the move, whatever usage `via` it carries (a link, a button, a drawer control). A
        // history move and a move nothing focused started have none, but a window that stays open below the question keeps the focus it had.
        const active = document.activeElement;
        opener.current = request.via !== 'history' || active?.closest(OPEN_WINDOW) ? starterOf(active) : null;
        safe.current?.focus();
      }}
      onCloseAutoFocus={event => {
        event.preventDefault();
        // A confirmed move lands where it arrives, however late its page loads. One that only changed the shown conditions arrives nowhere.
        if (confirmed.current && (!request.amends || !isFocusUnclaimed())) return;
        // A starter that is gone, hidden or disabled cannot take focus back; the shell gives it to a screen then (`usePanes`).
        opener.current?.focus({ preventScroll: true });
      }}>
      <AlertDialogHeader>
        <AlertDialogTitle>{tx(question.title)}</AlertDialogTitle>
        <AlertDialogDescription asChild>
          <div>{detail && <p>{detail}</p>}<p>{tx(question.consequence)}</p></div>
        </AlertDialogDescription>
      </AlertDialogHeader>
      {destination && <p className="text-sm">{tx(copy.destination).replace(/\{(name|particle)\}/g, (_token, key: string) => key === 'name' ? name : particle)}</p>}
      <AlertDialogFooter>
        <Button ref={safe} size="sm" onClick={() => request.cancel()}>{tx(question.stay)}</Button>
        <Button size="sm" variant="destructive" onClick={confirm}>{tx(question.leave)}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
