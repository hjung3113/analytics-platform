import { useLayoutEffect } from 'react';
import { Waves } from 'lucide-react';
import { useMessages, usePreferenceController, usePreferenceState } from '@ap/kernel';
import {
  applyMotionPreference, DropdownMenuPortal, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, parseMotionPreference,
  readBrowserMotionPreference, setBrowserMotionPreference, useMotionPreference, type MotionPreference,
} from '@ap/ui';
import { SHELL_MESSAGES } from '../messages';

const choices = {
  follow: { label: 'motionFollow', shortLabel: 'motionFollowShort' },
  on: { label: 'motionOn', shortLabel: 'motionOnShort' },
  reduce: { label: 'motionReduce', shortLabel: 'motionReduceShort' },
} as const satisfies Record<MotionPreference, { label: keyof typeof SHELL_MESSAGES; shortLabel: keyof typeof SHELL_MESSAGES }>;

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
  const account = usePreferenceController();
  const choice = useMotionPreference();
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger>
      <Waves className="mr-2 size-3.5" aria-hidden />
      <span className="mr-2 flex-1 whitespace-nowrap">{m('motionPreference')}</span>{' '}
      <span className="ml-auto mr-1.5 whitespace-nowrap text-caption text-text-muted">{m(choices[choice].shortLabel)}</span>
    </DropdownMenuSubTrigger>
    <DropdownMenuPortal>
      <DropdownMenuSubContent collisionPadding={12}>
        <DropdownMenuRadioGroup aria-label={m('motionPreference')} value={choice} onValueChange={value => {
          const next = parseMotionPreference(value);
          if (!next) return;
          if (account) account.set('motion', next);
          else setBrowserMotionPreference(next);
        }}>
          {Object.entries(choices).map(([value, { label }]) => <DropdownMenuRadioItem key={value} value={value} className="break-keep" onSelect={event => event.preventDefault()}>
            {m(label)}
          </DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuPortal>
  </DropdownMenuSub>;
}
