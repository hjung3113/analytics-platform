import { useMessages, usePlatform } from '@ap/kernel';
import { NOTICE_VOC_MESSAGES } from '../messages';
import { HelpCircle } from 'lucide-react';
import { PlatformPage, useVocCompose } from '@ap/components';
import { Button, EmptyState } from '@ap/ui';

/** FAQ (ADR-0110 decision 2): a short placeholder and the shell's VOC action. */
export default function Faq() {
  const m = useMessages(NOTICE_VOC_MESSAGES);
  const { canOpen } = usePlatform();
  const compose = useVocCompose();
  return <PlatformPage description={false}>
    <EmptyState
      icon={<HelpCircle className="size-6" />}
      title={m('faqComingSoon')}
      action={compose && canOpen('voc') ? <Button type="button" size="sm" variant="secondary"
        aria-controls={compose.panelId} aria-expanded={compose.visible}
        onClick={event => compose.openFrom(event.currentTarget)}>{m('faqOpenVOC')}</Button> : undefined} />
  </PlatformPage>;
}
