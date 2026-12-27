import { formatExactPeriod, formatPeriod, parseQuery } from '@ap/contracts';
import type { Lang, MenuEntry, Registry } from '@ap/kernel';
import type { Sheet } from '../board/boardModel';
import { screensOf } from './liveTabs';

/**
 * `parts`: the menu of each screen, the first one first. A tab is told from another of the same menus by its `period` where the periods differ,
 * else by the number of the `copy`. `twin`: that number while another reads the same, also of the first one. `full` says both, for a list, a tooltip and an accessible name: the `title`, the number and the period written out, `when`.
 */
export type TabName = { parts: readonly { menu: MenuEntry | null; title: string }[]; title: string; copy: string | null; twin: string | null; period: string | null; when: string | null; full: string };
type Words = { lang: Lang; tx: (text: { ko: string; en: string }) => string; unknown: string; denied?: Denied };
/** The words in place of a menu the person may not open; its period is not told either. */
type Denied = { text: string; canOpen: (menuId: string) => boolean };

/**
 * `id`: its two ends, which tell one period from another. `texts`: the ways to write it, the shortest first: in the words of the query bar (06 §6.3)
 * without and with the year, then the same two with the hours, for periods of the same days, and with the seconds.
 * The ones with the year are in the odd places.
 */
type Period = { id: string; texts: readonly string[] };
/** The period of a tab's first screen. */
function periodOf(registry: Registry, sheet: Sheet, lang: Lang, denied?: Denied): Period | null {
  const [screen] = screensOf(sheet);
  if (!screen || !registry.has(screen.menuId) || denied?.canOpen(screen.menuId) === false) return null;
  const { pageKeys, repeatedPageKeys, context } = registry.menuById(screen.menuId);
  if (context.time !== 'apply') return null;
  try {
    const { from, to } = parseQuery(screen.query, pageKeys, { repeated: repeatedPageKeys }).global;
    if (!from || !to) return null;
    const exact = (precision: 'minute' | 'second') => [true, false].map(short => formatExactPeriod(from, to, lang, { short, precision }));
    return { id: `${from} ${to}`, texts: [formatPeriod(from, to, lang, { short: true }), formatPeriod(from, to, lang), ...exact('minute'), ...exact('second')] };
  } catch { return null; }
}

/**
 * The names of `sheets`, by tab id. `copies` keeps the number each copy got, so it does not change when its twin closes or moves; the caller
 * holds it as long as the page.
 */
export function tabNames(registry: Registry, sheets: readonly Sheet[], copies: Map<string, number>, { lang, tx, unknown, denied }: Words): Map<string, TabName> {
  const read = sheets.map(sheet => {
    const parts = screensOf(sheet).map(({ menuId }) => {
      const menu = registry.has(menuId) ? registry.menuById(menuId) : null;
      return { menu, title: !menu ? unknown : denied?.canOpen(menuId) === false ? denied.text : tx(menu.label) };
    });
    const title = sheet.name || parts.map(part => part.title).join(' | ');
    return { sheet, parts, title, period: periodOf(registry, sheet, lang, denied) };
  });
  const names = new Map<string, TabName>();
  for (const { sheet, parts, title, period } of read) {
    const twins = read.filter(other => other.title === title);
    const alike = twins.filter(other => other.period?.id === period?.id);
    const key = `${sheet.id} ${title} ${period?.id ?? ''}`;
    let copy = copies.get(key) ?? 1;
    if (alike.length > 1 && !copies.has(key)) {
      const taken = new Set(alike.flatMap(other => copies.get(`${other.sheet.id} ${title} ${period?.id ?? ''}`) ?? []));
      while (taken.has(copy)) copy += 1;
      copies.set(key, copy);
    }
    const number = copy > 1 ? `(${copy})` : null;
    /** No other period of a twin reads the same that way. */
    const tells = (text: string, at: number) => !twins.some(other => other.period?.id !== period?.id && other.period?.texts[at] === text);
    const texts = period?.texts ?? [];
    const full = texts.find((text, at) => at % 2 === 1 && tells(text, at));
    names.set(sheet.id, {
      parts, title, copy: number, twin: alike.length > 1 ? `(${copy})` : null, when: full ?? null, period: twins.length > alike.length ? texts.find(tells) ?? null : null,
      full: [title, number, full && `· ${full}`].filter(Boolean).join(' '),
    });
  }
  return names;
}
