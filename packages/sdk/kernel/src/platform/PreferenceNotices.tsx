import { useEffect, useRef } from 'react';
import type { Text } from '@ap/contracts';
import { useI18n } from '../i18n';
import { usePreferenceState } from './preferenceContext';
import type { UpdatingPreferenceController } from './preferenceController';
import type { HostPlatform } from './types';

type Notice = 'preferencesUnsaved' | 'preferenceReverted' | 'preferencesPartialImport';

/**
 * The toasts about account settings: each failure once, and none that an item tells beside its setting. It is the last child of the Provider,
 * so its effects run after those of the items, and inside `ServerLanguage`, so it speaks the language on the screen.
 */
export function PreferenceNotices({ preferences, toast, reword }: { preferences: UpdatingPreferenceController; toast: HostPlatform['toast']; reword: (id: number, text: string, detail?: string) => void }) {
  const { t, tx } = useI18n();
  const state = usePreferenceState(preferences);
  const said = useRef({ preferences, unsaved: false, partial: false, reverted: 0 });
  const raised = useRef<[id: number, notice: Notice, detail?: Text][]>([]);
  useEffect(() => {
    const { failure, partialImport = false, reverted = 0 } = state;
    const same = said.current.preferences === preferences;
    if (!same) raised.current = [];
    const before = same ? said.current : { unsaved: false, partial: false, reverted: 0 };
    const say = (notice: Notice, detail?: Text) => {
      raised.current.push([toast(t(notice), { tone: 'warning', ...(detail && { detail: tx(detail) }) }), notice, detail]);
    };
    const handed = preferences.takeHandedFailures();
    const unsaved = failure !== null && (before.unsaved || preferences.untold());
    // General notices first so the two-toast stack keeps the named ones when more than two arrive in one pass.
    if (unsaved && !before.unsaved) say('preferencesUnsaved');
    if (partialImport && !before.partial) say('preferencesPartialImport');
    // Each value given up is told, a second one too: the choice the person made is no longer on the screen.
    if (preferences.untoldReverts(before.reverted)) say('preferenceReverted');
    for (const { notice, name } of handed) say(notice, name);
    said.current = { preferences, unsaved, partial: partialImport, reverted };
  }, [preferences, state, toast, t, tx]);
  // A toast still on the screen follows a change of the language; it is not announced again.
  useEffect(() => {
    for (const [id, notice, detail] of raised.current) reword(id, t(notice), detail ? tx(detail) : undefined);
  }, [reword, t, tx]);
  return null;
}
