/** The two test menus measure what the contract offers, so they may hold declarations and labels only. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const MENUS = ['intervalSteps', 'sharedResource'];
/** Hooks that only read. Everything else a menu could keep, write or react with is absent from this list. */
const READS = ['useI18n', 'useMenuQuery', 'useMenuFetch', 'useDrill', 'usePageParams', 'useAnalysisSelectionInputs', 'usePageConditionOptionsLoader', 'useNarrowing'];
const BY_HAND: readonly [what: string, code: RegExp][] = [
  ['React runtime', /from 'react(\/|-dom|')/],
  ['a hand-written handler', /\bon[A-Z]\w*\s*[=:]/],
  ['a store', /\b(localStorage|sessionStorage|indexedDB|createContext|createStore)\b/],
  ['address code', /\b(location|history|URLSearchParams|navigate|setPage|linkTo)\b/],
  ['a mutable variable', /^\s*(let|var)\s/m],
];

it.each(MENUS)('%s holds declarations and labels only', menu => {
  const source = readFileSync(`${import.meta.dirname}/menus/${menu}.tsx`, 'utf8');
  expect([...new Set(source.match(/\buse[A-Z]\w*/g))].filter(hook => !READS.includes(hook))).toEqual([]);
  expect(BY_HAND.filter(([, code]) => code.test(source)).map(([what]) => what)).toEqual([]);
});
