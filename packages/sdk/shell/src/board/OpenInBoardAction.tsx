import { useI18n } from '@ap/kernel';
import { createScreenModule } from '@ap/kernel/host';
import { useHeaderOverflowDialog } from '@ap/components';
import { Button } from '@ap/ui';
import { ScreenPartBody } from '../frame/screenPart';
import { ShellBoundary } from '../frame/ShellBoundary';
import { boardText } from './text';

const dialogModule = createScreenModule(() => import('./OpenInBoardDialog'));

/**
 * `분석 보드에 열기…` (docs/16 §6): the item the app puts in a board menu's `⋯` page menu (`PlatformSlots.boardEntry`). It only hands
 * its dialog to the header, which keeps it mounted after the menu closes. Nothing is stored until the user confirms.
 */
export function OpenInBoardAction() {
  const { lang, t } = useI18n();
  const show = useHeaderOverflowDialog();
  const open = () => show?.(control => <ShellBoundary>
    <ScreenPartBody module={dialogModule} pending={<span role="status" className="sr-only">{t('loading')}</span>}>
      {({ default: Dialog }) => <Dialog control={control} />}
    </ScreenPartBody>
  </ShellBoundary>);
  return <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={open}>
    {boardText(lang).openInBoard}
  </Button>;
}
