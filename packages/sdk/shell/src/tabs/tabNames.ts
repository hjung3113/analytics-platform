import { formatExactPeriod, formatPeriod, parseQuery } from '@ap/contracts';
import type { Lang, MenuEntry, Registry } from '@ap/kernel';
import { drillPlace } from '@ap/kernel/host';
import type { Sheet } from '../board/boardModel';
import { screensOf } from './liveTabs';

/**
 * One screen of a tab. `place`: where in the menu it is, on the card. The last step of its path, with the ones before it as far as they tell it
 * from another open screen of the menu; the first step is named only where that is needed. `period`: only where another tab of the same places has another.
 */
export type TabPart = { menu: MenuEntry | null; title: string; place: string | null; period: string | null };
/**
 * `title`: the menus alone. Tabs of one title are told apart by place, then period, then the number of the `copy`. `twin`: that number while another
 * reads the same, also of the first one. `placed`: the menus with their whole paths, and with their periods where the screens of the tab have different
 * ones; `when`: the period they share. `full`: all of it, each screen with its own, for a list, a tooltip, a search and an accessible name.
 */
export type TabName = { parts: readonly TabPart[]; title: string; copy: string | null; twin: string | null; placed: string; when: string | null; full: string };
type Words = {
  lang: Lang; tx: (text: { ko: string; en: string }) => string; unknown: string;
  /** Neither the place nor the period of a menu the person may not open is told, and `denied` stands in place of its name where given. */
  canOpen: (menuId: string) => boolean; denied?: string;
  /** Tabs named for a list only: a card is not told apart from them. */
  closed?: readonly Sheet[];
};

/**
 * `id`: its two ends, which tell one period from another. `texts`: the ways to write it, the shortest first: in the words of the query bar (06 §6.3)
 * without and with the year, then the same two with the hours, for periods of the same days, and with the seconds.
 * The ones with the year are in the odd places.
 */
type Period = { id: string; texts: readonly string[] };
type Screen = { menu: MenuEntry | null; title: string; steps: readonly string[] | null; period: Period | null };

const JOIN = ' › ';
/** The characters of a place on a card, and the most it may take where fewer do not tell it from another. */
const PLACE = { usual: 20, most: 24, start: 8, leastStart: 4, leastEnd: 3 };

/** `text` cut to what fits a card: one stretch is left out, so its start and its end both stay. The stretch lies where the rest still tells it from `others`. */
export function shortPlace(text: string, others: readonly string[]): string {
  if ([...text].length <= PLACE.usual) return text;
  const cut = (whole: string, start: number, end: number) => { const chars = [...whole]; return `${chars.slice(0, start).join('')}…${chars.slice(-end).join('')}`; };
  for (let size = PLACE.usual; size <= PLACE.most; size += 1) {
    const starts = Array.from({ length: size - PLACE.leastEnd - PLACE.leastStart }, (_, at) => PLACE.leastStart + at);
    // The usual start first, then longer ones, then shorter ones.
    for (const start of [...starts.filter(at => at >= PLACE.start), ...starts.filter(at => at < PLACE.start).reverse()]) {
      const short = cut(text, start, size - 1 - start);
      if (!others.some(other => cut(other, start, size - 1 - start) === short)) return short;
    }
  }
  return cut(text, PLACE.start, PLACE.usual - 1 - PLACE.start);
}

function screenOf(registry: Registry, { menuId, query }: { menuId: string; query: string }, { lang, tx, unknown, canOpen, denied }: Words): Screen {
  if (!registry.has(menuId)) return { menu: null, title: unknown, steps: null, period: null };
  const menu = registry.menuById(menuId);
  if (!canOpen(menuId)) return { menu, title: denied ?? tx(menu.label), steps: null, period: null };
  const known = { menu, title: tx(menu.label) };
  try {
    const { page, global: { from, to } } = parseQuery(query, menu.pageKeys, { repeated: menu.repeatedPageKeys });
    const steps = drillPlace(menu.drill, page, lang);
    if (menu.context.time !== 'apply' || !from || !to) return { ...known, steps, period: null };
    const exact = (precision: 'minute' | 'second') => [true, false].map(short => formatExactPeriod(from, to, lang, { short, precision }));
    return { ...known, steps, period: { id: `${from} ${to}`, texts: [formatPeriod(from, to, lang, { short: true }), formatPeriod(from, to, lang), ...exact('minute'), ...exact('second')] } };
  } catch { return { ...known, steps: null, period: null }; }
}

/** The place of a screen on its card. `others`: the other places of its menu on a card. */
function placeOf(steps: readonly string[] | null, others: readonly (readonly string[])[], first: string): string | null {
  if (!steps) return null;
  if (steps.length === 0) return others.length > 0 ? first : null;
  const last = (path: readonly string[], count: number) => path.slice(-count).join(JOIN);
  const count = steps.findIndex((_, at) => !others.some(other => last(other, at + 1) === last(steps, at + 1))) + 1 || steps.length;
  return shortPlace(last(steps, count), others.map(other => last(other, count)));
}

/**
 * The names of `sheets` and of `closed`, by tab id. `copies` keeps the number each copy got, so it does not change when its twin closes or moves; the
 * caller holds it as long as the page.
 */
export function tabNames(registry: Registry, sheets: readonly Sheet[], copies: Map<string, number>, words: Words): Map<string, TabName> {
  const first = words.tx({ ko: '전체', en: 'All' });
  const read = [...sheets, ...words.closed ?? []].map((sheet, at) => {
    const screens = screensOf(sheet).map(screen => screenOf(registry, screen, words));
    return { sheet, screens, open: at < sheets.length, title: sheet.name || screens.map(({ title }) => title).join(' | '), places: JSON.stringify(screens.map(({ steps }) => steps)), periods: JSON.stringify(screens.map(({ period }) => period?.id)) };
  });
  const onCards = read.filter(({ open }) => open).flatMap(({ screens }) => screens);
  const names = new Map<string, TabName>();
  for (const { sheet, screens, title, places, periods } of read) {
    const samePlace = read.filter(other => other.title === title && other.places === places);
    const alike = samePlace.filter(other => other.periods === periods);
    const keyOf = (id: string) => `${id} ${title} ${places} ${periods}`;
    const key = keyOf(sheet.id);
    let copy = copies.get(key) ?? 1;
    if (alike.length > 1 && !copies.has(key)) {
      const taken = new Set(alike.flatMap(other => copies.get(keyOf(other.sheet.id)) ?? []));
      while (taken.has(copy)) copy += 1;
      copies.set(key, copy);
    }
    const number = copy > 1 ? `(${copy})` : null;
    const told = screens.map((screen, part) => {
      const { menu, steps, period } = screen;
      const others = onCards.flatMap(other => (other.menu === menu && other.steps && JSON.stringify(other.steps) !== JSON.stringify(steps) ? [other.steps] : []));
      /** The shortest text of the period that no other one of the same place reads as. */
      const tells = (from: readonly Screen[], fits: (at: number) => boolean) => period?.texts.find((text, at) => fits(at) && !from.some(other => other.period?.id !== period.id && other.period?.texts[at] === text));
      const partOf = (tabs: typeof read) => tabs.map(other => other.screens[part]);
      const cards = partOf(samePlace.filter(({ open }) => open));
      return {
        part: { menu, title: screen.title, place: placeOf(steps, others, first), period: cards.some(other => other.period?.id !== period?.id) ? tells(cards, () => true) ?? null : null },
        placed: [screen.title, steps && (steps.join(JOIN) || first)].filter(Boolean).join(' · '),
        when: tells(partOf(samePlace), at => at % 2 === 1),
      };
    });
    // Written as far out as any of the screens needs it. One without a period, such as a list of settings, takes no part in it.
    const whens = told.flatMap(({ when }) => when ?? []);
    const shared = new Set(screens.flatMap(({ period }) => period?.id ?? [])).size === 1 ? whens.reduce((long, when) => (when.length > long.length ? when : long), '') || null : null;
    const withWhen = ({ placed, when }: typeof told[number]) => [placed, when].filter(Boolean).join(' · ');
    names.set(sheet.id, {
      parts: told.map(({ part }) => part), title, copy: number, twin: alike.length > 1 ? `(${copy})` : null, when: shared,
      placed: told.map(one => (shared ? one.placed : withWhen(one))).join(' | '),
      full: told.length === 1 ? withWhen({ ...told[0], placed: [told[0].placed, number].filter(Boolean).join(' ') }) : [told.map(withWhen).join(' | '), number].filter(Boolean).join(' '),
    });
  }
  return names;
}
