/**
 * What a user of an analysis menu can do, as data (#4493). `runAbilities.ts` runs the list on any subject.
 * A check never asks which menu it runs on. What differs between menus is in `Names`; what the data lacks is in `Subject.data`.
 * Domain meaning (judgement against a limit, recipe text) is left out: it stays in the menu.
 */
import { expect } from 'vitest';
import type { MountOptions } from './test-support';
import type { DataNeed, Subject } from './subject';
import { NotShown, type Screen } from './screen';

export type Run = {
  subject: Subject;
  names: Subject['names'];
  screen: Screen;
  /** Opens an address of the subject's menu, in place of the one that is open. */
  open: (search: string, options?: MountOptions) => Promise<void>;
  /** Names one thing the user does or sees. A gap is reported, and held in the baseline, by this name. */
  step: <T>(name: string, run: () => T | Promise<T>) => Promise<T>;
};
export type Ability = {
  id: string;
  /** What the user does. */
  does: string;
  /** What the user then sees. */
  sees: string;
  needs: readonly DataNeed[];
  check: (run: Run) => Promise<void>;
  /** For data that lacks a need: goes where the ability would be and finds the reason. */
  reason?: (run: Run) => Promise<void>;
};

const NEXT = '[role="group"][aria-label="다음 분석"]';
const nextAnalysis = () => {
  const group = document.querySelector<HTMLElement>(NEXT);
  if (!group) throw new NotShown('no next-analysis group');
  return group;
};
const number = (text: string) => Number(text.replace(/[^0-9.-]/g, ''));
const everyRowHas = (rows: readonly string[][], value: string) => rows.length > 0 && rows.every(row => row.some(cell => cell.startsWith(value)));

async function pick({ screen, names, open, step }: Run) {
  await open(names.mark.at);
  await screen.openChart(names.mark);
  await step('a mark can be picked', async () => {
    await screen.pointAt(names.mark);
    expect(screen.address.toString()).toContain(encodeURIComponent(names.mark.value));
  });
}
const PANEL_ADD = '패널 추가';
/** Makes a chart from the declared measures and breakdowns, and returns the name of the new panel's menu button. */
async function makeChart({ screen, names, open, step }: Run, kind: '선' | '막대'): Promise<string> {
  await open(names.mark.at);
  await step('the page offers to add a panel', () => screen.press(PANEL_ADD));
  return step('a chart can be made from a measure and a breakdown', async () => {
    await screen.press('종류로 만들기');
    await screen.click(screen.get('[role="radio"]', kind));
    const groupItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="radiogroup"]')].filter(group => {
      const id = group.getAttribute('aria-labelledby');
      return (id ? document.getElementById(id)?.textContent : group.getAttribute('aria-label')) === label;
    }).at(-1)?.querySelector<HTMLElement>('[role="radio"]');
    const measure = groupItem('지표');
    const breakdown = groupItem('기준');
    if (!measure || !breakdown) throw new NotShown('no measure or breakdown to choose');
    const title = `${measure.textContent} · ${breakdown.textContent}`;
    await screen.click(measure);
    await screen.click(breakdown);
    await screen.press('더하기');
    expect(screen.find('[role="tab"]', title)).toBeDefined();
    return `${title} 동작`;
  });
}

export const ABILITIES: readonly Ability[] = [
  {
    id: 'ask-first', needs: [],
    does: 'Opens the menu without the condition it requires.',
    sees: 'Which condition is missing. Nothing is read or drawn.',
    async check({ screen, names, open, step }) {
      await open(names.unasked.at);
      await step('the missing condition is named', () => expect(names.unasked.asks.test(screen.text) || screen.labels(names.unasked.asks)).toBe(true));
      await step('no result is shown', () => { expect(screen.text).toMatch(/아직 .*않았습니다/); expect(screen.tables()).toHaveLength(0); });
    },
  },
  {
    id: 'apply-conditions', needs: ['time'],
    does: 'Changes the period, then applies it.',
    sees: 'The result keeps the old period until «적용», then shows the new one.',
    async check({ screen, names, open, step }) {
      await open(names.start);
      const before = screen.address.get('from');
      await step('the period can be changed', async () => { await screen.openConditions(); await screen.press('어제'); });
      await step('the change waits', () => { expect(screen.address.get('from')).toBe(before); expect(screen.text).toContain('미적용 변경'); });
      await step('the applied period is the new one', async () => { await screen.press(/^적용$/); expect(screen.address.get('from')).not.toBe(before); });
    },
  },
  {
    id: 'include-exclude', needs: ['checkable-values'],
    does: 'Unchecks one value, then checks it again.',
    sees: 'Its marks and rows go away, then come back.',
    async check({ screen, names: { check }, open, step }) {
      await open(check.at);
      const watched = async () => {
        if (!screen.tables(screen.panel(check.watch)).length) await screen.pressOn(check.watch, '표로 보기');
        return screen.panel(check.watch).textContent;
      };
      await step('the value is shown', async () => expect(await watched()).toContain(check.seen));
      const { opens } = check;
      if (opens) await step('the checks can be opened', () => screen.press(opens));
      const toggle = async () => {
        await screen.click(screen.get('[role="checkbox"]', check.value));
        const apply = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(item => item.textContent === '적용' && !item.disabled);
        if (apply) await screen.click(apply);
      };
      await step('an unchecked value goes away', async () => { await toggle(); expect(await watched()).not.toContain(check.seen); });
      if (check.opens && !screen.find('[role="checkbox"]', check.value)) await screen.press(check.opens);
      await step('a checked value comes back', async () => { await toggle(); expect(await watched()).toContain(check.seen); });
    },
  },
  {
    id: 'bad-address-value', needs: ['checkable-values'],
    does: 'Opens a link that holds a value the data does not have.',
    sees: 'Which value cannot be used, and a way to go on without it.',
    async check({ screen, names, open, step }) {
      await open(names.badValue.at);
      await step('the unusable value is named', () => expect(screen.text).toMatch(new RegExp(`쓸 수 없는 값[^\\n]*${names.badValue.text}`)));
    },
  },
  {
    id: 'pick-narrows', needs: ['row-identity'],
    does: 'Clicks a mark, clears the selection, then clicks another mark.',
    sees: 'The linked table holds the rows of that mark only, and the selection is named.',
    async check(run) {
      const { screen, names: { mark }, step } = run;
      await pick(run);
      await step('the linked table follows the mark', () => expect(everyRowHas(screen.table(mark.follower).rows, mark.value)).toBe(true));
      await step('clearing the selection brings every row back', async () => {
        await screen.press('지우기', nextAnalysis());
        expect(everyRowHas(screen.table(mark.follower).rows, mark.value)).toBe(false);
      });
      await step('the linked table follows the next mark', async () => {
        await screen.pointAt(mark, mark.other);
        expect(everyRowHas(screen.table(mark.follower).rows, mark.other.value)).toBe(true);
      });
    },
  },
  {
    id: 'pick-by-keyboard', needs: ['row-identity'],
    does: 'Picks a mark without a pointer.',
    sees: 'The same selection as a click.',
    async check({ screen, names: { mark }, open, step }) {
      await open(mark.at);
      await screen.openChart(mark);
      const select = await step('the marks are in a list the keyboard reaches', async () => {
        await screen.pressOn(mark.panel, /더보기$/);
        const found = document.querySelector<HTMLSelectElement>('select[aria-label="차트 지점 선택"]');
        if (!found) throw new NotShown('no list of marks');
        return found;
      });
      await step('the chosen mark is selected', async () => {
        const option = [...select.options].find(item => item.text.startsWith(mark.value));
        if (!option) throw new NotShown(`no mark ${mark.value}`);
        await screen.user.selectOptions(select, option);
        screen.get('button', '이 지점만 선택').focus();
        await screen.type('{Enter}');
        expect(everyRowHas(screen.table(mark.follower).rows, mark.value)).toBe(true);
      });
    },
  },
  {
    id: 'range-narrows', needs: ['time'],
    does: 'Selects days on a time chart.',
    sees: 'The linked table counts those days only, and the range is named.',
    async check({ screen, names: { range }, open, step }) {
      await open(range.at);
      const whole = screen.table(range.follower).rows;
      await step('the linked table follows the days', async () => {
        await screen.selectDays(range.panel, range.days[0]);
        expect(screen.table(range.follower).rows).not.toEqual(whole);
      });
      await step('the selected days are named', () => expect(screen.find('[aria-label="분석 선택"] button', /날짜/)).toBeDefined());
    },
  },
  {
    id: 'range-average', needs: ['time', 'ratio-parts'],
    does: 'Reads an average over selected days.',
    sees: 'The total of the parts divided by the total count, not the average of daily averages.',
    async check({ screen, names: { range, ratio }, open, step }) {
      if (!ratio) throw new Error('a subject with ratio-parts names its ratio');
      await open(range.at);
      const read = async (days: readonly [number, number]) => {
        await screen.selectDays(range.panel, days);
        const table = screen.table(range.follower);
        const row = table.rows.findIndex(cells => cells.some(cell => cell.startsWith(ratio.row)));
        if (row < 0) throw new NotShown(`no row ${ratio.row}`);
        return { count: number(screen.column(table, ratio.count)[row] ?? ''), average: number(screen.column(table, ratio.average)[row] ?? '') };
      };
      await step('the average of two ranges is weighted by their counts', async () => {
        const [first, second] = range.days;
        const [a, b, both] = [await read(first), await read(second), await read([first[0], second[1]])];
        expect(both.count).toBe(a.count + b.count);
        expect(Math.abs(both.average - (a.count * a.average + b.count * b.average) / both.count)).toBeLessThan(0.011);
      });
    },
    async reason({ screen, names, open, step }) {
      await open(names.range.at);
      await step('the reason there is no average is shown', () => expect(screen.text).toMatch(/분자|분모|평균을 낼 수 없/));
    },
  },
  {
    id: 'split-and-return', needs: [],
    does: 'Picks a mark, chooses «나누기», then goes back.',
    sees: 'The step below on the path bar with the old selection gone, then the step before as it was.',
    async check({ screen, names: { drill }, open, step }) {
      await open(drill.at);
      const path = () => [...document.querySelectorAll('nav[aria-label="드릴 경로"] button')].map(item => (item.textContent ?? '').trim());
      const before = path();
      await step('the picked mark can be split', async () => { await screen.pointAt(drill); await screen.press('나누기', nextAnalysis()); await screen.choose(drill.basis); });
      await step('the path bar names the step', () => expect(path().at(-1)).toBe(drill.path));
      await step('the selection of the step above is gone', () => expect(document.querySelector(NEXT)).toBeNull());
      await step('Back returns to the step above', async () => { await screen.back(); expect(path()).toEqual(before); });
    },
  },
  {
    id: 'split-by-other-basis', needs: ['two-bases'],
    does: 'Picks a mark and splits it by another basis.',
    sees: 'The same step split by that basis, named on the path bar.',
    async check({ screen, names: { drill }, open, step }) {
      await open(drill.at);
      await step('another basis is offered', async () => { await screen.pointAt(drill); await screen.press('나누기', nextAnalysis()); await screen.choose(drill.otherBasis); });
      await step('the path bar names the basis', () => expect(screen.text).toContain(drill.otherPath.slice(drill.otherPath.indexOf(': ') + 2)));
    },
  },
  {
    id: 'split-by-double-click', needs: [],
    does: 'Double-clicks a mark.',
    sees: 'The step below, without the menu in between.',
    async check({ screen, names: { drill }, open, step }) {
      await open(drill.at);
      const before = document.querySelectorAll('nav[aria-label="드릴 경로"] button').length;
      await step('a double click goes one step down', async () => {
        await screen.pointAt(drill, undefined, 'dblclick');
        expect(document.querySelectorAll('nav[aria-label="드릴 경로"] button').length).toBe(before + 1);
      });
    },
  },
  {
    id: 'source-rows', needs: ['row-identity'],
    does: 'Picks a mark and asks for its source rows.',
    sees: 'A table of the rows behind that mark.',
    async check(run) {
      const { screen, names: { mark }, step } = run;
      await pick(run);
      const before = new Set(screen.tables().map(table => table.element));
      await step('the rows behind the mark open', async () => {
        await screen.press('원본 행', nextAnalysis());
        const opened = screen.tables().filter(table => !before.has(table.element));
        expect(opened.some(table => everyRowHas(table.rows, mark.value))).toBe(true);
      });
    },
  },
  {
    id: 'compare-peers', needs: ['row-identity'],
    does: 'Picks a mark and compares it with others of its kind.',
    sees: 'The picked one beside the others.',
    async check(run) {
      const { screen, step } = run;
      await pick(run);
      await step('comparison is offered for the mark', () => screen.press(/비교$/, nextAnalysis()));
      await step('the comparison opens', () => expect(screen.find('[role="tablist"],[role="region"],[role="dialog"],section', /비교$/)).toBeDefined());
    },
  },
  {
    id: 'hold-selection', needs: ['row-identity'],
    does: 'Opens a table held on the current selection, then clears it and picks another mark.',
    sees: 'The held table keeps the first selection while the linked one moves on.',
    async check(run) {
      const { screen, names: { mark }, step } = run;
      await pick(run);
      const before = new Set([...document.querySelectorAll<HTMLElement>('[data-dock-panel]')].map(item => item.dataset.dockPanel));
      await step('a held panel can be opened from the selection', async () => { await screen.press('새 패널', nextAnalysis()); await screen.choose(/붙잡기/); });
      const held = [...document.querySelectorAll<HTMLElement>('[data-dock-panel]')].find(item => !before.has(item.dataset.dockPanel))?.dataset.dockPanel;
      await step('the held panel keeps the first selection', async () => {
        if (!held) throw new NotShown('no new panel');
        await screen.press('지우기', nextAnalysis());
        await screen.pointAt(mark, mark.other);
        expect(everyRowHas(screen.table(mark.follower).rows, mark.other.value)).toBe(true);
        expect(everyRowHas(screen.table(held).rows, mark.value)).toBe(true);
      });
    },
  },
  {
    id: 'row-detail', needs: ['row-identity'],
    does: 'Opens one row of a table.',
    sees: 'A detail panel for that row, and a link that opens it again.',
    async check({ screen, names: { rows }, open, step }) {
      await open(rows.at);
      const before = screen.address.toString();
      await step('a row opens its detail', async () => { await screen.press(/상세 열기$/, screen.panel(rows.panel)); expect(screen.layer().getAttribute('role')).toBe('dialog'); });
      await step('the open detail is in the address', () => expect(screen.address.toString()).not.toBe(before));
    },
  },
  {
    id: 'sort-table', needs: [],
    does: 'Clicks a column head.',
    sees: 'Rows in order of that column.',
    async check({ screen, names: { table }, open, step }) {
      await open(table.at);
      await step('the rows are in order of the column', async () => {
        await screen.press(table.column, screen.panel(table.panel));
        // A cell without a digit is a state such as «not measured», which has no place in the order.
        const cells = screen.column(screen.table(table.panel), table.column).filter(cell => /\d/.test(cell));
        const values: (string | number)[] = cells.every(cell => !Number.isNaN(number(cell))) ? cells.map(number) : cells;
        expect(new Set(values).size).toBeGreaterThan(1);
        const ascending = [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
        expect([ascending, [...ascending].reverse()]).toContainEqual(values);
      });
    },
  },
  {
    id: 'export-csv', needs: [],
    does: 'Exports a table as CSV.',
    sees: 'A file with the columns and rows of the table.',
    async check({ screen, names: { table }, open, step }) {
      await open(table.at);
      const files: Blob[] = [];
      URL.createObjectURL = blob => { files.push(blob as Blob); return 'blob:test'; };
      URL.revokeObjectURL = () => {};
      await step('the file holds the column', async () => {
        await screen.press('내보내기', screen.panel(table.panel));
        await screen.choose(/CSV로 내보내기$/);
        const [file] = files;
        if (!file) throw new NotShown('no file');
        const text = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(file); });
        expect(text).toContain(table.column.replace(/ \(.*$/, ''));
      });
    },
  },
  {
    id: 'chart-as-table', needs: [],
    does: 'Switches a chart to its table.',
    sees: 'The drawn values as rows.',
    async check({ screen, names: { mark }, open, step }) {
      await open(mark.at);
      await screen.openChart(mark);
      await step('the drawn values are rows', async () => {
        await screen.pressOn(mark.panel, '표로 보기');
        expect(screen.table(mark.panel).rows.some(row => row.some(cell => cell.startsWith(mark.value)))).toBe(true);
      });
    },
  },
  {
    id: 'add-panel', needs: [],
    does: 'Adds one of the menu\'s other panels.',
    sees: 'The panel beside the ones already open.',
    async check({ screen, names, open, step }) {
      await open(names.mark.at);
      await step('the page offers to add a panel', () => screen.press(PANEL_ADD));
      await step('the chosen panel opens', async () => {
        const before = document.querySelectorAll('[data-dock-panel]').length;
        await screen.choose(/./);
        expect(document.querySelectorAll('[data-dock-panel]').length).toBe(before + 1);
      });
    },
  },
  {
    id: 'make-chart', needs: ['row-identity'],
    does: 'Makes a chart by choosing a kind, a measure and a breakdown.',
    sees: 'A new panel drawing that measure.',
    async check(run) { await makeChart(run, '막대'); },
  },
  {
    id: 'stack-parts', needs: ['additive-measure', 'time'],
    does: 'Stacks the parts of a measure.',
    sees: 'Bars or areas that add up to the total.',
    async check(run) {
      const { screen, step } = run;
      const menu = await makeChart(run, '선');
      await step('the parts can be stacked', async () => {
        await screen.press(menu);
        await screen.choose('패널 설정');
        await screen.click(screen.get('[role="radio"]', '쌓기'));
      });
    },
    async reason(run) {
      const { screen, step } = run;
      const menu = await makeChart(run, '선');
      await screen.press(menu);
      await screen.choose('패널 설정');
      await step('stacking is off with its reason', async () => {
        await screen.click(screen.get('[role="radio"]', '쌓기'));
        expect(screen.get('[role="radio"]', '쌓기').getAttribute('aria-checked')).toBe('false');
        expect(screen.text).toContain('더할 수 없는 지표라 쌓을 수 없습니다');
      });
    },
  },
  {
    id: 'panel-options', needs: [],
    does: 'Chooses how the panels show their marks, such as the order.',
    sees: 'The marks in the chosen order.',
    async check({ screen, names: { order }, open, step }) {
      await open(order.at);
      await screen.pressOn(order.panel, '표로 보기');
      const before = screen.table(order.panel).rows;
      await step('an order can be chosen', async () => { await screen.press('보기'); await screen.choose(order.choice); });
      await step('the marks are in the chosen order', () => expect(screen.table(order.panel).rows).not.toEqual(before));
    },
  },
  {
    id: 'explain-panel', needs: [],
    does: 'Asks how a panel was made.',
    sees: 'The conditions, inputs and source the panel used.',
    async check({ screen, names: { explain }, open, step }) {
      await open(explain.at);
      await step('a panel explains itself', async () => {
        await screen.press(`${explain.title} 동작`);
        await screen.choose('이 패널 만든 방법');
        expect(screen.find('[role="region"],section', '패널 설명 본문')).toBeDefined();
      });
    },
  },
  {
    id: 'arrange-panels', needs: [],
    does: 'Moves a panel into another group, then asks for the default layout.',
    sees: 'The panel in its new place, then every panel back.',
    async check({ screen, names: { arrange }, open, step }) {
      await open(arrange.at);
      const groups = () => document.querySelectorAll('[role="tablist"]').length;
      const before = groups();
      await step('a panel can be moved', async () => { await screen.press(`${arrange.title} 동작`); await screen.choose(/묶음으로 옮기기$/); expect(groups()).toBe(before - 1); });
      await step('the default layout returns', async () => { await screen.press('배치'); await screen.choose('기본 배치'); expect(groups()).toBe(before); });
    },
  },
  {
    id: 'share-link', needs: ['row-identity'],
    does: 'Opens the address of a screen with a selection in a new tab.',
    sees: 'The same selection and the same rows.',
    async check(run) {
      const { screen, names: { mark }, open, step } = run;
      await pick(run);
      const rows = screen.table(mark.follower).rows;
      await open(window.location.search.slice(1));
      await step('the same rows are shown', () => expect(screen.table(mark.follower).rows).toEqual(rows));
      await step('the selection can be used', () => expect(nextAnalysis()).toBeDefined());
    },
  },
  {
    id: 'saved-view', needs: ['row-identity'],
    does: 'Saves the screen as a view and opens it later.',
    sees: 'The conditions and the selection as they were.',
    async check(run) {
      const { screen, names: { mark, start }, open, step } = run;
      await pick(run);
      const rows = screen.table(mark.follower).rows;
      await step('the screen can be saved', async () => {
        await screen.openConditions();
        await screen.press('저장');
        await screen.choose('새 뷰로 저장');
        const name = screen.layer().querySelector<HTMLInputElement>('input:not([type="radio"]):not([type="checkbox"])');
        if (!name) throw new NotShown('no name field');
        await screen.user.type(name, 'view-1');
        await screen.click(screen.get('button', /^저장/, screen.layer()));
      });
      await open(start);
      await step('the saved view brings the selection back', async () => {
        await screen.openConditions();
        await screen.press(/^저장된 뷰/);
        await screen.click(screen.get('button,[role="menuitem"],[role="option"],a', /view-1/));
        expect(screen.table(mark.follower).rows).toEqual(rows);
      });
    },
  },
  {
    id: 'data-trust', needs: [],
    does: 'Asks how far the data can be trusted.',
    sees: 'When it was updated, how much is covered and where it came from.',
    async check({ screen, names: { trust }, open, step }) {
      await open(trust.at);
      if (trust.opens) await screen.press(trust.opens);
      await step('the trust detail opens', async () => { await screen.press(/^데이터 신뢰/); expect(screen.layer().textContent).toMatch(/갱신.*커버리지.*원천/s); });
    },
  },
  {
    id: 'why-no-result', needs: [],
    does: 'Reads a panel that has no result.',
    sees: 'Whether there was nothing to show or the conditions were too wide.',
    async check({ screen, names, open, step }) {
      await open(names.start, { endpointOutcomes: new Map([[names.mainEndpoint, 'empty']]) });
      await step('an empty result says so', () => expect(screen.text).toMatch(/결과가 0건/));
      await open(names.start, { endpointOutcomes: new Map([[names.mainEndpoint, 'too_large']]) });
      await step('a too large request says so', () => expect(screen.text).toMatch(/범위가 큽니다/));
    },
  },
  {
    id: 'no-permission', needs: [],
    does: 'Opens a link to a menu they may not use.',
    sees: 'That permission is missing. No data is shown.',
    async check({ screen, names, open, step }) {
      await open(names.start, { withoutPermission: true });
      await step('the missing permission is named', () => expect(screen.text).toMatch(/권한/));
      await step('no data is shown', () => { expect(document.querySelector('[data-dock-panel]')).toBeNull(); expect(screen.tables()).toHaveLength(0); });
    },
  },
];
