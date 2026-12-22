/**
 * What a user of an analysis menu can do, as data (#4493). `runAbilities.ts` runs the list on any subject.
 *
 * Each ability has three phases. `prepare` reaches the place and proves it is loaded and working; a failure there is always red.
 * It returns `offered`, the one question whose «no» is a gap, and `result`, which passes only on the marks, rows or file the user came
 * for. Expected values come from `Subject.truth`, never from the screen. What differs between menus is in `Names`; what the data lacks
 * is in `Subject.data`. Domain meaning (judgement against a limit, recipe text) is left out: it stays in the menu.
 *
 * jsdom has no layout, so three things stay unproven here: real pointer gestures (a mark is pressed through the event the chart engine
 * reports), layout, and whether something shown is also visible.
 */
import { expect } from 'vitest';
import { download, hasRead, readsSoFar, replace, until, type MountOptions } from './test-support';
import type { DataNeed, Subject } from './subject';
import { BUTTONS, plainRows, type Screen } from './screen';

export type Run = {
  subject: Subject;
  names: Subject['names'];
  truth: Subject['truth'];
  screen: Screen;
  /** Opens an address of the subject's menu, in place of the one that is open. */
  open: (search: string, options?: MountOptions) => Promise<void>;
};
/** «no», or the ability that has to come first because it is the only way there. */
export type Offer = boolean | { blockedBy: string };
export type Phases = {
  offered: () => Offer | Promise<Offer>;
  result: () => Promise<void>;
  /** For data that lacks a need: the control is there, does nothing and says why. */
  off?: () => Promise<void>;
};
export type Ability = {
  id: string;
  /** What the user does. */
  does: string;
  /** What the user then sees. */
  sees: string;
  needs: readonly DataNeed[];
  prepare: (run: Run) => Promise<Phases>;
};

const always = () => true;
/** What a subject has to name once it offers an ability it did not offer before. */
function named<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`the subject offers this now, so it has to name ${what}`);
  return value;
}
/** Opens an address and proves its tables and marks. */
async function openShown({ open, screen, truth }: Run, at: string) {
  await open(at);
  await screen.shows(truth.facts(at));
}
/** Picks a mark and proves that the other panels followed it. */
async function pick(run: Run) {
  const { screen, names: { mark }, truth } = run;
  await openShown(run, mark.at);
  await screen.openChart(mark);
  await screen.leadsTo(truth.facts(mark.at, { mark: mark.value }), () => screen.pointAt(mark));
}
const PERIOD = /([?&]?)from=[^&]*&to=[^&]*/;
const midnight = (day: string, plus = 0) => `${new Date(Date.parse(`${day}T00:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10)}T00:00:00`;
const ADD_PANEL = '[data-panel-add]';
/** The picker that makes a chart from the declared measures and breakdowns, on the page or behind «add a panel». */
async function findChartMaker(screen: Screen): Promise<Offer> {
  if (screen.find(BUTTONS, '종류로 만들기')) return true;
  const add = document.querySelector<HTMLElement>(ADD_PANEL);
  if (!add) return { blockedBy: 'add-panel' };
  await screen.click(add);
  return screen.find(BUTTONS, '종류로 만들기') !== undefined;
}
/** Makes the chart the subject names and proves its marks. Returns the new panel's title. */
async function makeChart({ screen, names, truth }: Run, kind: 'bar' | 'line') {
  const { measure, breakdown } = named(names.make, 'a measure and a breakdown');
  const made = named(truth.made, 'the marks of a made chart');
  const before = screen.panels;
  await screen.press('종류로 만들기');
  for (const choice of [kind === 'bar' ? '막대' : '선', measure, breakdown]) await screen.click(screen.get('[role="radio"]', choice));
  const since = screen.drawings;
  await screen.press('더하기');
  await screen.draws(made(names.mark.at, kind), since);
  const added = screen.panels.filter(id => !before.includes(id));
  expect(added).toHaveLength(1);
  await screen.alive(added[0] ?? '');
  return `${measure} · ${breakdown}`;
}
/** Opens the saved view from an address with other conditions. Its period, drill and chart must come back. */
async function openSavedView(run: Run) {
  const { screen, names: { view, mark, range }, truth, open } = run;
  const days = range.days[0];
  const state = view.select === 'mark' ? { mark: mark.value } : { days: days.dates };
  await openShown(run, view.at);
  if (view.select === 'mark') await screen.openChart(mark);
  await screen.leadsTo(truth.facts(view.at, state), () => view.select === 'mark' ? screen.pointAt(mark) : screen.selectDays(range.panel, days.at));
  const saved = { path: screen.path, from: screen.address.get('from'), to: screen.address.get('to') };
  await screen.openConditions();
  await screen.press('저장');
  await screen.choose('새 뷰로 저장');
  await screen.user.type(screen.get('input', '뷰 이름', screen.layer()), 'view-1');
  await screen.press(/^저장/, screen.layer());
  await open(view.elsewhere);
  await screen.shows(truth.facts(view.elsewhere));
  expect(screen.path).not.toEqual(saved.path);
  expect(screen.address.get('from')).not.toBe(saved.from);
  await screen.openConditions();
  await screen.press(/^저장된 뷰/);
  const since = screen.drawings;
  await screen.click(await until('the saved view', () => screen.get(`${BUTTONS},[role="menuitem"],[role="option"],a`, /^view-1/)));
  await until('the saved conditions', () => expect({ path: screen.path, from: screen.address.get('from'), to: screen.address.get('to') }).toEqual(saved));
  await screen.draws(truth.facts(view.at).marks, since);
  return { whole: truth.facts(view.at), selected: truth.facts(view.at, state) };
}

export const ABILITIES: readonly Ability[] = [
  {
    id: 'ask-first', needs: [],
    does: 'Opens the menu without the condition it requires.',
    sees: 'Which condition is missing. Nothing is read or drawn.',
    async prepare(run) {
      const { screen, names, open } = run;
      await openShown(run, names.main.at);
      expect(readsSoFar()).toContain(names.main.endpoint);
      await open(names.unasked.at);
      return { offered: always, result: async () => {
        await until('the missing condition', () => expect(screen.page).toContain(names.unasked.asks));
        expect(readsSoFar()).toEqual([]);
        expect(screen.charts).toBe(0);
        expect(screen.tables(document)).toEqual([]);
      } };
    },
  },
  {
    id: 'apply-conditions', needs: ['time'],
    does: 'Changes the period, then applies it.',
    sees: 'The result keeps the old period until «적용», then shows the new one.',
    async prepare(run) {
      const { screen, names: { main, period: { at, stays, days: [first, last] } }, truth } = run;
      await openShown(run, at);
      const [from, to] = [midnight(first), midnight(last, 1)];
      return { offered: always, result: async () => {
        await screen.openConditions();
        await screen.setDate('시작일', first);
        await screen.setDate('종료일 (포함)', last);
        await until('the waiting change', () => expect(screen.layer().textContent).toContain('미적용 변경'));
        expect(screen.address.get('from')).toBe(new URLSearchParams(at).get('from'));
        await screen.shows(truth.facts(at));
        // The averages of some mock data are the same in every period, so the read has to name the new one as well.
        expect(hasRead(main.endpoint, from, to)).toBe(false);
        await screen.leadsTo(truth.facts(stays.replace(PERIOD, `$1from=${from}&to=${to}`)), () => screen.apply());
        expect([screen.address.get('from'), screen.address.get('to')]).toEqual([from, to]);
        expect(hasRead(main.endpoint, from, to)).toBe(true);
      } };
    },
  },
  {
    id: 'include-exclude', needs: ['checkable-values'],
    does: 'Unchecks one value, then checks it again.',
    sees: 'Its marks and rows go away and the others stay, then it comes back.',
    async prepare(run) {
      const { screen, names: { check }, truth } = run;
      await openShown(run, check.at);
      const toggle = async () => {
        if (check.opens && !screen.find('[role="checkbox"]', check.value)) await screen.press(check.opens);
        await screen.click(await until(`check ${check.value}`, () => screen.get('[role="checkbox"]', check.value)));
        if (check.opens) await screen.press('적용', screen.layer());
      };
      return { offered: always, result: async () => {
        await screen.leadsTo(truth.facts(check.at, { without: check.value }), toggle);
        await screen.leadsTo(truth.facts(check.at), toggle);
      } };
    },
  },
  {
    id: 'bad-address-value', needs: ['checkable-values'],
    does: 'Opens a link that holds a value the data does not have, and removes that value.',
    sees: 'Which value cannot be used, then the results without it.',
    async prepare(run) {
      const { screen, names: { badValue }, truth, open } = run;
      await open(badValue.at);
      screen.lacks(truth.facts(badValue.clean));
      if (badValue.opens) await screen.press(badValue.opens);
      const editor = () => badValue.opens ? screen.layer() : document;
      return {
        offered: () => screen.find(BUTTONS, badValue.removes, editor()) !== undefined,
        result: async () => {
          const text = () => badValue.opens ? screen.layer().textContent : screen.page;
          expect(text()).toContain(badValue.value);
          const since = screen.drawings;
          await screen.press(badValue.removes, editor());
          if (badValue.opens) await screen.press('적용', screen.layer());
          await screen.shows(truth.facts(badValue.clean), since);
          expect(screen.page).not.toContain(badValue.value);
          expect(window.location.search).not.toContain(badValue.value);
        },
      };
    },
  },
  {
    id: 'bad-address-notice', needs: ['checkable-values'],
    does: 'Opens a link that holds a value the data does not have, and does nothing else.',
    sees: 'On the page itself, which value cannot be used.',
    async prepare(run) {
      const { screen, names: { badValue }, truth, open } = run;
      await open(badValue.at);
      screen.lacks(truth.facts(badValue.clean));
      // Naming the value as one more condition is not enough. The page has to say that it cannot be used.
      return { offered: () => /쓸 수 없/.test(screen.page), result: async () => { expect(screen.page).toMatch(new RegExp(`쓸 수 없는 값.*${badValue.value}`)); } };
    },
  },
  {
    id: 'pick-narrows', needs: ['row-identity'],
    does: 'Clicks a mark, clears the selection, then clicks another mark.',
    sees: 'The other panels hold that mark only, and the selection is named.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await openShown(run, mark.at);
      await screen.openChart(mark);
      const pickAndName = async (which: { value: string; index: number }) => {
        expect(screen.selected).not.toContain(which.value);
        await screen.leadsTo(truth.facts(mark.at, { mark: which.value }), () => screen.pointAt(mark, which));
        expect(screen.selected).toContain(which.value);
      };
      return { offered: always, result: async () => {
        await pickAndName(mark);
        await screen.leadsTo(truth.facts(mark.at), () => screen.press('지우기', screen.next));
        await pickAndName(mark.other);
      } };
    },
  },
  {
    id: 'pick-by-keyboard', needs: ['row-identity'],
    does: 'Picks a mark without a pointer.',
    sees: 'The same selection as a click.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await openShown(run, mark.at);
      await screen.openChart(mark);
      await screen.pressOn(mark.panel, /더보기$/);
      const list = () => screen.get('select', '차트 지점 선택') as HTMLSelectElement;
      return { offered: () => screen.find('select', '차트 지점 선택') !== undefined, result: () => screen.leadsTo(truth.facts(mark.at, { mark: mark.value }), async () => {
        await screen.tabTo(list);
        const option = [...list().options].find(item => item.text.startsWith(mark.value));
        if (!option) throw new Error(`the list has no ${mark.value}`);
        // jsdom has no arrow keys on a list, so the value is set. Reaching the list and the button is by Tab, choosing by Enter.
        await screen.user.selectOptions(list(), option);
        await screen.tabTo(() => screen.get(BUTTONS, '이 지점만 선택'));
        await screen.user.keyboard('{Enter}');
      }) };
    },
  },
  {
    id: 'range-narrows', needs: ['time'],
    does: 'Selects days on a time chart, then other days.',
    sees: 'The other panels count those days only, and the range is named.',
    async prepare(run) {
      const { screen, names: { range }, truth } = run;
      await openShown(run, range.at);
      return { offered: always, result: async () => {
        for (const days of range.days) {
          await screen.leadsTo(truth.facts(range.at, { days: days.dates }), () => screen.selectDays(range.panel, days.at));
          for (const day of days.dates) expect(screen.selected).toContain(day.slice(5));
        }
      } };
    },
  },
  {
    id: 'range-average', needs: ['time', 'ratio-parts'],
    does: 'Reads an average over selected days.',
    sees: 'The total of the parts divided by the total count, not the average of daily averages.',
    async prepare(run) {
      const { screen, names: { range, ratio }, truth } = run;
      const [first, second] = range.days;
      const days = [first.dates[0], second.dates[1]] as const;
      const facts = truth.facts(range.at, { days });
      // Fewer days first, so the whole range is a change. This proves that the range surface works on every subject.
      await openShown(run, range.at);
      await screen.leadsTo(truth.facts(range.at, { days: first.dates }), () => screen.selectDays(range.panel, first.at));
      const reason = () => /분자|분모|평균을 낼 수 없/.test(screen.page);
      return {
        offered: () => ratio !== undefined || reason(),
        result: async () => {
          const { panel } = named(ratio, 'the panel with the average');
          // The days have different counts, so an average of averages would show other numbers.
          expect(plainRows(facts.tables[panel] ?? [])).not.toEqual(plainRows(named(truth.averageOfAverages, 'the wrong average')(range.at, days)));
          await screen.leadsTo(facts, () => screen.selectDays(range.panel, [first.at[0], second.at[1]]));
        },
        off: async () => expect(reason()).toBe(true),
      };
    },
  },
  {
    id: 'split-and-return', needs: [],
    does: 'Picks a mark, chooses «나누기», then goes back.',
    sees: 'The parts of that mark with the old selection gone, then the step before as it was.',
    async prepare(run) {
      const { screen, names: { drill }, truth } = run;
      await openShown(run, drill.at);
      const before = screen.path;
      await screen.pointAt(drill);
      return { offered: () => screen.find(BUTTONS, '나누기', screen.next) !== undefined, result: async () => {
        await screen.leadsTo(truth.facts(`${drill.at}&${drill.basis.keys}`), async () => { await screen.press('나누기', screen.next); await screen.choose(drill.basis.choice); });
        expect(screen.path).toEqual([...before, drill.basis.path]);
        expect(screen.hasNext).toBe(false);
        // Back is one step, so the mark is still picked.
        await screen.leadsTo(truth.facts(drill.at, { mark: drill.value }), () => screen.back());
        expect(screen.path).toEqual(before);
      } };
    },
  },
  {
    id: 'split-by-other-basis', needs: ['two-bases'],
    does: 'Picks a mark and splits it by another basis.',
    sees: 'The parts of the mark by that basis, named on the path bar.',
    async prepare(run) {
      const { screen, names: { drill }, truth } = run;
      await openShown(run, drill.at);
      const before = screen.path;
      await screen.pointAt(drill);
      await screen.press('나누기', screen.next);
      expect(screen.offersChoice(drill.basis.choice)).toBe(true);
      return { offered: () => screen.offersChoice(drill.other.choice), result: async () => {
        await screen.leadsTo(truth.facts(`${drill.at}&${drill.other.keys}`), () => screen.choose(drill.other.choice));
        expect(screen.path).toEqual([...before, drill.other.path]);
      } };
    },
  },
  {
    id: 'split-by-double-click', needs: [],
    does: 'Double-clicks a mark.',
    sees: 'The parts of that mark, without a menu in between.',
    async prepare(run) {
      const { screen, names: { drill }, truth } = run;
      await openShown(run, drill.at);
      const before = screen.path;
      // The same mark can be split from the menu, so only the gesture is in question.
      await screen.pointAt(drill);
      await screen.press('나누기', screen.next);
      expect(screen.offersChoice(drill.basis.choice)).toBe(true);
      await openShown(run, drill.at);
      const layers = document.querySelectorAll('[role="menu"],[role="dialog"]').length;
      const double = screen.chart(drill.panel, 'dblclick') ? () => screen.pointAt(drill, drill, 'dblclick') : () => Promise.resolve();
      return {
        offered: async () => {
          await screen.alive(drill.panel);
          await double();
          return screen.path.length !== before.length || document.querySelectorAll('[role="menu"],[role="dialog"]').length !== layers;
        },
        result: async () => {
          await screen.shows(truth.facts(`${drill.at}&${drill.basis.keys}`));
          expect(screen.path).toEqual([...before, drill.basis.path]);
        },
      };
    },
  },
  {
    id: 'source-rows', needs: ['row-identity'],
    does: 'Picks a mark and asks for its source rows.',
    sees: 'A table of exactly the rows behind that mark.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await pick(run);
      return { offered: () => screen.find(BUTTONS, '원본 행', screen.next) !== undefined, result: async () => {
        expect(screen.find('[role="dialog"]', /원본 행/)).toBeUndefined();
        await screen.press('원본 행', screen.next);
        await screen.showsRowsIn('the source rows', () => screen.layer(), truth.sources(mark.at, mark.value));
      } };
    },
  },
  {
    id: 'compare-peers', needs: ['row-identity'],
    does: 'Picks a mark and compares it with others of its kind.',
    sees: 'The runs of the picked one beside the runs of the others.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await pick(run);
      return { offered: () => screen.find(BUTTONS, /비교$/, screen.next) !== undefined, result: async () => {
        const { picked, others } = named(truth.peers, 'the runs to compare')(mark.at, mark.value);
        const since = screen.drawings;
        await screen.press(/비교$/, screen.next);
        await until('the two groups', () => expect(screen.scatters(since)).toContainEqual([picked, others]));
      } };
    },
  },
  {
    id: 'hold-selection', needs: ['row-identity'],
    does: 'Opens a table held on the current selection, then clears it and picks another mark.',
    sees: 'The held table keeps the first selection while the others move on.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await pick(run);
      const before = screen.panels;
      const hold = /붙잡기$/;
      return {
        offered: async () => {
          const add = screen.find(BUTTONS, '새 패널', screen.next);
          if (add) await screen.click(add);
          return screen.offersChoice(hold);
        },
        result: async () => {
          await screen.choose(hold);
          const held = await until('the held panel', () => { const [id] = screen.panels.filter(panel => !before.includes(panel)); if (!id) throw new Error('no new panel'); return id; });
          const rows = named(truth.panelRows, 'the rows of the held panel')(mark.at, mark.value);
          const { head } = truth.file(mark.at);
          await screen.showsRows(held, rows, head);
          await screen.leadsTo(truth.facts(mark.at), () => screen.press('지우기', screen.next));
          await screen.leadsTo(truth.facts(mark.at, { mark: mark.other.value }), () => screen.pointAt(mark, mark.other));
          await screen.showsRows(held, rows, head);
        },
      };
    },
  },
  {
    id: 'row-detail', needs: ['row-identity'],
    does: 'Opens one row of a table, then the address it gives.',
    sees: 'The detail of that row, both times.',
    async prepare(run) {
      const { screen, names: { rows }, truth, open } = run;
      await openShown(run, rows.at);
      const row = await until(`row ${rows.row}`, () => {
        const found = [...screen.panel(rows.panel).querySelectorAll<HTMLElement>('tr,[role="row"]')].find(item => item.textContent?.includes(rows.row));
        if (!found) throw new Error('not in the table');
        return found;
      });
      // Any control of the row itself, other than its check.
      const opener = row.querySelector<HTMLElement>('button:not([role="checkbox"]),a');
      return { offered: () => opener !== null, result: async () => {
        const detail = named(truth.detail, 'the detail of a row')(rows.at, rows.row);
        const says = () => until('the detail', () => { for (const text of [rows.row, ...detail]) expect(screen.layer().textContent?.replaceAll(' ', '')).toContain(text); });
        expect(document.querySelector('[role="dialog"]')?.textContent ?? '').not.toContain(rows.row);
        if (opener) await screen.click(opener);
        await says();
        await open(window.location.search.slice(1));
        await says();
      } };
    },
  },
  {
    id: 'sort-table', needs: [],
    does: 'Clicks a column head twice.',
    sees: 'Every row in order of that column, then in the opposite order.',
    async prepare(run) {
      const { screen, names: { table }, truth } = run;
      await openShown(run, table.at);
      const { head, rows } = truth.file(table.at);
      const [id, by] = [head.indexOf(table.id), head.indexOf(table.column)];
      const known = plainRows(rows).map(row => [row[id] ?? '', row[by] ?? ''] as const);
      const pairs = () => {
        const { headers, rows: cells } = screen.table(screen.panel(table.panel));
        return plainRows(cells).map(row => [row[headers.indexOf(table.id)] ?? '', row[headers.indexOf(table.column)] ?? ''] as const);
      };
      // A cell without a digit is a state such as «not measured». It comes last in either order.
      const order = (direction: string) => known.map(([, value]) => value).sort((a, b) => {
        const [first, second] = [/\d/.test(a), /\d/.test(b)];
        if (!first || !second) return Number(second) - Number(first);
        const up = Number.isNaN(Number(a)) ? (a < b ? -1 : a > b ? 1 : 0) : Number(a) - Number(b);
        return direction === 'ascending' ? up : -up;
      });
      await until('the unsorted table', () => expect(pairs().map(([name]) => name)).toEqual(known.slice(0, pairs().length).map(([name]) => name)));
      return { offered: () => screen.find(BUTTONS, table.column, screen.panel(table.panel)) !== undefined, result: async () => {
        const seen: string[] = [];
        for (let turn = 0; turn < 2; turn++) {
          await screen.press(table.column, screen.panel(table.panel));
          const direction = await until('the sorted column', () => {
            const said = screen.get('[role="columnheader"],th', table.column, screen.panel(table.panel)).getAttribute('aria-sort') ?? '';
            expect(said).toMatch(/^(a|de)scending$/);
            expect(seen).not.toContain(said);
            expect(pairs().map(([, value]) => value)).toEqual(order(said).slice(0, pairs().length));
            for (const pair of pairs()) expect(known).toContainEqual(pair);
            expect(pairs().length).toBeGreaterThan(1);
            return said;
          });
          seen.push(direction);
        }
      } };
    },
  },
  {
    id: 'export-csv', needs: [],
    does: 'Exports a table as CSV.',
    sees: 'A file with every row of the table, the ones not rendered too.',
    async prepare(run) {
      const { screen, names: { table }, truth } = run;
      await openShown(run, table.at);
      await screen.press('내보내기', screen.panel(table.panel));
      return { offered: () => screen.offersChoice(/CSV로 내보내기$/), result: async () => {
        const { head, rows } = truth.file(table.at);
        const file = await download(() => screen.choose(/CSV로 내보내기$/));
        expect(file.name).toMatch(/\.csv$/);
        const [headers = [], ...lines] = file.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => line.split(','));
        const at = head.map(name => headers.indexOf(name));
        expect(at).not.toContain(-1);
        expect(plainRows(lines.map(line => at.map(index => line[index] ?? '')))).toEqual(plainRows(rows));
      } };
    },
  },
  {
    id: 'chart-as-table', needs: [],
    does: 'Switches a chart to its table.',
    sees: 'Every drawn value as a row.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await openShown(run, mark.at);
      await screen.openChart(mark);
      await screen.alive(mark.panel);
      expect(screen.tables(screen.panel(mark.panel))).toEqual([]);
      return { offered: () => screen.buttonOf(mark.panel, '표로 보기') !== undefined, result: async () => {
        await screen.pressOn(mark.panel, '표로 보기');
        await screen.showsRows(mark.panel, truth.chartRows(mark.at));
      } };
    },
  },
  {
    id: 'add-panel', needs: [],
    does: 'Adds one of the menu\'s other panels.',
    sees: 'That panel with its rows, beside the ones already open.',
    async prepare(run) {
      const { screen, names, truth } = run;
      await openShown(run, names.mark.at);
      const before = screen.panels;
      return { offered: () => document.querySelector(ADD_PANEL) !== null, result: async () => {
        const { title, panel } = named(names.add, 'a panel to add');
        expect(before).not.toContain(panel);
        await screen.click(await until('the add button', () => { const add = document.querySelector<HTMLElement>(ADD_PANEL); if (!add) throw new Error('gone'); return add; }));
        await screen.choose(title);
        await screen.showsRows(panel, named(truth.panelRows, 'the rows of the added panel')(names.mark.at), truth.file(names.mark.at).head);
        expect(screen.panels.sort()).toEqual([...before, panel].sort());
        expect(screen.find('[role="tab"]', title)).toBeDefined();
      } };
    },
  },
  {
    id: 'make-chart', needs: ['row-identity'],
    does: 'Makes a chart by choosing a kind, a measure and a breakdown.',
    sees: 'A new panel drawing that measure by that breakdown.',
    async prepare(run) {
      const { screen, names } = run;
      await openShown(run, names.mark.at);
      return { offered: () => findChartMaker(screen), result: async () => { expect(screen.find('[role="tab"]', await makeChart(run, 'bar'))).toBeDefined(); } };
    },
  },
  {
    id: 'stack-parts', needs: ['additive-measure', 'time'],
    does: 'Stacks the parts of a measure.',
    sees: 'Bars or areas that add up to the total.',
    async prepare(run) {
      const { screen, names } = run;
      await openShown(run, names.mark.at);
      return {
        offered: () => findChartMaker(screen),
        result: () => Promise.reject(new Error('the first subject that can stack: prove here that the drawn parts share a stack and add up to the total')),
        off: async () => {
          const title = await makeChart(run, 'line');
          await screen.press(`${title} 동작`);
          await screen.choose('패널 설정');
          const stack = () => screen.get('[role="radio"]', '쌓기');
          const since = screen.drawings;
          await screen.click(await until('the stack choice', stack));
          expect(stack().getAttribute('aria-checked')).toBe('false');
          expect(screen.layer().textContent).toContain('더할 수 없는 지표라 쌓을 수 없습니다');
          expect(screen.drawings).toBe(since);
        },
      };
    },
  },
  {
    id: 'panel-options', needs: [],
    does: 'Chooses how the panels show their marks: the order.',
    sees: 'The same marks in the chosen order.',
    async prepare(run) {
      const { screen, names, truth } = run;
      await openShown(run, names.order?.at ?? names.main.at);
      return { offered: () => screen.find(BUTTONS, '보기') !== undefined, result: async () => {
        const { at, choice } = named(names.order, 'an order to choose');
        const marks = named(truth.ordered, 'the marks in that order')(at);
        await screen.leadsTo({ ...truth.facts(at), marks }, async () => { await screen.press('보기'); await screen.choose(choice); });
      } };
    },
  },
  {
    id: 'explain-panel', needs: [],
    does: 'Asks how a panel was made.',
    sees: 'By name, every source and the conditions that panel is declared to read.',
    async prepare(run) {
      const { screen, names: { explain }, subject } = run;
      await openShown(run, explain.at);
      await screen.press(`${explain.title} 동작`);
      expect(screen.layer().getAttribute('role')).toBe('menu');
      return { offered: () => screen.offersChoice('이 패널 만든 방법'), result: async () => {
        const panel = subject.declarations.menus.find(menu => menu.id === subject.menuId)?.panels?.find(item => item.id === explain.panel);
        const sources = (panel?.endpoints ?? []).map(endpoint => endpoint.id);
        expect(sources).not.toHaveLength(0);
        await screen.choose('이 패널 만든 방법');
        await until('the explanation', () => expect(screen.panel(explain.panel).textContent).toContain(`← ${sources.join(', ')}Scope · 기간`));
      } };
    },
  },
  {
    id: 'arrange-panels', needs: [],
    does: 'Moves a panel into another group, then asks for the default layout.',
    sees: 'That panel in that group and every other one in place, then the first arrangement.',
    async prepare(run) {
      const { screen, names: { arrange } } = run;
      await openShown(run, arrange.at);
      const before = screen.groups;
      const target = before.find(group => group.split(' + ').includes(arrange.to));
      expect(before).toContain(arrange.title);
      await screen.press(`${arrange.title} 동작`);
      const move = `${arrange.to} 묶음으로 옮기기`;
      return { offered: () => screen.offersChoice(/묶음으로 옮기기$/), result: async () => {
        await screen.choose(move);
        const joined = [...(target?.split(' + ') ?? []), arrange.title].sort().join(' + ');
        await until('the moved panel', () => expect(screen.groups).toEqual([...before.filter(group => group !== arrange.title && group !== target), joined].sort()));
        await screen.press('배치');
        await screen.choose('기본 배치');
        await until('the default layout', () => expect(screen.groups).toEqual(before));
      } };
    },
  },
  {
    id: 'share-link', needs: ['row-identity'],
    does: 'Copies the link to a screen with a selection and opens it in a new tab.',
    sees: 'The same selection and the same rows.',
    async prepare(run) {
      const { screen, names: { mark }, truth, open } = run;
      await pick(run);
      // The clipboard asks for a secure page, and jsdom is not one.
      replace(window, 'isSecureContext', true);
      await screen.press('조회 조건 동작');
      return { offered: () => screen.offersChoice('현재 조건 공유'), result: async () => {
        await screen.choose('현재 조건 공유');
        const link = new URL(await until('the copied link', () => navigator.clipboard.readText()));
        expect(link.pathname).toBe(window.location.pathname);
        // Another person's browser holds nothing of this one.
        sessionStorage.clear();
        await open(link.search.slice(1));
        await screen.shows(truth.facts(mark.at, { mark: mark.value }));
        expect(screen.selected).toContain(mark.value);
        await screen.openChart(mark);
        await screen.leadsTo(truth.facts(mark.at), () => screen.press('지우기', screen.next));
      } };
    },
  },
  {
    id: 'saved-view', needs: ['row-identity'],
    does: 'Saves the screen as a view and opens it from a screen with other conditions.',
    sees: 'The period, the step and the chart as they were.',
    prepare: run => Promise.resolve({ offered: always, result: async () => { await openSavedView(run); } }),
  },
  {
    id: 'saved-view-selection', needs: ['row-identity'],
    does: 'Opens a view that was saved with a selection.',
    sees: 'The selection as it was, too.',
    async prepare(run) {
      const { screen } = run;
      const { whole, selected } = await openSavedView(run);
      const restored = screen.selected !== '';
      // Without the selection the view is whole, so nothing else is missing.
      if (!restored) await screen.shows(whole);
      return { offered: () => restored, result: () => screen.shows(selected) };
    },
  },
  {
    id: 'data-trust', needs: [],
    does: 'Asks how far the data can be trusted.',
    sees: 'When it was updated, how much is covered and where it came from.',
    async prepare(run) {
      const { screen, names: { trust } } = run;
      await openShown(run, trust.at);
      if (trust.opens) await screen.press(trust.opens);
      return { offered: () => screen.find(BUTTONS, /^데이터 신뢰/) !== undefined, result: async () => {
        await screen.press(/^데이터 신뢰/);
        await until('the trust detail', () => { for (const [label, value] of Object.entries(trust.says)) expect(screen.layer().textContent?.replaceAll(' ', '')).toContain(`${label}${value}`.replaceAll(' ', '')); });
      } };
    },
  },
  {
    id: 'why-no-result', needs: [],
    does: 'Reads a panel that has no result.',
    sees: 'In that panel, whether there was nothing to show or the conditions were too wide.',
    async prepare(run) {
      const { screen, names: { main }, open } = run;
      await openShown(run, main.at);
      await screen.alive(main.panel);
      const [none, tooWide] = [/0건/, /조회 과대|범위가 너무 큽니다/];
      return { offered: always, result: async () => {
        for (const [outcome, says, not] of [['empty', none, tooWide], ['too_large', tooWide, none]] as const) {
          await open(main.at, { endpointOutcomes: new Map([[main.endpoint, outcome]]) });
          await until(`why ${main.panel} is empty`, () => expect(screen.panel(main.panel).textContent).toMatch(says));
          expect(screen.panel(main.panel).textContent).not.toMatch(not);
          expect(screen.chart(main.panel)).toBeUndefined();
        }
      } };
    },
  },
  {
    id: 'no-permission', needs: [],
    does: 'Opens a link to a menu they may not use.',
    sees: 'That permission is missing. No data is read or shown.',
    async prepare(run) {
      const { screen, names: { main }, open, subject } = run;
      await openShown(run, main.at);
      expect(screen.page).not.toContain('권한이 없습니다');
      await open(main.at, { withoutPermission: true });
      return { offered: always, result: async () => {
        await until('the missing permission', () => expect(screen.page).toContain('이 메뉴에 대한 권한이 없습니다'));
        expect(readsSoFar().filter(id => subject.endpoints.some(({ spec }) => spec.id === id && spec.menuId === subject.menuId))).toEqual([]);
        expect(screen.panels).toEqual([]);
        expect(screen.charts).toBe(0);
        expect(screen.tables(document)).toEqual([]);
      } };
    },
  },
];
