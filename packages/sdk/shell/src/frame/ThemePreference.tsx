import { useLayoutEffect } from 'react';
import { DEFAULT_THEME, parseThemePreference } from '@ap/contracts';
import { usePreferenceController, usePreferenceState } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { applyTheme, readBrowserTheme, readRememberedTheme, rememberTheme } from '@ap/ui/theme';

const WATCHED = ['theme'];

/**
 * Shows the person's theme: the account's value, else the browser's own choice. Until the account answers, the theme this same person saw last
 * stays; another person's is taken off as soon as the session is known. A stored value this version cannot read shows the default and stays stored.
 */
export function ThemePreferenceHost() {
  const account = usePreferenceController();
  const { status } = usePreferenceState(account, WATCHED);
  const userId = useHostPlatformSelector(platform => platform.user.id);
  const stored = account?.get('theme');
  const known = stored !== undefined || status === 'ready';
  useLayoutEffect(() => {
    const own = stored === undefined ? readBrowserTheme() : parseThemePreference(stored) ?? DEFAULT_THEME;
    applyTheme(known ? own : readRememberedTheme(userId) ?? own);
    if (known) rememberTheme(userId, own);
  }, [stored, known, userId]);
  useLayoutEffect(() => () => applyTheme(undefined), []);
  return null;
}
