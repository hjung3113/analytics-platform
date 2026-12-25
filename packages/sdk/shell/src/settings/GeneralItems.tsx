import { useId } from 'react';
import { SegmentedRadio } from '@ap/components';
import { useI18n, usePreferenceController, type Lang, type Text } from '@ap/kernel';
import { parseMotionPreference, RadioGroup, RadioGroupItem, setBrowserMotionPreference, useMotionPreference, type MotionPreference } from '@ap/ui';
import { Setting } from './Setting';
import { T } from './text';
import { useSaving } from './useSaving';

const LANGUAGES = [{ value: 'ko', label: '한국어' }, { value: 'en', label: 'English' }] as const;
const DEFAULT_LANGUAGE = 'ko' satisfies Lang;

export function LanguageItem() {
  const { lang, setLang, tx } = useI18n();
  const saving = useSaving<Lang>('lang', lang, tx(T.language));
  const choose = (next: Lang) => { setLang(next); saving.note(next); };
  return <Setting item="language" name={tx(T.language)} hint={tx(T.languageHint)} changed={lang !== DEFAULT_LANGUAGE} onReset={() => choose(DEFAULT_LANGUAGE)}
    problem={saving.problem && tx(T.waiting)} onAgain={() => saving.again(choose)}>
    <SegmentedRadio label={tx(T.language)} value={lang} onChange={choose} options={LANGUAGES} className="justify-self-start" />
  </Setting>;
}

const MOTIONS = [['follow', T.motionFollow], ['on', T.motionOn], ['reduce', T.motionReduce]] as const satisfies readonly (readonly [MotionPreference, Text])[];

export function MotionItem() {
  const { tx } = useI18n();
  const account = usePreferenceController();
  // The account's value first: the page takes it over one effect later, and a reset must find the new choice marked.
  const applied = useMotionPreference();
  const motion = parseMotionPreference(account?.get('motion')) ?? applied;
  const saving = useSaving<MotionPreference>('motion', motion, tx(T.motionPreference));
  const id = useId();
  const choose = (next: MotionPreference) => {
    if (account) account.set('motion', next);
    else setBrowserMotionPreference(next);
    saving.note(next);
  };
  return <Setting item="motion" name={tx(T.motionPreference)} hint={tx(T.motionHint)} changed={motion !== 'follow'} onReset={() => choose('follow')}
    problem={saving.problem && tx(T.waiting)} onAgain={() => saving.again(choose)}>
    <RadioGroup aria-label={tx(T.motionPreference)} value={motion} onValueChange={value => { const next = parseMotionPreference(value); if (next) choose(next); }}>
      {MOTIONS.map(([value, label]) => <label key={value} htmlFor={id + value} className="flex min-h-6 w-fit cursor-pointer items-center gap-2 text-sm">
        <RadioGroupItem id={id + value} value={value} />{tx(label)}
      </label>)}
    </RadioGroup>
  </Setting>;
}
