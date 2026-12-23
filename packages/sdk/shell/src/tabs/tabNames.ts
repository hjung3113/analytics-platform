import { formatPeriod, parseQuery } from '@ap/contracts';
import type { Lang, MenuEntry, Registry } from '@ap/kernel';
import type { Sheet } from '../board/boardModel';
import { screensOf } from './liveTabs';

/**
 * `parts`: the menu of each screen, the first one first. A tab is told from another of the same menus by its `period` where the periods differ,
 * else by the number of the `copy`. `full` says both, for a list, a tooltip and an accessible name.
 */
export type TabName = { parts: readonly { menu: MenuEntry | null; title: string }[]; copy: string | null; period: string | null; full: string };
type Words = { lang: Lang; tx: (text: { ko: string; en: string }) => string; unknown: string };

/** The period of a tab's first screen in the words of its query bar, so one period never reads as two (06 §6.3). */
function periodOf(registry: Registry, sheet: Sheet, lang: Lang): { short: string; full: string } | null {
  const [screen] = screensOf(sheet);
  if (!screen || !registry.has(screen.menuId)) return null;
  const { pageKeys, repeatedPageKeys, context } = registry.menuById(screen.menuId);
  if (context.time !== 'apply') return null;
  try {
    const { from, to } = parseQuery(screen.query, pageKeys, { repeated: repeatedPageKeys }).global;
    return from ? { short: formatPeriod(from, to, lang, { short: true }), full: formatPeriod(from, to, lang) } : null;
  } catch { return null; }
}

/**
 * The names of `sheets`, by tab id. `copies` keeps the number each copy got, so it does not change when its twin closes or moves; the caller
 * holds it as long as the page.
 */
export function tabNames(registry: Registry, sheets: readonly Sheet[], copies: Map<string, number>, { lang, tx, unknown }: Words): Map<string, TabName> {
  const read = sheets.map(sheet => {
    const parts = screensOf(sheet).map(({ menuId }) => {
      const menu = registry.has(menuId) ? registry.menuById(menuId) : null;
      return { menu, title: menu ? tx(menu.label) : unknown };
    });
    const title = sheet.name || parts.map(part => part.title).join(' | ');
    return { sheet, parts, title, period: periodOf(registry, sheet, lang) };
  });
  const names = new Map<string, TabName>();
  for (const { sheet, parts, title, period } of read) {
    const twins = read.filter(other => other.title === title);
    const alike = twins.filter(other => other.period?.full === period?.full);
    const key = `${sheet.id} ${title} ${period?.full ?? ''}`;
    let copy = copies.get(key) ?? 1;
    if (alike.length > 1 && !copies.has(key)) {
      const taken = new Set(alike.flatMap(other => copies.get(`${other.sheet.id} ${title} ${period?.full ?? ''}`) ?? []));
      while (taken.has(copy)) copy += 1;
      copies.set(key, copy);
    }
    const number = copy > 1 ? `(${copy})` : null;
    // Two years can hold the same days.
    const shown = twins.some(other => other.period?.short === period?.short && other.period?.full !== period?.full) ? period?.full : period?.short;
    names.set(sheet.id, { parts, copy: number, period: twins.length > alike.length ? shown ?? null : null, full: `${title}${number ? ` ${number}` : ''}${period ? ` · ${period.full}` : ''}` });
  }
  return names;
}
