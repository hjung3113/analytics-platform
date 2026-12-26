import { useI18n } from '@ap/kernel';
import { LanguageItem, MotionItem } from './GeneralItems';
import { Preview } from './Preview';
import type { EscapeFirst } from './SettingsWindowHost';
import { T } from './text';
import { ThemeItem } from './ThemeItem';

/** The body of the window: the items on the left, real parts in the theme in use on the right. */
export default function SettingsWindow({ escapeFirst }: { escapeFirst: EscapeFirst }) {
  const { tx } = useI18n();
  return <div className="flex min-h-0 flex-1">
    <div className="w-[26rem] shrink-0 overflow-y-auto border-r border-border-subtle bg-surface-card p-6">
      <h2 className="t-section-title mb-4">{tx(T.general)}</h2>
      <div><LanguageItem /><MotionItem /></div>
      <h2 className="t-section-title mb-4 mt-6 border-t border-border-subtle pt-6">{tx(T.display)}</h2>
      <div><ThemeItem escapeFirst={escapeFirst} /></div>
    </div>
    <section aria-label={tx(T.preview)} className="min-w-0 flex-1 overflow-y-auto p-8"><p className="t-card-title mb-3">{tx(T.preview)}</p><Preview /></section>
  </div>;
}
