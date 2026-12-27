import { useLayoutEffect, useRef } from 'react';
import { DEFAULT_THEME, parseThemePreference, type JsonValue, type ThemePreference } from '@ap/contracts';
import { usePreferenceController, usePreferenceState, type PreferenceState } from '@ap/kernel';
import { useConfirmedPreference, useHostPlatformSelector } from '@ap/kernel/host';
import { applyTheme, hostTheme, readBrowserTheme, readRememberedTheme, rememberTheme } from '@ap/ui/theme';

const WATCHED = ['theme'];
const themeOf = (stored: JsonValue | undefined) => stored === undefined ? readBrowserTheme() : parseThemePreference(stored) ?? DEFAULT_THEME;

/** The theme on screen for what the account holds: until it answers, the one this same person saw last. `undefined` means that nobody chose one. */
export function themeShown(stored: JsonValue | undefined, status: PreferenceState['status'], userId: string): ThemePreference | undefined {
  const known = stored !== undefined || status === 'ready';
  return (known ? undefined : readRememberedTheme(userId)) ?? themeOf(stored);
}

/**
 * Shows the person's theme: the account's value, else the browser's own choice. Until the account answers, the theme this same person saw last
 * stays; another person's is taken off as soon as the session is known. A stored value this version cannot read shows the default and stays stored.
 * A choice shows at once, but the copy for the next first paint takes only what the server confirmed.
 */
export function ThemePreferenceHost() {
  const account = usePreferenceController();
  const { status } = usePreferenceState(account, WATCHED);
  const userId = useHostPlatformSelector(platform => platform.user.id);
  const stored = account?.get('theme');
  const confirmed = useConfirmedPreference('theme');
  const latest = useRef(() => {});
  useLayoutEffect(() => {
    if (status === 'ready' || confirmed !== undefined) rememberTheme(userId, themeOf(confirmed));
  }, [confirmed, status, userId]);
  useLayoutEffect(() => {
    const show = () => applyTheme(themeShown(stored, status, userId));
    latest.current = show;
    show();
  }, [stored, status, userId]);
  useLayoutEffect(() => hostTheme(() => latest.current()), []);
  return null;
}
