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
  const { t, tx, text } = useI18n();
  const state = usePreferenceState(preferences);
  const said = useRef({ preferences, unsaved: false, partial: false, reverted: 0 });
  const raised = useRef<[id: number, notice: Notice, names?: readonly Text[]][]>([]);
  useEffect(() => {
    const { failure, partialImport = false, reverted = 0 } = state;
    const same = said.current.preferences === preferences;
    if (!same) raised.current = [];
    const before = same ? said.current : { unsaved: false, partial: false, reverted: 0 };
    const say = (notice: Notice, names?: readonly Text[]) => {
      const detail = names?.length ? names.map(tx).join(', ') : undefined;
      raised.current.push([toast(t(notice), { tone: 'warning', ...(detail && { detail }) }), notice, names]);
    };
    const handed = preferences.takeHandedFailures();
    const unsavedNames = handed.filter(item => item.notice === 'preferencesUnsaved').map(item => item.name);
    const revertedNames = handed.filter(item => item.notice === 'preferenceReverted').map(item => item.name);
    const untoldUnsaved = failure !== null && !before.unsaved && preferences.untold();
    const unsaved = failure !== null && (before.unsaved || untoldUnsaved);
    if (partialImport && !before.partial) say('preferencesPartialImport');
    if (unsavedNames.length > 0) say('preferencesUnsaved', untoldUnsaved ? [...unsavedNames, text('preferencesOther')] : unsavedNames);
    else if (untoldUnsaved) say('preferencesUnsaved');
    // Each value given up is told, a second one too: the choice the person made is no longer on the screen.
    const untoldRevert = preferences.untoldReverts(before.reverted);
    if (revertedNames.length > 0) say('preferenceReverted', untoldRevert ? [...revertedNames, text('preferencesOther')] : revertedNames);
    else if (untoldRevert) say('preferenceReverted');
    said.current = { preferences, unsaved, partial: partialImport, reverted };
  }, [preferences, state, toast, t, tx, text]);
  // A toast still on the screen follows a change of the language; it is not announced again.
  useEffect(() => {
    for (const [id, notice, names] of raised.current) reword(id, t(notice), names?.length ? names.map(tx).join(', ') : undefined);
  }, [reword, t, tx]);
  return null;
}
