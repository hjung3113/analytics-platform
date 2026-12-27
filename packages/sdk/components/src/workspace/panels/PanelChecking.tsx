import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../../messages';
import { LoadingSkeletonLines } from '../../state/LoadingSkeletonLines';
import { ELAPSED_SECONDS, usePanelSeconds } from '../../state/usePanelSeconds';

/** A panel waiting for its held equipment to be confirmed. It looks as a panel that loads, so a quick answer goes on into the body's own loading. */
export function PanelChecking() {
  const m = useMessages(COMPONENTS_MESSAGES);
  const seconds = usePanelSeconds(true);
  return <div role="status" aria-busy className="min-w-0 space-y-2 p-3">
    <LoadingSkeletonLines rows={3} />
    <p className={seconds >= ELAPSED_SECONDS ? 'text-xs break-keep text-text-secondary' : 'sr-only'}>{m('workspacePanelHeldChecking')}</p>
  </div>;
}
