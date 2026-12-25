import { useId, useState, type ReactNode } from 'react';
import { builtInOf, chooseBuiltInTheme, DEFAULT_THEME, selectedThemeCard, type BuiltInTheme, type JsonValue, type OwnTheme, type ThemeAccent, type ThemePreference } from '@ap/contracts';
import { useI18n, usePreferenceController, usePreferenceState } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { Button, cn, RadioGroup, RadioGroupItem } from '@ap/ui';
import { deriveAccent, readBrowserTheme, readColorToken, setBrowserTheme, useThemeRevision, type ThemeColorToken } from '@ap/ui/theme';
import { themeShown } from '../frame/ThemePreference';
import { MiniScreen, NoColorYet } from './MiniScreen';
import { OwnColor } from './OwnColor';
import { Setting } from './Setting';
import type { EscapeFirst } from './SettingsWindowHost';
import { T } from './text';
import { ThemeFile } from './ThemeFile';
import { chartOf, importedTheme } from './themeJson';
import { useColorDraft } from './useColorDraft';
import { useSaving } from './useSaving';

const CARDS = ['blue', 'violet', 'green'] as const satisfies readonly BuiltInTheme[];
type Own = Pick<OwnTheme, 'from' | 'name'> & { accent: ThemeAccent };

const ownOf = (theme: ThemePreference): Own | null => typeof theme === 'object' && theme.accent ? { from: theme.from, name: theme.name, accent: theme.accent } : null;
const ACCENT = '--accent-primary' satisfies `--${ThemeColorToken}`;
/** The accent on screen as `#rrggbb`. */
function accentInUse(): string {
  const channels = readColorToken(ACCENT.slice(2) as ThemeColorToken).match(/\d+/g) ?? [];
  return `#${channels.map(channel => Number(channel).toString(16).padStart(2, '0')).join('')}`;
}

/** The name on the card, but an own colour goes by its own name when it has one. */
const nameOf = (theme: ThemePreference) => ownOf(theme)?.name ?? T[selectedThemeCard(theme)];

/** Every value written here keeps the chart colours that are stored (#4639). */
export function ThemeItem({ escapeFirst }: { escapeFirst: EscapeFirst }) {
  const { tx } = useI18n();
  const account = usePreferenceController();
  const { status, failure } = usePreferenceState(account);
  const userId = useHostPlatformSelector(platform => platform.user.id);
  // Without an account the choice is in browser storage, which tells nobody: a change is seen by the root it repaints, or by the count here.
  useThemeRevision();
  const [, setWrites] = useState(0);
  const answer = account?.get('theme');
  const stored: JsonValue | undefined = answer ?? readBrowserTheme();
  const theme = themeShown(answer, status, userId) ?? DEFAULT_THEME;
  // Until the account has answered nobody knows its chart colours, and a choice would write over them.
  const unread = account !== null && answer === undefined && (status === 'loading' ? 'themeLoading' : failure === 'read' ? 'themeUnread' : null);
  const saving = useSaving<ThemePreference>('theme', theme, tx(T.theme), { reverts: true });
  const [lastOwn, setLastOwn] = useState<Own | null>(null);
  const own = ownOf(theme) ?? lastOwn;

  const write = (next: ThemePreference) => {
    const left = ownOf(next) ?? ownOf(theme);
    if (left) setLastOwn(left);
    if (account) account.set('theme', next, { revertOnFailure: true });
    else { setBrowserTheme(next, userId); setWrites(count => count + 1); }
    saving.note(next);
  };
  const writeOwn = ({ from, name, accent }: Own) => {
    const chart = chartOf(stored);
    write({ version: 1, ...(name !== undefined && { name }), from, accent, ...(chart && { chart }) });
  };
  const draft = useColorDraft(own?.accent.base ?? '', builtInOf(theme), () => account?.get('theme') ?? readBrowserTheme(), accent => writeOwn({ from: builtInOf(theme), accent }));
  const choose = (next: ThemePreference) => { draft.drop(); write(next); };
  const pick = (card: string) => {
    if (card !== 'own') choose(chooseBuiltInTheme(stored, card as BuiltInTheme));
    else { draft.drop(); writeOwn(lastOwn ?? { from: builtInOf(theme), accent: deriveAccent(accentInUse()) }); }
  };
  const card = selectedThemeCard(theme);
  const { problem, failed } = saving;
  const lostName = failed && nameOf(failed);
  // A function as the replacement: a name can hold «$&».
  const told = problem && lostName ? tx(problem === 'lost' ? T.themeLost : T.themeWaiting).replace('{theme}', () => typeof lostName === 'string' ? lostName : tx(lostName)) : null;
  return <Setting item="theme" name={tx(T.theme)} hint={tx(T.themeHint)} changed={!unread && card !== DEFAULT_THEME} onReset={() => choose(chooseBuiltInTheme(stored, DEFAULT_THEME))}
    problem={told} onAgain={() => saving.again(choose)}>
    <div className="grid gap-3">
      {unread && <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-text-secondary break-keep">{tx(T[unread])}
        {unread === 'themeUnread' && <Button type="button" variant="secondary" size="sm" onClick={() => account?.retry()}>{tx(T.readAgain)}</Button>}</p>}
      <RadioGroup aria-label={tx(T.theme)} value={card} onValueChange={pick} disabled={!!unread} className="grid-cols-2">
        {CARDS.map(name => <ThemeCard key={name} value={name} label={tx(T[name])} disabled={!!unread} picture={<MiniScreen theme={name} />} />)}
        <ThemeCard value="own" label={tx(T.own)} disabled={!!unread} wide picture={own ? <MiniScreen theme={{ version: 1, from: own.from, accent: own.accent }} /> : <NoColorYet />} />
      </RadioGroup>
      {card === 'own' && !unread && <OwnColor draft={draft} />}
      {!unread && <ThemeFile theme={exported(theme, chartOf(stored))} onImport={file => choose(importedTheme(file, stored))} escapeFirst={escapeFirst} />}
    </div>
  </Setting>;
}

/** The theme on screen with the stored chart colours: what is shown before the account answers does not carry them. */
function exported(theme: ThemePreference, chart: OwnTheme['chart']): ThemePreference {
  return chart ? { ...(typeof theme === 'string' ? { version: 1, from: theme } : theme), chart } : theme;
}

/** The whole box is the label of its radio button, so the mark, the name and the picture are one target. */
function ThemeCard({ value, label, picture, wide = false, disabled }: { value: string; label: string; picture: ReactNode; wide?: boolean; disabled: boolean }) {
  const id = useId();
  return <label htmlFor={id} className={cn(
    'cursor-pointer rounded-lg border border-border-control bg-surface-card p-2 text-sm hover:bg-surface-row-hover has-[[data-state=checked]]:border-border-selected has-[[data-state=checked]]:ring-1 has-[[data-state=checked]]:ring-border-selected',
    // Forced colours drop the ring, which is a shadow.
    'forced-colors:has-[[data-state=checked]]:outline-2',
    wide ? 'col-span-2 flex items-center gap-2' : 'grid gap-2', disabled && 'cursor-not-allowed text-text-secondary hover:bg-surface-card')}>
    <span className={cn(wide && 'w-16 shrink-0', disabled && 'opacity-50')}>{picture}</span>
    <span className="flex items-center gap-2 whitespace-nowrap"><RadioGroupItem id={id} value={value} disabled={disabled} />{label}</span>
  </label>;
}
