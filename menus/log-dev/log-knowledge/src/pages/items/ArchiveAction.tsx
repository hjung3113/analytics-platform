import { catalogMessages, commonMessages, itemMessages, modelsMessages } from '../../messages';
import { useI18n, useMenuAction, usePlatform } from '@ap/kernel';
import { useHeaderOverflowDialog } from '@ap/components';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button } from '@ap/ui';
import { itemSetArchived, type ItemDetail } from '../../endpoints';
import { itemNoLabel } from './itemModel';

type Item = ItemDetail['item'];

function ArchiveDialog({ item, archive, onClose, onCloseAutoFocus, onChanged }: { item: Item; archive: boolean; onClose: () => void; onCloseAutoFocus: (event: Event) => void; onChanged: () => void }) {
  const { tx } = useI18n();
  const { toast } = usePlatform();
  const setArchived = useMenuAction(itemSetArchived);
  const confirm = () => {
    void setArchived.run({ id: item.id, archived: archive }, { expectedVersion: item.version }).then(res => {
      if (res.outcome === 'ok') toast(archive ? tx(itemMessages.archived) : tx(itemMessages.unarchived));
      else if (res.outcome === 'conflict') { toast(tx(commonMessages.changedFirst), { tone: 'warning', detail: tx(modelsMessages.reloadAndRetry) }); onChanged(); }
      else toast(tx(catalogMessages.couldNotSave), { tone: 'danger', detail: res.outcome === 'unknown' ? tx(itemMessages.saveUnknown) : undefined });
      onClose();
    }).catch(() => onClose());
  };
  return <AlertDialog open onOpenChange={open => { if (!open && !setArchived.pending) onClose(); }}>
    <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
      <AlertDialogHeader>
        <AlertDialogTitle>{tx((archive ? itemMessages.confirmArchive : itemMessages.confirmRestore)(itemNoLabel(item.itemNo)))}</AlertDialogTitle>
        <AlertDialogDescription>
          {archive ? tx(itemMessages.archiveHelp) : tx(itemMessages.restoreHelp)}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={setArchived.pending}>{tx(commonMessages.cancel)}</AlertDialogCancel>
        {/* A plain button, not AlertDialogAction: the dialog stays open until the write answers. */}
        <Button type="button" disabled={setArchived.pending} onClick={confirm}>{setArchived.pending ? tx(commonMessages.saving) : archive ? tx(itemMessages.archive) : tx(itemMessages.restore)}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

/** `보관` / `보관 해제` in the page header's `⋯` menu (ADR-0035); the confirm dialog is handed to the header, which keeps it mounted after the menu closes. */
export function ArchiveAction({ item, onChanged, disabledReason }: { item: Item; onChanged: () => void; disabledReason?: string }) {
  const { tx } = useI18n();
  const show = useHeaderOverflowDialog();
  const archive = item.publicationState !== 'archived';
  return <Button type="button" variant="ghost" size="sm" className="w-full justify-start" disabled={disabledReason !== undefined} title={disabledReason}
    onClick={() => show?.(control => <ArchiveDialog item={item} archive={archive} onClose={control.close} onCloseAutoFocus={control.onCloseAutoFocus} onChanged={onChanged} />)}>
    {archive ? tx(itemMessages.archive) : tx(itemMessages.restore)}
  </Button>;
}
