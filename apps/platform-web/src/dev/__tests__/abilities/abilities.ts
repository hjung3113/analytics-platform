/**
 * What a user of an analysis menu can do, as data (#4493). `runAbilities.ts` runs the list on any subject.
 *
 * The question is one: does a menu that only declares data and context give the user this ability, with the right data? `claims` answers it
 * for each ability in the user's terms, and the check asserts that line, no more. What a component does beyond it is for the component's own
 * tests: the rows below the first screen of a sorted table, a second download of the same file, the way back from the table of a chart.
 *
 * A fault that stays green is a hole here when someone would plausibly make it in the SDK or a menu, it takes the claimed answer away, no other
 * test goes red for it, and a check can catch it without failing a legitimate menu. Further charts, panels and columns are legitimate.
 *
 * `prepare` reaches the place and proves it is loaded and working; a failure there is always red. It returns `offered`, the one question
 * whose «no» is a gap, and `result`. Expected values come from `Subject.truth`, never from the screen. What differs between menus is in
 * `Names`; what the data lacks is in `Subject.data`. Domain meaning (judgement against a limit, recipe text) stays in the menu.
 *
 * jsdom has no layout, so real pointer gestures (a mark is pressed through the event the chart engine reports), layout and what a style
 * sheet hides stay unproven here.
 */
import { expect } from 'vitest';
import { download, hasRead, readsSoFar, replace, settle, until, type MountOptions } from './test-support';
import type { DataNeed, Drawn, Row, Subject } from './subject';
import { all, BUTTONS, drawnBy, LAYERS, only, plainRows, read, type Saying, type Screen } from './screen';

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
  /** What the user then has: which data, how much of it, about what, and how the screen names it. */
  claims: string;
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
/** What the selection bar says about a picked mark. */
const picked = ({ kind }: { kind: string }, { value }: { value: string }) => `${kind} ${value}`;
/** Picks a mark and proves that the other panels followed it. */
async function pick(run: Run) {
  const { screen, names: { mark }, truth } = run;
  await openShown(run, mark.at);
  await screen.openChart(mark);
  await screen.leadsTo(truth.facts(mark.at, { mark: mark.value }), () => screen.pointAt(mark));
  expect(screen.selected).toBe(picked(mark, mark));
}
/** What a panel says when its read ended without a result: in its own notice, or in one it shares with others and points to. */
const [NONE, TOO_WIDE] = ['조회는 성공했고 결과가 0건입니다.', '한 번에 가져오기에는 범위가 큽니다. 조회 조건을 좁혀 다시 시도하세요.'];
const WHY = {
  empty: [['조건에 맞는 결과가 없습니다', NONE], ['위 안내 참고(0건)', '0건 ·', NONE]],
  too_large: [['조회 범위가 너무 큽니다', TOO_WIDE], ['위 안내 참고(조회 과대)', '조회 과대 ·', TOO_WIDE]],
};
const saysWhy = (screen: Screen, panel: string, end: keyof typeof WHY) => until(`why ${panel} is empty`, () => expect(WHY[end]).toContainEqual(screen.outcome(panel)));
/** Opens the address with the unusable value and proves how its main panel has settled on it. */
async function openBadValue({ screen, names: { badValue, main }, open }: Run) {
  await open(badValue.at);
  if (badValue.ends === 'empty') await saysWhy(screen, main.panel, 'empty');
  else await until('the hidden bars', () => expect(screen.saying(/계층에서 (모두 )?체크 해제함/, screen.panel(main.panel), BUTTONS)).toHaveLength(1));
  return `이 화면에서 쓸 수 없는 값: ${badValue.value}`;
}
const PERIOD = /([?&]?)from=[^&]*&to=[^&]*/;
const midnight = (day: string, plus = 0) => `${new Date(Date.parse(`${day}T00:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10)}T00:00:00`;
const addPanel = () => only('[data-panel-add]');
/** The picker that makes a chart from the declared measures and breakdowns, on the page or behind «add a panel». */
async function findChartMaker(screen: Screen): Promise<Offer> {
  if (screen.find(BUTTONS, '종류로 만들기')) return true;
  const add = addPanel();
  if (!add) return { blockedBy: 'add-panel' };
  await screen.click(add);
  return screen.find(BUTTONS, '종류로 만들기') !== undefined;
}
/** The one panel that is open now and was not before. */
const newPanel = (screen: Screen, before: readonly string[]) => until('the new panel', () => {
  const [id, second] = screen.panels.filter(panel => !before.includes(panel));
  if (!id || second) throw new Error('not one new panel');
  return id;
});
const openTab = (screen: Screen, title: string) => expect(screen.get('[role="tab"]', title).getAttribute('aria-selected')).toBe('true');
/** Makes the chart the subject names and proves what its own panel draws. */
async function makeChart({ screen, names, truth }: Run, kind: 'bar' | 'line') {
  const { measure, breakdown } = named(names.make, 'a measure and a breakdown');
  const chart = named(truth.made, 'the marks of a made chart')(names.mark.at, kind);
  const before = screen.panels;
  await screen.press('종류로 만들기');
  for (const choice of [kind === 'bar' ? '막대' : '선', measure, breakdown]) await screen.click(screen.get('[role="radio"]', choice));
  await screen.press('더하기');
  const id = await newPanel(screen, before);
  await screen.showsChart('the made chart', () => screen.panel(id), chart);
  await screen.alive(id);
  const title = `${measure} · ${breakdown}`;
  openTab(screen, title);
  return { id, title, chart };
}
/** Reads a made chart as its own table: every drawn value under its series and the unit of the value axis. A stacked chart says that its values are the parts, not the sums. */
async function readsAsTable(screen: Screen, id: string, { type, marks, says }: Saying<Drawn>, stacked = false) {
  const series = [...new Set(marks.map(([name]) => name))];
  // A made chart writes one decimal, and a day as its first minute.
  const cell = (value: number | null | undefined) => value === null || value === undefined ? '—' : value.toFixed(1);
  const rows = [...new Set(marks.map(([, at]) => at))].map((at): Row => [type === 'line' ? `${at} 00:00` : at,
    ...series.map(name => cell(marks.find(mark => mark[0] === name && mark[1] === at)?.[2]))]);
  expect(rows.length).toBeGreaterThan(0);
  await screen.pressOn(id, '표로 보기');
  await screen.showsSheet('the made chart as a table', () => screen.panel(id), { head: [type === 'line' ? '시각' : '구간', ...series.map(name => `${name}${stacked ? ' (원래 값)' : ''} (${says?.y})`)], rows });
}
/** Opens the settings of a made line chart and returns its stack choice. */
async function openStack(screen: Screen, title: string) {
  await screen.press(`${title} 동작`);
  await screen.choose('패널 설정');
  const stack = () => screen.get('[role="radio"]', '쌓기', screen.layer());
  await until('the stack choice', stack);
  return stack;
}
const stacksOf = (screen: Screen, id: string) => screen.live(screen.panel(id)).flatMap(({ series = [] }) => series.filter(item => !item.id?.startsWith('__')).map(item => item.stack));
const failureOf = (check: Promise<void>) => check.then(() => undefined, (error: unknown) => String(error));
/** Saves a screen with a selection as a view, opens it from other conditions and notes what came back. */
async function reopenView(run: Run) {
  const { screen, names: { view, mark, range }, truth } = run;
  const days = range.days[0];
  const state = view.select === 'mark' ? { mark: mark.value } : { days: days.dates };
  const now = () => ({ path: screen.path, from: screen.address.get('from'), to: screen.address.get('to') });
  await openShown(run, view.at);
  if (view.select === 'mark') await screen.openChart(mark);
  await screen.leadsTo(truth.facts(view.at, state), () => view.select === 'mark' ? screen.pointAt(mark) : screen.selectDays(range.panel, days.at));
  const saved = { ...now(), selected: screen.selected };
  expect(saved.selected).toBe(view.select === 'mark' ? picked(mark, mark) : days.says);
  await screen.openConditions();
  await screen.press('저장');
  await screen.choose('새 뷰로 저장');
  const form = screen.layer('뷰 저장');
  await screen.user.type(screen.get('input', '뷰 이름', form), 'view-1');
  await screen.press(/^저장/, form);
  await openShown(run, view.elsewhere);
  for (const [key, value] of Object.entries(now())) expect(value).not.toEqual(saved[key as 'path']);
  await screen.openConditions();
  await screen.press(/^저장된 뷰/);
  await screen.click(await until('the saved view', () => screen.get(`${BUTTONS},[role="menuitem"],[role="option"],a`, /^view-1/, screen.layer())));
  const conditions = await failureOf(until('the saved conditions', () => { const { selected: _, ...wanted } = saved; expect(now()).toEqual(wanted); }));
  const { selected } = screen;
  const facts = truth.facts(view.at, selected ? state : {});
  return { saved, selected, conditions, charts: await failureOf(screen.shows({ tables: {}, charts: facts.charts })), all: await failureOf(screen.shows(facts)) };
}

export const ABILITIES: readonly Ability[] = [
  {
    id: 'ask-first', needs: [],
    does: 'Opens the menu without the condition it requires.',
    claims: 'The page names the condition that is missing, and nothing is read or drawn.',
    async prepare(run) {
      const { screen, names, open } = run;
      await openShown(run, names.main.at);
      expect(readsSoFar()).toContain(names.main.endpoint);
      await open(names.unasked.at);
      return { offered: always, result: async () => {
        await until('the missing condition', () => expect(screen.page).toContain(names.unasked.asks));
        expect(readsSoFar()).toEqual([]);
        expect(screen.isBlank).toBe(true);
      } };
    },
  },
  {
    id: 'apply-conditions', needs: ['time'],
    does: 'Changes the period, then applies it.',
    claims: 'Every table and chart keeps the old period until «적용», then holds the data of the new one, which the address names too.',
    async prepare(run) {
      const { screen, names: { main, period: { at, stays, days: [first, last] } }, truth } = run;
      await openShown(run, at);
      const [from, to] = [midnight(first), midnight(last, 1)];
      return { offered: always, result: async () => {
        await screen.openConditions();
        await screen.setDate('시작일', first);
        await screen.setDate('종료일 (포함)', last);
        await until('the waiting change', () => expect(read(screen.layer('조회 조건'))).toContain('미적용 변경'));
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
    claims: 'Every table and chart loses exactly the data of that value, then has it again.',
    async prepare(run) {
      const { screen, names: { check }, truth } = run;
      await openShown(run, check.at);
      const toggle = async () => {
        if (check.opens && !screen.find('[role="checkbox"]', check.value)) await screen.press(check.opens);
        await screen.click(await until(`check ${check.value}`, () => screen.get('[role="checkbox"]', check.value)));
        if (check.opens) await screen.press('적용', screen.layer(check.opens));
      };
      return { offered: always, result: async () => {
        await screen.leadsTo(truth.facts(check.at, { without: check.value }), toggle);
        await screen.leadsTo(truth.facts(check.at), toggle);
      } };
    },
  },
  {
    id: 'bad-address-value', needs: ['checkable-values'],
    does: 'Opens a link that holds a value the data does not have, and resets the condition that holds it.',
    claims: 'The condition names the value that cannot be used, then every table and chart holds the whole category.',
    async prepare(run) {
      const { screen, names: { badValue }, truth } = run;
      const says = await openBadValue(run);
      if (badValue.opens) await screen.press(badValue.opens);
      const editor = () => badValue.panel ? screen.panel(badValue.panel) : screen.layer(badValue.opens);
      // Resetting the category is the way back. Taking the one value out leaves a chosen «none» by contract (`~none`), which is no gap.
      return { offered: () => screen.find(BUTTONS, badValue.resets, editor()) !== undefined, result: async () => {
        await until('the unusable value', () => expect(screen.saying(/쓸 수 없/, editor(), BUTTONS)).toEqual([says]));
        await screen.press(badValue.resets, editor());
        if (badValue.opens) await screen.press('적용', editor());
        await screen.shows(truth.facts(badValue.clean));
        expect(screen.page).not.toContain(badValue.value);
        const [key = ''] = [...new URLSearchParams(badValue.at).keys()].slice(-1);
        expect(screen.address.has(key)).toBe(false);
      } };
    },
  },
  {
    id: 'bad-address-notice', needs: ['checkable-values'],
    does: 'Opens a link that holds a value the data does not have, and does nothing else.',
    claims: 'The page itself names the value that cannot be used.',
    async prepare(run) {
      const { screen, names: { badValue } } = run;
      const says = await openBadValue(run);
      // The panel that owns the value, or the page around its panels. A condition button that only names the value is not a notice.
      const notices = () => badValue.panel ? screen.saying(/쓸 수 없/, screen.panel(badValue.panel), BUTTONS) : screen.saying(/쓸 수 없/, screen.main, `[data-dock-panel],${BUTTONS},${LAYERS}`);
      return { offered: () => notices().length > 0, result: async () => { expect(notices()).toEqual([says]); } };
    },
  },
  {
    id: 'pick-narrows', needs: ['row-identity'],
    does: 'Clicks a mark, clears the selection, then clicks another mark.',
    claims: 'The other panels hold the data of that mark only, and the selection bar names it.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await openShown(run, mark.at);
      await screen.openChart(mark);
      const pickAndName = async (which: { value: string; index: number }) => {
        expect(screen.selected).toBe('');
        await screen.leadsTo(truth.facts(mark.at, { mark: which.value }), () => screen.pointAt(mark, which));
        expect(screen.selected).toBe(picked(mark, which));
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
    claims: 'The other panels hold the data of that mark only, and the selection bar names it, as after a click.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await openShown(run, mark.at);
      await screen.openChart(mark);
      const enter = async (target: () => HTMLElement) => { await screen.tabTo(target); await screen.user.keyboard('{Enter}'); await settle(); };
      await enter(() => screen.buttonOf(mark.panel, /더보기$/));
      const list = () => screen.get('select', '차트 지점 선택', screen.layer()) as HTMLSelectElement;
      return { offered: () => screen.find('select', '차트 지점 선택', screen.layer()) !== undefined, result: async () => {
        await screen.leadsTo(truth.facts(mark.at, { mark: mark.value }), async () => {
          await screen.tabTo(list);
          const option = [...list().options].find(item => item.text.startsWith(mark.value));
          if (!option) throw new Error(`the list has no ${mark.value}`);
          // jsdom has no arrow keys on a list, so the value is set. Reaching each control is by Tab, pressing it by Enter.
          await screen.user.selectOptions(list(), option);
          await enter(() => screen.get(BUTTONS, '이 지점만 선택', screen.layer()));
        });
        expect(screen.selected).toBe(picked(mark, mark));
      } };
    },
  },
  {
    id: 'range-narrows', needs: ['time'],
    does: 'Selects days on a time chart, then other days.',
    claims: 'The other panels hold the data of those days only, and the selection bar names them.',
    async prepare(run) {
      const { screen, names: { range }, truth } = run;
      await openShown(run, range.at);
      return { offered: always, result: async () => {
        for (const days of range.days) {
          await screen.leadsTo(truth.facts(range.at, { days: days.dates }), () => screen.selectDays(range.panel, days.at));
          expect(screen.selected).toBe(days.says);
        }
      } };
    },
  },
  {
    id: 'range-average', needs: ['time', 'ratio-parts'],
    does: 'Reads an average over selected days.',
    claims: 'Each average is the total time of those days divided by how many runs, or finished units, it covers there, not the average of daily averages.',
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
          expect(plainRows(facts.tables[panel]?.rows ?? [])).not.toEqual(plainRows(named(truth.averageOfAverages, 'the wrong average')(range.at, days)));
          await screen.leadsTo(facts, () => screen.selectDays(range.panel, [first.at[0], second.at[1]]));
        },
        off: async () => expect(reason()).toBe(true),
      };
    },
  },
  {
    id: 'split-and-return', needs: [],
    does: 'Picks a mark, chooses «나누기», then goes back.',
    claims: 'The chart draws every part of that mark and the path bar names the step. Back brings the whole and the selection again.',
    async prepare(run) {
      const { screen, names: { drill }, truth } = run;
      await openShown(run, drill.at);
      const before = screen.path;
      await screen.pointAt(drill);
      expect(screen.selected).toBe(drill.says);
      return { offered: () => screen.find(BUTTONS, '나누기', screen.next) !== undefined, result: async () => {
        await screen.leadsTo(truth.facts(`${drill.at}&${drill.basis.keys}`), async () => { await screen.press('나누기', screen.next); await screen.choose(drill.basis.choice); });
        expect(screen.path).toEqual([...before, drill.basis.path]);
        expect([screen.hasNext, screen.selected]).toEqual([false, '']);
        // Back is one step, so the mark is still picked.
        await screen.leadsTo(truth.facts(drill.at, { mark: drill.value }), () => screen.back());
        expect([screen.path, screen.selected]).toEqual([before, drill.says]);
      } };
    },
  },
  {
    id: 'split-by-other-basis', needs: ['two-bases'],
    does: 'Picks a mark and splits it by another basis.',
    claims: 'The chart draws every part of that mark by the other basis, and the path bar names both.',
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
    claims: 'The chart draws every part of that mark and the path bar names the step, without a menu in between.',
    async prepare(run) {
      const { screen, names: { drill }, truth } = run;
      await openShown(run, drill.at);
      const before = screen.path;
      // The same mark can be split from the menu, so only the gesture is in question.
      await screen.pointAt(drill);
      await screen.press('나누기', screen.next);
      expect(screen.offersChoice(drill.basis.choice)).toBe(true);
      await openShown(run, drill.at);
      return {
        // What the chart was given answers this, so a declared gesture that does nothing is red and not a gap.
        offered: async () => {
          if (screen.splitsOnDoubleClick(drill.panel)) return true;
          if (screen.chart(drill.panel, 'dblclick')) await screen.pointAt(drill, drill, 'dblclick');
          await screen.shows(truth.facts(drill.at));
          expect([screen.path, screen.hasNext]).toEqual([before, false]);
          return false;
        },
        result: async () => {
          await screen.leadsTo(truth.facts(`${drill.at}&${drill.basis.keys}`), () => screen.pointAt(drill, drill, 'dblclick'));
          expect(screen.path).toEqual([...before, drill.basis.path]);
        },
      };
    },
  },
  {
    id: 'source-rows', needs: ['row-identity'],
    does: 'Picks a mark and asks for its source rows.',
    claims: 'A drawer named after that mark says how many rows are behind it and lists them from the first.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await pick(run);
      return { offered: () => screen.find(BUTTONS, '원본 행', screen.next) !== undefined, result: async () => {
        expect(screen.find('[role="dialog"]', /원본 행/)).toBeUndefined();
        await screen.press('원본 행', screen.next);
        await screen.showsSheet('the source rows', () => screen.layer(/원본 행/), truth.sources(mark.at, mark.value));
        expect(all('header', screen.layer(/원본 행/)).map(read)).toEqual([`원본 행${mark.value}`]);
      } };
    },
  },
  {
    id: 'compare-peers', needs: ['row-identity'],
    does: 'Picks a mark and compares it with others of its kind.',
    claims: 'One chart draws every run the server returned for the picked one and for the others, each under the name of its group, and the picked average as a named line.',
    async prepare(run) {
      const { screen, names, names: { mark }, truth } = run;
      await pick(run);
      return { offered: () => screen.find(BUTTONS, /비교$/, screen.next) !== undefined, result: async () => {
        const { title, tab } = named(names.compare, 'the comparison');
        await screen.press(/비교$/, screen.next);
        await screen.showsChart('the two groups', () => screen.get('section', title), named(truth.peers, 'the runs to compare')(mark.at, mark.value));
        expect(screen.live(screen.get('section', title))).toHaveLength(1);
        expect(screen.get('[role="tab"]', tab, screen.get('section', title)).getAttribute('aria-selected')).toBe('true');
      } };
    },
  },
  {
    id: 'hold-selection', needs: ['row-identity'],
    does: 'Opens a table held on the current selection, then clears it and picks another mark.',
    claims: 'The held table is named as held and keeps the rows of the first mark while the other panels follow the second.',
    async prepare(run) {
      const { screen, names, names: { mark }, truth } = run;
      await pick(run);
      const before = screen.panels;
      const hold = /선택 유지$/;
      return {
        offered: async () => {
          const add = screen.find(BUTTONS, '새 패널', screen.next);
          if (!add) return false;
          await screen.click(add);
          return screen.offersChoice(hold);
        },
        result: async () => {
          await screen.choose(hold);
          const held = await newPanel(screen, before);
          const keeps = () => screen.showsSheet('the held table', () => screen.panel(held), truth.sheet(mark.at, mark.value));
          await keeps();
          openTab(screen, named(names.held, 'the title of the held panel'));
          await screen.leadsTo(truth.facts(mark.at), () => screen.press('지우기', screen.next));
          await screen.leadsTo(truth.facts(mark.at, { mark: mark.other.value }), () => screen.pointAt(mark, mark.other));
          await keeps();
        },
      };
    },
  },
  {
    id: 'row-detail', needs: ['row-identity'],
    does: 'Opens one row of a table, then the address it gives.',
    claims: 'A drawer named after that row lists its parts, and draws the parts and its value of every day. The address opens the same.',
    async prepare(run) {
      const { screen, names: { rows }, truth, open } = run;
      await openShown(run, rows.at);
      const row = await until(`row ${rows.row}`, () => {
        const found = all('tr,[role="row"]', screen.panel(rows.panel)).find(item => read(item).includes(rows.row));
        if (!found) throw new Error('not in the table');
        return found;
      });
      // Any control of the row itself, other than its check.
      const [opener] = all('button:not([role="checkbox"]),a', row);
      return { offered: () => opener !== undefined, result: async () => {
        const { lists, charts } = named(truth.detail, 'the detail of a row')(rows.at, rows.row);
        const drawer = () => screen.layer(rows.row);
        const says = async () => {
          await until('the detail', () => expect(all('ul[aria-label="구성 범례"] li', drawer()).map(read)).toEqual(lists));
          for (const chart of charts) await screen.showsChart('the charts of the row', drawer, chart);
        };
        expect(screen.find('[role="dialog"]', rows.row)).toBeUndefined();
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
    claims: 'The table says its direction and shows the first rows of all its data in that order, then of the opposite one.',
    async prepare(run) {
      const { screen, names: { table }, truth } = run;
      await openShown(run, table.at);
      const sheet = truth.sheet(table.at);
      const panel = () => screen.panel(table.panel);
      const by = sheet.head.indexOf(table.column);
      const cells = sheet.rows.map(row => plainRows([row])[0]?.[by] ?? '');
      // Rows of the same value keep their order. A cell without a digit is a state such as «not measured», last in either order.
      const sorted = (direction: number) => ({ ...sheet, rows: sheet.rows.map((_, index) => index).sort((one, other) => {
        const [a = '', b = ''] = [cells[one], cells[other]];
        const [first, second] = [/\d/.test(a), /\d/.test(b)];
        if (!first || !second) return Number(second) - Number(first);
        return direction * (Number.isNaN(Number(a)) ? (a < b ? -1 : a > b ? 1 : 0) : Number(a) - Number(b));
      }).map(index => sheet.rows[index] ?? []) });
      await screen.showsSheet('the unsorted table', panel, sheet);
      return { offered: () => screen.find(BUTTONS, table.column, panel()) !== undefined, result: async () => {
        const seen: (string | null)[] = [];
        for (let turn = 0; turn < 2; turn++) {
          await screen.press(table.column, panel());
          const said = screen.get('[role="columnheader"],th', table.column, panel()).getAttribute('aria-sort');
          await screen.showsSheet(`the ${said} table`, panel, sorted(said === 'descending' ? -1 : 1));
          seen.push(said);
        }
        expect(seen.sort()).toEqual(['ascending', 'descending']);
      } };
    },
  },
  {
    id: 'export-csv', needs: [],
    does: 'Exports a table as CSV.',
    claims: 'A file named after the menu holds every row and column of the table, the ones not on the screen too.',
    async prepare(run) {
      const { screen, names: { table }, truth, subject } = run;
      await openShown(run, table.at);
      await screen.press('내보내기', screen.panel(table.panel));
      return { offered: () => screen.offersChoice(/CSV로 내보내기$/), result: async () => {
        const { head, rows } = truth.file(table.at);
        const file = await download(() => screen.choose(/CSV로 내보내기$/));
        expect(file.name).toMatch(new RegExp(`^${subject.menuId}-\\d{8}-\\d{4}\\.csv$`));
        const [headers, ...lines] = file.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => line.split(','));
        expect(headers).toEqual(head);
        expect(plainRows(lines)).toEqual(plainRows(rows));
      } };
    },
  },
  {
    id: 'chart-as-table', needs: [],
    does: 'Switches a chart to its table.',
    claims: 'The panel shows every drawn value as a row under its name.',
    async prepare(run) {
      const { screen, names: { mark }, truth } = run;
      await openShown(run, mark.at);
      await screen.openChart(mark);
      await screen.alive(mark.panel);
      expect(screen.hasTable(screen.panel(mark.panel))).toBe(false);
      return { offered: () => screen.buttonOf(mark.panel, '표로 보기') !== undefined, result: async () => {
        await screen.pressOn(mark.panel, '표로 보기');
        await screen.showsSheet('the chart as a table', () => screen.panel(mark.panel), truth.chartRows(mark.at));
      } };
    },
  },
  {
    id: 'add-panel', needs: [],
    does: 'Adds one of the menu\'s other panels.',
    claims: 'That panel opens under its title with its rows, beside the ones already open.',
    async prepare(run) {
      const { screen, names, truth } = run;
      await openShown(run, names.mark.at);
      const before = screen.panels;
      return { offered: () => addPanel() !== undefined, result: async () => {
        const { title, panel } = named(names.add, 'a panel to add');
        expect(before).not.toContain(panel);
        await screen.click(await until('the add button', () => { const add = addPanel(); if (!add) throw new Error('gone'); return add; }));
        await screen.choose(title);
        await screen.showsSheet('the added panel', () => screen.panel(panel), truth.sheet(names.mark.at));
        expect(screen.panels.sort()).toEqual([...before, panel].sort());
        openTab(screen, title);
      } };
    },
  },
  {
    id: 'make-chart', needs: ['row-identity'],
    does: 'Makes a chart by choosing a kind, a measure and a breakdown.',
    claims: 'One new panel, named after both choices, draws that measure for every value of that breakdown, and its table says the same.',
    async prepare(run) {
      const { screen, names } = run;
      await openShown(run, names.mark.at);
      return { offered: () => findChartMaker(screen), result: async () => {
        const { id, chart } = await makeChart(run, 'bar');
        await readsAsTable(screen, id, chart);
      } };
    },
  },
  {
    id: 'stack-parts', needs: ['additive-measure', 'time'],
    does: 'Stacks the parts of a measure.',
    claims: 'The parts share a stack and add up to the total, and the table lists the same parts. A measure that cannot be added says so and stays unstacked.',
    async prepare(run) {
      const { screen, names, truth } = run;
      await openShown(run, names.mark.at);
      return {
        offered: () => findChartMaker(screen),
        result: async () => {
          const { id, title, chart } = await makeChart(run, 'line');
          const stack = await openStack(screen, title);
          await screen.click(stack());
          await until('the chosen stack', () => expect(stack().getAttribute('aria-checked')).toBe('true'));
          await screen.showsChart('the stacked parts', () => screen.panel(id), chart);
          const stacks = stacksOf(screen, id);
          expect(stacks.length).toBeGreaterThan(1);
          expect([...new Set(stacks)]).toEqual([expect.stringMatching(/./)]);
          const totals = truth.facts(names.mark.at).charts[names.range.panel]?.marks ?? [];
          expect(totals).not.toHaveLength(0);
          const sums = new Map<string, number>();
          for (const [, day, value] of screen.live(screen.panel(id)).flatMap(drawing => drawnBy(drawing).marks)) sums.set(day, (sums.get(day) ?? 0) + (value ?? 0));
          expect([...sums].sort()).toEqual(totals.map(([, day, value]) => [day, value]).sort());
          await readsAsTable(screen, id, chart, true);
        },
        off: async () => {
          const { id, title, chart } = await makeChart(run, 'line');
          const stack = await openStack(screen, title);
          await screen.click(stack());
          expect(stack().getAttribute('aria-checked')).toBe('false');
          expect(read(screen.layer())).toContain('더할 수 없는 지표라 쌓을 수 없습니다');
          const drawn = screen.live(screen.panel(id));
          expect(drawn.map(drawnBy)).toEqual([{ lines: [], ...chart }]);
          expect(stacksOf(screen, id).filter(Boolean)).toEqual([]);
          await readsAsTable(screen, id, chart);
        },
      };
    },
  },
  {
    id: 'panel-options', needs: [],
    does: 'Chooses how the panels show their marks: the order.',
    claims: 'Each chart draws the same marks in the chosen order.',
    async prepare(run) {
      const { screen, names, truth } = run;
      await openShown(run, names.order?.at ?? names.main.at);
      return { offered: () => screen.find(BUTTONS, '보기') !== undefined, result: async () => {
        const { at, choice } = named(names.order, 'an order to choose');
        const charts = named(truth.ordered, 'the marks in that order')(at);
        await screen.leadsTo({ ...truth.facts(at), charts }, async () => { await screen.press('보기'); await screen.choose(choice); });
      } };
    },
  },
  {
    id: 'explain-panel', needs: [],
    does: 'Asks how a panel was made.',
    claims: 'The panel names every source and the conditions it is declared to read.',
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
        await until('the explanation', () => expect(read(screen.panel(explain.panel))).toContain(`← ${sources.join(', ')}Scope · 기간`));
      } };
    },
  },
  {
    id: 'arrange-panels', needs: [],
    does: 'Moves a panel into another group, then asks for the default layout.',
    claims: 'That panel is in the named group and every other one in place, then all are where they were, with their data.',
    async prepare(run) {
      const { screen, names: { arrange }, truth } = run;
      await openShown(run, arrange.at);
      const before = screen.groups;
      expect(before).toContainEqual([arrange.title]);
      expect(before.flat()).toContain(arrange.to);
      await screen.press(`${arrange.title} 동작`);
      return { offered: () => screen.offersChoice(/묶음으로 옮기기$/), result: async () => {
        await screen.choose(`${arrange.to} 묶음으로 옮기기`);
        const moved = before.filter(group => group.join() !== arrange.title).map(group => group.includes(arrange.to) ? [...group, arrange.title] : group);
        await until('the moved panel', () => expect(screen.groups).toEqual(moved));
        await screen.press('배치');
        await screen.choose('기본 배치');
        await until('the default layout', () => expect(screen.groups).toEqual(before));
        await screen.shows(truth.facts(arrange.at));
      } };
    },
  },
  {
    id: 'share-link', needs: ['row-identity'],
    does: 'Copies the link to a screen with a selection and opens it in a new tab.',
    claims: 'The link is the address of the screen. It opens the same data and the same named selection.',
    async prepare(run) {
      const { screen, names: { mark }, truth, open } = run;
      await pick(run);
      // The clipboard asks for a secure page, and jsdom is not one.
      replace(window, 'isSecureContext', true);
      await screen.press('조회 조건 동작');
      return { offered: () => screen.offersChoice('현재 조건 공유'), result: async () => {
        await screen.choose('현재 조건 공유');
        const link = new URL(await until('the copied link', () => navigator.clipboard.readText()));
        // The whole address: another host or path would open nothing.
        expect(link.href).toBe(window.location.href);
        // Another person's browser holds nothing of this one.
        sessionStorage.clear();
        await open(link.search.slice(1));
        await screen.shows(truth.facts(mark.at, { mark: mark.value }));
        expect(screen.selected).toBe(picked(mark, mark));
      } };
    },
  },
  {
    id: 'saved-view', needs: ['row-identity'],
    does: 'Saves the screen as a view and opens it from a screen with other conditions.',
    claims: 'The period and the step are as they were saved, and every chart is right for the conditions that came back.',
    prepare: run => Promise.resolve({ offered: always, result: async () => { const { conditions, charts } = await reopenView(run); expect({ conditions, charts }).toEqual({}); } }),
  },
  {
    id: 'saved-view-selection', needs: ['row-identity'],
    does: 'Opens a view that was saved with a selection.',
    claims: 'The selection is named as it was, and every table and chart holds its data.',
    async prepare(run) {
      const { saved, selected, conditions, all } = await reopenView(run);
      // Without the selection the view is whole, so nothing else is missing.
      if (!selected) expect({ conditions, all }).toEqual({});
      return { offered: () => selected !== '', result: async () => { expect({ selected, conditions, all }).toEqual({ selected: saved.selected }); } };
    },
  },
  {
    id: 'data-trust', needs: [],
    does: 'Asks how far the data can be trusted.',
    claims: 'When it was updated, up to when it reaches, how much is covered, its state and its source, each by name.',
    async prepare(run) {
      const { screen, names: { trust } } = run;
      await openShown(run, trust.at);
      if (trust.opens) await screen.press(trust.opens);
      return { offered: () => screen.find(BUTTONS, /^데이터 신뢰/) !== undefined, result: async () => {
        await screen.press(/^데이터 신뢰/);
        await until('the trust detail', () => expect(all('dt', screen.layer()).map(term => [read(term), read(term.nextElementSibling ?? term)])).toEqual(Object.entries(trust.says)));
      } };
    },
  },
  {
    id: 'why-no-result', needs: [],
    does: 'Reads a panel that has no result.',
    claims: 'That panel says that the result is 0 rows, or that the conditions are too wide, and what to do. It shows no table and no chart.',
    async prepare(run) {
      const { screen, names: { main }, open } = run;
      await openShown(run, main.at);
      await screen.alive(main.panel);
      return { offered: always, result: async () => {
        for (const end of ['empty', 'too_large'] as const) {
          await open(main.at, { endpointOutcomes: new Map([[main.endpoint, end]]) });
          await saysWhy(screen, main.panel, end);
        }
      } };
    },
  },
  {
    id: 'no-permission', needs: [],
    does: 'Opens a link to a menu they may not use.',
    claims: 'The page says that the permission is missing, and nothing of the menu is read or shown.',
    async prepare(run) {
      const { screen, names: { main }, open, subject } = run;
      await openShown(run, main.at);
      expect(screen.page).not.toContain('권한이 없습니다');
      await open(main.at, { withoutPermission: true });
      return { offered: always, result: async () => {
        await until('the missing permission', () => expect(screen.page).toContain('이 메뉴에 대한 권한이 없습니다'));
        expect(readsSoFar().filter(id => subject.endpoints.some(({ spec }) => spec.id === id && spec.menuId === subject.menuId))).toEqual([]);
        expect(screen.panels).toEqual([]);
        expect(screen.isBlank).toBe(true);
      } };
    },
  },
];
