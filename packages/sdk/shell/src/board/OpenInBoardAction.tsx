import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '@ap/kernel';
import { createScreenModule, useHostPlatform, useLeaveRequest, type HostPlatform } from '@ap/kernel/host';
import { useHeaderOverflowDialog, type HeaderOverflowDialogControl } from '@ap/components';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ap/ui';
import { ScreenPartBody } from '../frame/screenPart';
import { ShellBoundary } from '../frame/ShellBoundary';
import { boardText } from './text';

const dialogModule = createScreenModule(() => import('./OpenInBoardDialog'));

/**
 * `분석 보드에 열기…` (docs/16 §6): the item the app puts in a board menu's `⋯` page menu (`PlatformSlots.boardEntry`). It only hands
 * its dialog to the header, which keeps it mounted after the menu closes. Nothing is stored until the user confirms.
 */
export function OpenInBoardAction() {
  const { lang } = useI18n();
  const show = useHeaderOverflowDialog();
  // The action only mounts in the open overflow, giving the import a head start.
  useEffect(() => { if (show) void dialogModule.load(); }, [show]);
  const open = () => show?.(control => <BoardDestinationDialog control={control} />);
  return <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={open}>
    {boardText(lang).openInBoard}
  </Button>;
}

function BoardDestinationDialog({ control }: { control: HeaderOverflowDialogControl }) {
  const { lang, t } = useI18n();
  const text = boardText(lang);
  const platform = useHostPlatform();
  // The guarded write still needs the live source after the leave prompt takes over the dialog.
  const latest = useRef<HostPlatform | null>(null);
  useLayoutEffect(() => {
    latest.current = platform;
    return () => { latest.current = null; };
  }, [platform]);
  const leave = useLeaveRequest();
  const [leaving, setLeaving] = useState(false);
  useLayoutEffect(() => {
    if (leaving && leave === null) control.close();
  }, [control, leaving, leave]);
  const notice = (message: string, action?: ReactNode) => <>
    {/* Reserve the height of the three initial destination rows and their gaps. */}
    <p role="status" className="min-h-16 text-sm text-text-muted">{message}</p>
    <DialogFooter>
      <Button type="button" variant="secondary" onClick={control.close}>{text.cancel}</Button>
      {action}
    </DialogFooter>
  </>;
  return <Dialog open={!leaving} onOpenChange={open => { if (!open) control.close(); }}>
    <DialogContent closeLabel={text.close} onCloseAutoFocus={control.onCloseAutoFocus} className="max-h-[80vh] overflow-y-auto"
      onOpenAutoFocus={event => {
        if (dialogModule.status().status === 'ready') return;
        event.preventDefault();
        if (event.target instanceof HTMLElement) event.target.focus();
      }}>
      <DialogHeader>
        <DialogTitle>{text.openInBoardTitle}</DialogTitle>
        <DialogDescription>{text.openInBoardBody}</DialogDescription>
      </DialogHeader>
      <ShellBoundary fallback={({ retry, reloadRequired }) => notice(t('hierarchyError'),
        <Button type="button" onClick={retry}>{reloadRequired ? text.reload : t('retry')}</Button>)}>
        <ScreenPartBody module={dialogModule} pending={notice(t('loading'))}>
          {({ default: Body }) => <Body key={platform.user.id} platform={platform} getCurrentPlatform={() => latest.current}
            onClose={control.close} onLeavePending={() => setLeaving(true)} />}
        </ScreenPartBody>
      </ShellBoundary>
    </DialogContent>
  </Dialog>;
}
