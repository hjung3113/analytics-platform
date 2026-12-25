import { useLayoutEffect } from 'react';
import { usePreferenceController, usePreferenceState } from '@ap/kernel';
import { applyMotionPreference, parseMotionPreference, readBrowserMotionPreference } from '@ap/ui';

export function MotionPreferenceHost() {
  const account = usePreferenceController();
  usePreferenceState(account);
  const choice = parseMotionPreference(account?.get('motion'));
  useLayoutEffect(() => {
    applyMotionPreference(choice ?? readBrowserMotionPreference());
  }, [account, choice]);
  useLayoutEffect(() => () => applyMotionPreference('follow'), []);
  return null;
}
