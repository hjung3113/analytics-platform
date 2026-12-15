import type { ReactNode } from 'react';
import { formatText, useI18n, useMessages } from '@ap/kernel';
import { PlatformPage } from '@ap/components';
import { MESSAGES, SCREENS, type ScreenId } from '../messages';

/** Placeholder every screen draws until its own issue fills it: what the screen will hold, then any content that already exists. */
export function ScreenSkeleton({ screen, children }: { screen: ScreenId; children?: ReactNode }) {
  const { lang } = useI18n();
  const m = useMessages(MESSAGES);
  return <PlatformPage>
    <div className="space-y-3">
      <p className="t-caption text-text-muted">{m('skeleton')}</p>
      <ul className="space-y-2">
        {SCREENS[screen].planned.map(item => <li key={item.en} className="rounded-lg border border-dashed border-border-subtle p-4 t-caption text-text-secondary">{formatText(item, lang)}</li>)}
      </ul>
      {children}
    </div>
  </PlatformPage>;
}
