import { describe, expect, it } from 'vitest';
import { House } from 'lucide-react';
import { contextCapabilities, formatPeriod, groupId, spaceId } from '@ap/contracts';
import { createRegistry } from '@ap/kernel';
import { testSpace } from '@ap/kernel/testing';
import { newSheet, type Sheet } from '../../board/boardModel';
import { shortPlace, tabNames } from '../tabNames';

// What a tab is called (#4748, 07-application-shell §탭 줄): the menu, then its place, its period and a number, as far as they tell it from another.
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: `Menu ${id}` }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'management' as const,
  features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['type', 'motion', 'basis', 'module', 'view'], ...extra,
});
const level = (key: string, more: object = {}) => ({ key, label: { ko: key, en: key }, ...more });
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'plain' })], groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('plain', { primary: true }), entry('time', {
    contextResetKeys: ['type', 'motion', 'basis', 'module'],
    drill: {
      levels: [level('type'), level('motion', { basisKey: 'basis', bases: [{ id: 'day', label: (lang: 'ko' | 'en') => ({ ko: '일별', en: 'By day' })[lang] }] }), level('module', { valueLabel: (value: string) => `${value}호` })],
      viewKeys: ['view'], viewLabel: (page: readonly (readonly [string, string])[], lang: 'ko' | 'en') => page.some(([key]) => key === 'view') ? { ko: '원본', en: 'Source' }[lang] : undefined,
    },
  })],
});
const WEEK = 'from=2026-09-19T00:00:00&to=2026-09-26T00:00:00';
const LONGER = 'from=2026-09-19T00:00:00&to=2026-09-28T00:00:00';
const [PUMP1, VENT1] = ['type=PM&motion=Pump&module=1', 'type=PM&motion=Vent&module=1'];
type At = [menuId: string, page?: string, period?: string];
const tab = (id: string, ...screens: At[]): Sheet => {
  const sheet = newSheet('', new Set());
  return { ...sheet, id, panes: screens.map(([menuId, page = '', period = WEEK], at) => ({ ...sheet.panes[0], id: `${id}${at}`, screen: { menuId, params: {}, query: `?v=1&${period}&${page}` } })) };
};
const named = (sheets: Sheet[], { lang = 'ko' as 'ko' | 'en', canOpen = (_: string): boolean => true, copies = new Map<string, number>(), closed = [] as Sheet[] } = {}) => {
  const names = tabNames(registry, sheets, copies, { lang, tx: text => text[lang], unknown: '없어진 화면', canOpen, closed });
  return sheets.map(({ id }) => { const { parts, copy, full } = names.get(id)!; return [parts.map(part => [part.title, part.place, part.period].filter(Boolean).join(' ')).join(' | ') + (copy ? ` ${copy}` : ''), full]; });
};
const cards = (...args: Parameters<typeof named>) => named(...args).map(([card]) => card);
const fulls = (...args: Parameters<typeof named>) => named(...args).map(([, full]) => full);
const W = '2026-09-19 → 2026-09-25 (7일)';

describe('the name of a tab', () => {
  it('says the last step of a tab past the first one, also with no other tab of its menu', () => {
    expect(named([tab('1', ['time', PUMP1]), tab('2', ['plain'])])).toEqual([['메뉴 time 1호', `메뉴 time · PM › Pump › 1호 · ${W}`], ['메뉴 plain', `메뉴 plain · ${W}`]]);
  });

  it('names the first step on the card only where it tells two tabs apart, and always in the full name', () => {
    expect(named([tab('1', ['time'])])).toEqual([['메뉴 time', `메뉴 time · 전체 · ${W}`]]);
    expect(cards([tab('1', ['time']), tab('2', ['time', PUMP1])])).toEqual(['메뉴 time 전체', '메뉴 time 1호']);
    expect(cards([tab('1', ['time']), tab('2', ['time', '', LONGER])])).toEqual(['메뉴 time 09-19 → 09-25', '메뉴 time 09-19 → 09-27']);
  });

  it('adds the steps before the last one as far as they tell two places apart', () => {
    expect(cards([tab('1', ['time', PUMP1]), tab('2', ['time', VENT1]), tab('3', ['time', 'type=PM&motion=Pump&module=2'])])).toEqual(['메뉴 time Pump › 1호', '메뉴 time Vent › 1호', '메뉴 time 2호']);
    expect(cards([tab('1', ['time', PUMP1]), tab('2', ['time', PUMP1.replace('PM', 'TR')])])).toEqual(['메뉴 time PM › Pump › 1호', '메뉴 time TR › Pump › 1호']);
  });

  it('calls a tab of three screens and more by its first one and the number of the others, and names all of them in full', () => {
    const others = (sheets: Sheet[], lang: 'ko' | 'en' = 'ko') => [...tabNames(registry, sheets, new Map(), { lang, tx: text => text[lang], unknown: '', canOpen: () => true }).values()]
      .map(({ parts, others: more, copy, title }) => [parts.map(part => [part.title, part.place, part.period].filter(Boolean).join(' ')), more, copy, title]);
    const three = tab('1', ['time', PUMP1], ['plain'], ['plain', '', LONGER]);
    expect(others([three])).toEqual([[['메뉴 time 1호'], '외 2개', null, '메뉴 time 외 2개']]);
    expect(others([three], 'en')[0][1]).toBe('+2');
    expect(fulls([three])).toEqual([`메뉴 time · PM › Pump › 1호 · ${W} | 메뉴 plain · ${W} | 메뉴 plain · 2026-09-19 → 2026-09-27 (9일)`]);
    expect(others([tab('1', ['time', PUMP1], ['plain'])])).toEqual([[['메뉴 time 1호', '메뉴 plain'], null, null, '메뉴 time | 메뉴 plain']]);
    // What the card leaves out tells no two cards apart: they get a number.
    expect(others([three, tab('2', ['time', PUMP1], ['time'], ['plain'])]).map(([, , copy]) => copy)).toEqual([null, '(2)']);
    // The first screen's own period does.
    expect(others([three, tab('2', ['time', PUMP1, LONGER], ['plain'], ['plain'])]).map(([first, , copy]) => [first, copy])).toEqual([[['메뉴 time 1호 09-19 → 09-25'], null], [['메뉴 time 1호 09-19 → 09-27'], null]]);
  });

  it('is not told apart on its card from a closed tab, which only a list shows', () => {
    const closed = [tab('2', ['time', VENT1]), tab('3', ['time', PUMP1, LONGER])];
    expect(cards([tab('1', ['time', PUMP1])], { closed })).toEqual(['메뉴 time 1호']);
  });

  it('says the basis and the view of a step in the words of the menu', () => {
    expect(named([tab('1', ['time', 'type=PM&motion=Pump&basis=day']), tab('2', ['time', `${PUMP1}&view=runs`])], { lang: 'en' }).map(([card, full]) => [card, full.split(' · 2026')[0]]))
      .toEqual([['Menu time Pump · By day', 'Menu time · PM › Pump · By day'], ['Menu time Source', 'Menu time · PM › Pump › 1호 › Source']]);
  });

  it('goes from place to period to number', () => {
    const copies = new Map<string, number>();
    const all = [tab('1', ['time', PUMP1]), tab('2', ['time', PUMP1, LONGER]), tab('3', ['time', PUMP1]), tab('4', ['time', VENT1])];
    expect(cards(all, { copies })).toEqual(['메뉴 time Pump › 1호 09-19 → 09-25', '메뉴 time Pump › 1호 09-19 → 09-27', '메뉴 time Pump › 1호 09-19 → 09-25 (2)', '메뉴 time Vent › 1호']);
    expect(fulls(all, { copies })[2]).toBe(`메뉴 time · PM › Pump › 1호 · ${W} (2)`);
    // The number stays with its tab when the first one closes.
    expect(cards(all.slice(2, 3), { copies })).toEqual(['메뉴 time 1호 (2)']);
  });

  it('gives each of two screens its own place and period', () => {
    const [one, two] = [tab('1', ['time', PUMP1], ['time', `${VENT1}`]), tab('2', ['time', PUMP1], ['time', VENT1, LONGER])];
    expect(cards([one])).toEqual(['메뉴 time Pump › 1호 | 메뉴 time Vent › 1호']);
    // Two periods in one tab are both told, also of two places. A screen without a period has none to tell.
    expect(cards([tab('1', ['time', PUMP1], ['time', VENT1, LONGER])])).toEqual(['메뉴 time Pump › 1호 09-19 → 09-25 | 메뉴 time Vent › 1호 09-19 → 09-27']);
    expect(cards([tab('1', ['time', PUMP1], ['plain', '', LONGER])])).toEqual(['메뉴 time 1호 09-19 → 09-25 | 메뉴 plain 09-19 → 09-27']);
    expect(cards([tab('1', ['time', PUMP1], ['gone'])])).toEqual(['메뉴 time 1호 | 없어진 화면']);
    // One of two like screens has no period applied yet: the other says its own.
    expect(cards([tab('1', ['time', PUMP1], ['time', PUMP1, ''])])).toEqual(['메뉴 time 1호 09-19 → 09-25 | 메뉴 time 1호']);
    expect(cards([one, tab('3', ['time', PUMP1, LONGER], ['time', VENT1])])).toEqual(['메뉴 time Pump › 1호 09-19 → 09-25 | 메뉴 time Vent › 1호', '메뉴 time Pump › 1호 09-19 → 09-27 | 메뉴 time Vent › 1호 09-19 → 09-25']);
    expect(named([one, two])[1]).toEqual(['메뉴 time Pump › 1호 09-19 → 09-25 | 메뉴 time Vent › 1호 09-19 → 09-27', `메뉴 time · PM › Pump › 1호 · ${W} | 메뉴 time · PM › Vent › 1호 · 2026-09-19 → 2026-09-27 (9일)`]);
  });

  it('goes on to the period and the number where two long places read the same on a card', () => {
    const long = (middle: string) => `type=${'A'.repeat(24)}${middle}${'B'.repeat(24)}`;
    const [x, y] = [long('X'), long('Y')];
    const cut = `메뉴 time ${'A'.repeat(8)}…${'B'.repeat(11)}`;
    expect(cards([tab('1', ['time', x]), tab('2', ['time', y, LONGER])])).toEqual([`${cut} 09-19 → 09-25`, `${cut} 09-19 → 09-27`]);
    expect(cards([tab('1', ['time', x]), tab('2', ['time', y])])).toEqual([cut, `${cut} (2)`]);
  });

  it('tells the periods of two screens of one tab apart, to the hour in the full name too', () => {
    const [early, late] = ['from=2026-09-19T08:00:00&to=2026-09-19T09:00:00', 'from=2026-09-19T10:00:00&to=2026-09-19T11:00:00'];
    const [[card, full]] = named([tab('1', ['time', PUMP1, early], ['time', PUMP1, late])]);
    for (const [text, start] of [[card, '메뉴 time 1호 '], [full, '메뉴 time · PM › Pump › 1호 · ']]) {
      const [left, right] = text.split(' | ');
      expect([left.startsWith(start), right.startsWith(start), left.includes('08:00'), right.includes('10:00')]).toEqual([true, true, true, true]);
    }
    expect(cards([tab('1', ['time', PUMP1], ['time', PUMP1])])).toEqual(['메뉴 time 1호 | 메뉴 time 1호']);
  });

  it('tells any two periods apart, in the short form where that does it, and shows the seconds where only they differ', () => {
    // Whole days and hours, a leap day, two years and seconds: every pair of them.
    const ends = ['2024-02-27', '2024-02-29', '2024-03-01', '2025-02-27', '2025-03-01'].flatMap(day => ['00:00:00', '00:00:01', '09:00:00'].map(time => `${day}T${time}`));
    const periods = ends.flatMap(from => ends.filter(to => from < to).map(to => ({ from, to })));
    const wrong = periods.flatMap((one, at) => periods.slice(at + 1).flatMap(other => {
      const both = [one, other];
      const read = named(both.map(({ from, to }, id) => tab(String(id), ['plain', '', `from=${from}&to=${to}`])));
      const short = both.map(({ from, to }) => `메뉴 plain ${formatPeriod(from, to, 'ko', { short: true })}`);
      const sameMinutes = one.from.slice(0, 16) === other.from.slice(0, 16) && one.to.slice(0, 16) === other.to.slice(0, 16);
      const right = read[0][0] !== read[1][0] && read[0][1] !== read[1][1] && (sameMinutes
        ? both.every(({ from, to }, id) => (from + to).split('T00:00:00').length === 3 || read[id].every(text => text.includes(from.slice(11)) && text.includes(to.slice(11))))
        : short[0] === short[1] || (read[0][0] === short[0] && read[1][0] === short[1]));
      return right ? [] : [read];
    }));
    expect([periods.length, wrong]).toEqual([105, []]);
  });

  it('looks at every other tab for the same minutes, not at the first one only', () => {
    const periods = ['from=2026-09-20T00:00:00&to=2026-09-22T00:00:00', 'from=2026-09-25T09:00:00&to=2026-09-26T09:00:00', 'from=2026-09-25T09:00:22&to=2026-09-26T09:00:00'];
    expect(named(periods.map((period, id) => tab(String(id), ['plain', '', period])))).toEqual([
      ['메뉴 plain 09-20 → 09-21', '메뉴 plain · 2026-09-20 → 2026-09-21 (2일)'],
      ['메뉴 plain 09-25 09:00:00 ~ 09-26 09:00:00', '메뉴 plain · 2026-09-25 09:00:00 ~ 2026-09-26 09:00:00'],
      ['메뉴 plain 09-25 09:00:22 ~ 09-26 09:00:00', '메뉴 plain · 2026-09-25 09:00:22 ~ 2026-09-26 09:00:00'],
    ]);
  });

  it('numbers the open tabs among themselves, and a closed one after them', () => {
    const copies = new Map<string, number>();
    const [one, two, three, vent] = [...['1', '2', '3'].map(id => tab(id, ['time', PUMP1])), tab('4', ['time', VENT1])];
    expect(cards([two], { copies, closed: [one] })).toEqual(['메뉴 time 1호']);
    expect(cards([three], { copies, closed: [two, one, vent] })).toEqual(['메뉴 time 1호']);
    const names = tabNames(registry, [three], copies, { lang: 'ko', tx: text => text.ko, unknown: '', canOpen: () => true, closed: [two, one, vent] });
    expect(['3', '2', '1', '4'].map(id => names.get(id)!.full.split('일)')[1])).toEqual(['', ' (2)', ' (3)', '']);
  });

  it('leaves the number with its tab over a move and a change of language, and gives no number twice', () => {
    const copies = new Map<string, number>();
    const [one, two, three] = ['1', '2', '3'].map(id => tab(id, ['time', `${PUMP1}&view=runs`]));
    expect(cards([one, two], { copies })).toEqual(['메뉴 time 원본', '메뉴 time 원본 (2)']);
    expect(cards([two, one], { copies, lang: 'en' })).toEqual(['Menu time Source (2)', 'Menu time Source']);
    // The second one goes elsewhere or closes, a third takes its number, and the second comes back: the one that stayed keeps the number.
    cards([one, three], { copies });
    for (let time = 0; time < 2; time += 1) expect(cards([one, two, three], { copies })).toEqual(['메뉴 time 원본', '메뉴 time 원본 (3)', '메뉴 time 원본 (2)']);
    // The same where the one that stayed is the one that had the number first.
    const again = new Map<string, number>();
    for (const row of [[one, two], [one, three], [one, two]]) cards(row, { copies: again });
    expect(cards([one, three, two], { copies: again })).toEqual(['메뉴 time 원본', '메뉴 time 원본 (3)', '메뉴 time 원본 (2)']);
  });

  it.each([['a menu without steps', 'plain', PUMP1, true], ['a path with a gap', 'time', 'type=PM&module=1', true], ['a menu the person may not open', 'time', PUMP1, false]])('tells no place of %s', (_, menuId, page, may) => {
    const [[card, full]] = named([tab('1', [menuId, page]), tab('2', ['plain'])], { canOpen: id => may || id !== menuId });
    expect([card, full]).toEqual([`메뉴 ${menuId}`, may ? `메뉴 ${menuId} · ${W}` : `메뉴 ${menuId}`]);
  });
});

describe('a long place on a card', () => {
  const NEAR = ['EQUIPMENT-GROUP-NORTH-LINE-01', 'EQUIPMENT-GROUP-NORTH-LINE-02'];
  const MIDDLE = ['CHAMBER-NORTH-01-EXTENDED-MEASUREMENT', 'CHAMBER-NORTH-02-EXTENDED-MEASUREMENT', 'CHAMBER-NORTH-01-EXTENDED-CALIBRATION'];
  it('leaves out one stretch only, so its start and its end stay with what tells it from the others', () => {
    expect(shortPlace('Pump', [])).toBe('Pump');
    expect(MIDDLE.slice(0, 2).map((one, at) => shortPlace(one, [MIDDLE[1 - at]]))).toEqual(['CHAMBER-NORTH-01…ENT', 'CHAMBER-NORTH-02…ENT']);
    for (const all of [NEAR, MIDDLE]) {
      const short = all.map(one => shortPlace(one, all.filter(other => other !== one)));
      expect(new Set(short).size).toBe(all.length);
      short.forEach((text, at) => {
        const [start, end, ...more] = text.split('…');
        expect(more).toEqual([]);
        expect(start.length).toBeGreaterThanOrEqual(4);
        expect(end.length).toBeGreaterThanOrEqual(3);
        expect([all[at].startsWith(start), all[at].endsWith(end), text.length <= 24]).toEqual([true, true, true]);
      });
    }
  });
});
