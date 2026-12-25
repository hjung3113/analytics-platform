import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import { usePreferenceState } from './preferenceContext';
import type { UpdatingPreferenceController } from './preferenceController';
import type { HostPlatform } from './types';

type Notice = 'preferencesUnsaved' | 'preferenceReverted' | 'preferencesPartialImport';

/**
 * The toasts about account settings: each failure once, and none that an item tells beside its setting. It is the last child of the Provider,
 * so its effects run after those of the items, and inside `ServerLanguage`, so it speaks the language on the screen.
 */
export function PreferenceNotices({ preferences, toast, reword }: { preferences: UpdatingPreferenceController; toast: HostPlatform['toast']; reword: (id: number, text: string) => void }) {
  const { t } = useI18n();
  const state = usePreferenceState(preferences);
  const said = useRef({ preferences, unsaved: false, partial: false, reverted: 0 });
  const raised = useRef<[id: number, notice: Notice][]>([]);
  useEffect(() => {
    const { failure, partialImport = false, reverted = 0 } = state;
    const before = said.current.preferences === preferences ? said.current : { unsaved: false, partial: false, reverted: 0 };
    const say = (notice: Notice) => { raised.current.push([toast(t(notice), { tone: 'warning' }), notice]); };
    const unsaved = failure !== null && (before.unsaved || preferences.untold());
    if (unsaved && !before.unsaved) say('preferencesUnsaved');
    if (partialImport && !before.partial) say('preferencesPartialImport');
    // Each value given up is told, a second one too: the choice the person made is no longer on the screen.
    if (preferences.untoldReverts(before.reverted)) say('preferenceReverted');
    said.current = { preferences, unsaved, partial: partialImport, reverted };
  }, [preferences, state, toast, t]);
  // A toast still on the screen follows a change of the language; it is not announced again.
  useEffect(() => { for (const [id, notice] of raised.current) reword(id, t(notice)); }, [reword, t]);
  return null;
}
