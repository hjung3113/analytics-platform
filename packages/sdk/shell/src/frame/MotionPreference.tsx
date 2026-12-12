import { useId, useLayoutEffect } from 'react';
import { useMessages, usePreferenceController, usePreferenceState } from '@ap/kernel';
import {
  applyMotionPreference, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, parseMotionPreference,
  readBrowserMotionPreference, setBrowserMotionPreference, useMotionPreference, type MotionPreference,
} from '@ap/ui';
import { SHELL_MESSAGES } from '../messages';

const choices = {
  follow: 'motionFollow',
  on: 'motionOn',
  reduce: 'motionReduce',
} as const satisfies Record<MotionPreference, keyof typeof SHELL_MESSAGES>;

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

export function MotionPreferenceMenu() {
  const m = useMessages(SHELL_MESSAGES);
  const id = useId();
  const account = usePreferenceController();
  const choice = useMotionPreference();
  return <>
    <DropdownMenuLabel id={id}>{m('motionPreference')}</DropdownMenuLabel>
    <DropdownMenuRadioGroup aria-labelledby={id} value={choice} onValueChange={value => {
      const next = parseMotionPreference(value);
      if (!next) return;
      if (account) account.set('motion', next);
      else setBrowserMotionPreference(next);
    }}>
      {Object.entries(choices).map(([value, label]) => <DropdownMenuRadioItem key={value} value={value} className="break-keep" onSelect={event => event.preventDefault()}>
        {m(label)}
      </DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  </>;
}
