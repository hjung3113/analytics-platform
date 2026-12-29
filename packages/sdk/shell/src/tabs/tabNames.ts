import { formatExactPeriod, formatPeriod, parseQuery } from '@ap/contracts';
import type { Lang, MenuEntry, Registry } from '@ap/kernel';
import { drillPlace } from '@ap/kernel/host';
import type { Sheet } from '../board/boardModel';
import { screensOf } from './liveTabs';

/**
 * One screen of a tab. `place`: where in the menu it is, on the card. The last step of its path, with the ones before it as far as they tell it
 * from another open screen of the menu; the first step is named only where that is needed. `period`: only where a screen that reads the same on
 * another tab, or any screen beside it, has another.
 */
export type TabPart = { menu: MenuEntry | null; title: string; place: string | null; period: string | null };
/**
 * `parts`: the screens on the card, both of two, and from three on the first one, with `others` for how many more there are. `title`: the menus alone, likewise. Tabs of one title are told apart by place, then period, then the number of the `copy`. `twin`: that number while another
 * reads the same, also of the first one. `placed`: the menus with their whole paths, and with their periods where the screens of the tab have different
 * ones; `when`: the period they share. `full`: all of it, each screen with its own, for a list, a tooltip, a search and an accessible name.
 */
export type TabName = { parts: readonly TabPart[]; others: string | null; title: string; copy: string | null; twin: string | null; placed: string; when: string | null; full: string };
type Words = {
  lang: Lang; tx: (text: { ko: string; en: string }) => string; unknown: string;
  /** Neither the place nor the period of a menu the person may not open is told, and `denied` stands in place of its name where given. */
  canOpen: (menuId: string) => boolean; denied?: string;
  /** Tabs named for a list only: a card is not told apart from them. */
  closed?: readonly Sheet[];
};

/**
 * `id`: its two ends, which tell one period from another. `minutes`: the same without the seconds. `texts`: the ways to write it, the shortest first:
 * in the words of the query bar (06 §6.3) without and with the year, which carry the hours of a range that is not whole days (#5059), then the same two
 * with the seconds. The ones with the year are in the odd places.
 */
type Period = { id: string; minutes: string; texts: readonly string[] };
/** `at`: where it is, whatever the language. */
type Screen = { menu: MenuEntry | null; title: string; steps: readonly string[] | null; period: Period | null; at: string };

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
  if (!registry.has(menuId)) return { menu: null, title: unknown, steps: null, period: null, at: menuId };
  const menu = registry.menuById(menuId);
  if (!canOpen(menuId)) return { menu, title: denied ?? tx(menu.label), steps: null, period: null, at: menuId };
  const known = { menu, title: tx(menu.label), at: menuId };
  try {
    const { page, global: { from, to } } = parseQuery(query, menu.pageKeys, { repeated: menu.repeatedPageKeys });
    const steps = drillPlace(menu.drill, page, lang);
    const at = JSON.stringify([menuId, drillPlace(menu.drill, page, 'ko'), from, to]);
    if (menu.context.time !== 'apply' || !from || !to) return { ...known, steps, period: null, at };
    const texts = (['minute', 'second'] as const).flatMap(precision => [true, false].map(short => (
      precision === 'minute' ? formatPeriod(from, to, lang, { short }) : formatExactPeriod(from, to, lang, { short, precision })
    )));
    return { ...known, steps, at, period: { id: `${from} ${to}`, minutes: `${from.slice(0, -3)} ${to.slice(0, -3)}`, texts } };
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

/** A number for each of `keys` that is not in `used`: the one it `had` where that is free, or the lowest free one. Of two that had one number, the last in `had` keeps it. */
function numbersFor(keys: readonly string[], had: ReadonlyMap<string, number>, used: Set<number>): [key: string, copy: number][] {
  const kept = [...had].reverse().flatMap(([key, copy]): [string, number][] => {
    if (used.has(copy) || !keys.includes(key)) return [];
    used.add(copy);
    return [[key, copy]];
  });
  const rest = keys.filter(key => !kept.some(([one]) => one === key)).map((key): [string, number] => {
    let copy = 1;
    while (used.has(copy)) copy += 1;
    used.add(copy);
    return [key, copy];
  });
  return [...kept, ...rest];
}

/**
 * The names of `sheets` and of `closed`, by tab id. `copies` keeps the number each open copy got, so it does not change when its twin closes or moves; the
 * caller holds it as long as the page. The ones in use are its last ones, so a tab that comes back does not take a number given on meanwhile.
 */
export function tabNames(registry: Registry, sheets: readonly Sheet[], copies: Map<string, number>, words: Words): Map<string, TabName> {
  const first = words.tx({ ko: '전체', en: 'All' });
  const all = [...sheets, ...words.closed ?? []].map((sheet, at) => ({ sheet, open: at < sheets.length, screens: screensOf(sheet).map(screen => screenOf(registry, screen, words)) }));
  const onCards = all.flatMap(({ open, screens }) => (open ? screens : []));
  const read = all.map(({ sheet, open, screens: bare }) => {
    const screens = bare.map(screen => {
      const others = onCards.flatMap(({ menu, steps }) => (menu === screen.menu && steps && JSON.stringify(steps) !== JSON.stringify(screen.steps) ? [steps] : []));
      return { ...screen, place: placeOf(screen.steps, others, first) };
    });
    const parts = screens.length > 2 ? screens.slice(0, 1) : screens;
    const others = screens.length > parts.length ? words.tx({ ko: `외 ${screens.length - parts.length}개`, en: `+${screens.length - parts.length}` }) : null;
    const title = sheet.name || [parts.map(one => one.title).join(' | '), others].filter(Boolean).join(' ');
    const periodsOf = (of: readonly Screen[]) => JSON.stringify(of.map(({ period }) => period?.id));
    return {
      sheet, open, screens, parts, others, title, key: `${sheet.id} ${screens.map(({ at }) => at).join(' ')}`, periods: periodsOf(screens), cardPeriods: periodsOf(parts),
      /** What tells it from another before the period: on its card, and in its full name. */
      card: JSON.stringify([title, parts.map(({ place }) => place)]), places: JSON.stringify([title, screens.map(({ steps }) => steps)]),
    };
  });
  type Read = typeof read[number];
  const onCard = (one: Read) => read.filter(other => other.open && other.card === one.card);
  const inFull = (one: Read) => read.filter(other => other.places === one.places);
  /** The ones that read as `one` also with their periods. A closed tab has no card. */
  const alikeOf = (one: Read) => [...new Set([
    ...one.open ? onCard(one).filter(({ cardPeriods }) => cardPeriods === one.cardPeriods) : [], ...inFull(one).filter(({ periods }) => periods === one.periods),
  ])];

  // The open ones first: a closed one, which only a list shows, gives an open one no number.
  const numbers = new Map<string, number>();
  for (const one of read) {
    if (numbers.has(one.key)) continue;
    const alike = alikeOf(one);
    const keys = alike.filter(({ open }) => open === one.open).map(({ key }) => key);
    const given = numbersFor(keys, copies, new Set(one.open ? [] : alike.flatMap(({ open, key }) => (open ? numbers.get(key) ?? [] : []))));
    for (const [key, copy] of given) {
      numbers.set(key, copy);
      if (!one.open || (keys.length === 1 && !copies.has(key))) continue;
      copies.delete(key);
      copies.set(key, copy);
    }
  }

  const names = new Map<string, TabName>();
  for (const one of read) {
    const { sheet, screens, parts, others, title } = one;
    const copy = numbers.get(one.key) ?? 1;
    const number = copy > 1 ? `(${copy})` : null;
    const told = screens.map(({ menu, title: name, steps, period, place }, part) => {
      /**
       * The shortest text of the period that reads as no other one of `from`. One without seconds does not do beside another period of the same
       * minutes, also where the two read differently: by a length, or by the calendar form of whole days.
       */
      const tells = (from: readonly Screen[], fits: (at: number) => boolean) => {
        const others = from.flatMap(other => (other.period && other.period.id !== period?.id ? [other.period] : []));
        const seconds = others.some(({ minutes }) => minutes === period?.minutes);
        return period?.texts.find((text, at) => fits(at) && (at >= 2 || !seconds) && !others.some(({ texts }) => texts[at] === text));
      };
      const cards = part >= parts.length ? [] : [...onCard(one).map(other => other.screens[part]), ...parts.filter(other => other.period || (other.menu === menu && other.place === place))];
      return {
        part: { menu, title: name, place, period: cards.some(other => other.period?.id !== period?.id) ? tells(cards, () => true) ?? null : null },
        placed: [name, steps && (steps.join(JOIN) || first)].filter(Boolean).join(' · '),
        when: tells([...inFull(one).map(other => other.screens[part]), ...screens], at => at % 2 === 1),
      };
    });
    // Written as far out as any of the screens needs it. One without a period, such as a list of settings, takes no part in it.
    const whens = told.flatMap(({ when }) => when ?? []);
    const shared = new Set(screens.flatMap(({ period }) => period?.id ?? [])).size === 1 ? whens.reduce((long, when) => (when.length > long.length ? when : long), '') || null : null;
    const withWhen = ({ placed, when }: typeof told[number]) => [placed, when].filter(Boolean).join(' · ');
    names.set(sheet.id, {
      parts: told.slice(0, parts.length).map(({ part }) => part), others, title, copy: number, twin: alikeOf(one).length > 1 ? `(${copy})` : null, when: shared,
      placed: told.map(screen => (shared ? screen.placed : withWhen(screen))).join(' | '),
      full: [told.map(withWhen).join(' | '), number].filter(Boolean).join(' '),
    });
  }
  return names;
}
