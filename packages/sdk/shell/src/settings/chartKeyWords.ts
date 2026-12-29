import { bindingLabel, CHART_KEY_SET_LABELS, chartActionById, type ChartActionId, type ChartKeySet } from '@ap/components/host';
import { topicParticle, type Lang } from '@ap/kernel';
import { isMacPlatform } from '@ap/ui';
import { T } from './text';

const and = (word: string) => topicParticle(word) === '은' ? '과' : '와';

/** Fills in the names of one or more actions, with the Korean particles after the last one, and the key they are about. */
export function withActions(text: string, ids: readonly ChartActionId[], lang: Lang, key = ''): string {
  const labels = ids.map(id => chartActionById(id).label[lang]), last = labels.at(-1) ?? '';
  const words: Record<string, string> = {
    key, topic: topicParticle(key), actions: labels.map(label => T.quoted[lang].replace('{action}', label)).join(', '), and: and(last), actionsTopic: topicParticle(last),
  };
  return text.replace(/\{(\w+)\}/g, (token, name: string) => words[name] ?? token);
}

/** What goes off with the binding, where `null` is the default of a set that has none. A key gets the word «키», as its own name is not always read as it is written. */
export function questionText(binding: string | null, off: readonly ChartActionId[], takes: 'wheel' | 'drag' | 'key', lang: Lang): string {
  if (binding === null) return T.takesOff[lang];
  const label = bindingLabel(binding, lang);
  return withActions(T[off.length === 0 ? 'takesNone' : off.length === 1 ? 'takesOne' : 'takesMany'][lang], off, lang, takes === 'key' ? T.keyNamed[lang].replace('{key}', label) : label);
}

/** The name of the set has the key in it, which is another one on a Mac. */
export const setLabel = (set: ChartKeySet, lang: Lang) => isMacPlatform() ? CHART_KEY_SET_LABELS[set][lang].replace('Ctrl', '⌘') : CHART_KEY_SET_LABELS[set][lang];
