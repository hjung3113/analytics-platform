import { useEffect, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { downloadBlob } from '@ap/components';
import { selectedThemeCard, type ThemePreference } from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { Button } from '@ap/ui';
import { themeScope } from './MiniScreen';
import { Reasons, reveal } from './Setting';
import { sameJson } from './sameJson';
import type { EscapeFirst } from './SettingsWindowHost';
import { T } from './text';
import { chartOf, readThemeFile, themeFileText, type ThemeFileRead } from './themeJson';

const SWATCHES = [['base', 'bg-accent-primary'], ['hover', 'bg-accent-primary-hover'], ['soft', 'bg-accent-primary-soft'], ['row', 'bg-surface-row-selected']] as const;

/** Export and import. A file is shown first and changes nothing until «적용». */
export function ThemeFile({ theme, onImport, escapeFirst }: { theme: ThemePreference; onImport: (file: ThemePreference) => void; escapeFirst: EscapeFirst }) {
  const { tx } = useI18n();
  const [read, setRead] = useState<ThemeFileRead | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const load = useRef<HTMLButtonElement>(null);
  const latest = useRef(0);
  const open = read !== null;
  const chart = read?.ok ? chartOf(read.theme) : undefined;
  const replaced = chartOf(theme);
  const close = () => { setRead(null); load.current?.focus(); };
  useEffect(() => {
    if (!open) return undefined;
    escapeFirst.current = () => { setRead(null); load.current?.focus(); return true; };
    return () => { escapeFirst.current = null; };
  }, [open, escapeFirst]);
  const take = async (file: File) => {
    const turn = ++latest.current;
    const result = await readThemeFile(file);
    // A large file chosen first can answer after a small one chosen next.
    if (turn === latest.current) setRead(result);
  };
  return <div className="grid gap-3">
    <div className="flex flex-wrap gap-2">
      <Button ref={load} type="button" variant="secondary" size="sm" onClick={() => input.current?.click()}><Upload className="size-3.5" aria-hidden />{tx(T.load)}</Button>
      <Button type="button" variant="secondary" size="sm" onClick={() => downloadBlob(new Blob([themeFileText(theme)], { type: 'application/json' }), `theme-${selectedThemeCard(theme)}.json`)}><Download className="size-3.5" aria-hidden />{tx(T.save)}</Button>
      <input ref={input} type="file" accept=".json,application/json" hidden data-theme-file onChange={event => {
        const file = event.currentTarget.files?.[0];
        if (file) void take(file);
        event.currentTarget.value = ''; // the same file can be chosen again
      }} />
    </div>
    {read && !read.ok && <div ref={reveal} className="flex items-start justify-between gap-2 rounded-md border border-border-subtle bg-surface-sunken p-3">
      <Reasons reasons={read.reasons}><p className="text-text-secondary">{tx(T.unchanged)}</p></Reasons>
      <Button type="button" variant="ghost" size="sm" onClick={close}>{tx(T.close)}</Button>
    </div>}
    {read?.ok && <section ref={reveal} aria-label={tx(T.fileRead)} className="grid gap-3 rounded-md border border-border-subtle bg-surface-sunken p-3">
      <p role="status" className="flex flex-wrap items-baseline gap-x-2 text-sm"><span className="text-text-secondary">{tx(T.fileRead)}</span><span className="min-w-0 break-words font-semibold">{nameOf(read.theme) ?? tx(T[cardName(read.theme)])}</span></p>
      <ul {...themeScope(read.theme)} className="grid grid-cols-4 gap-2">{SWATCHES.map(([key, fill]) => <li key={key} className="grid content-start gap-1 text-xs text-text-secondary break-keep">
        <span aria-hidden className={`h-7 rounded-sm shadow-subtle-2 ${fill}`} />{tx(T[key])}
      </li>)}</ul>
      {chart && <p className="text-xs text-text-secondary break-keep">{tx(T.chartKept)}{replaced && !sameJson(chart, replaced) && ` ${tx(T.chartReplaced)}`}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" onClick={() => { onImport(read.theme); close(); }}>{tx(T.apply)}</Button>
        <Button type="button" variant="secondary" size="sm" onClick={close}>{tx(T.cancel)}</Button>
      </div>
    </section>}
  </div>;
}

const nameOf = (theme: ThemePreference) => typeof theme === 'object' ? theme.name : undefined;
const cardName = (theme: ThemePreference) => { const card = selectedThemeCard(theme); return card === 'own' ? 'ownName' : card; };
