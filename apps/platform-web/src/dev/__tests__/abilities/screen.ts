/** Reads and drives the mounted screen by what a user sees: names, text, tables, marks, layers and the address. */
import { act, fireEvent } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { expect, vi } from 'vitest';
import type { mockEchartsCanvas } from '@ap/components/testing/engines';
import { atStart, goBack, settle, until } from './test-support';
import type { Counts, Drawn, Facts, Mark, MarkName, Row, Sheet } from './subject';

export type Canvas = ReturnType<typeof mockEchartsCanvas>;

export const BUTTONS = 'button,[role="button"]';
const ITEMS = '[role="menuitem"],[role="menuitemradio"],[role="option"]';
export const LAYERS = '[role="dialog"],[role="menu"],[role="alertdialog"]';
const TABLES = 'table,[role="table"],[role="grid"]';
const computedStyle = window.getComputedStyle.bind(window);
const GONE = '[inert],[hidden],[style*="display: none"],[style*="visibility: hidden"],[class~="invisible"],[class~="hidden"]:not([class*=":"]),details:not([open]) > :not(summary)';
/** The one rule for what is on the screen: neither the element nor anything around it is gone. Every read below goes through it. */
const shown = (element: Element) => !element.closest(GONE);
/** The elements of a kind a user sees. */
export const all = (selector: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>(selector)].filter(shown);
const textWithout = (element: Element, silent: string) => {
  if (!element.querySelector(silent)) return (element.textContent ?? '').trim();
  const copy = element.cloneNode(true) as Element;
  for (const part of copy.querySelectorAll(silent)) part.remove();
  return (copy.textContent ?? '').trim();
};
const SILENT = '[aria-hidden="true"],[class~="sr-only"]';
/** What a user can read in an element: nothing when it is not on the screen itself. */
export const read = (element: Element) => shown(element) && !element.matches(SILENT) ? textWithout(element, `${GONE},${SILENT}`) : '';
const nameOf = (element: Element): string => {
  const by = element.getAttribute('aria-labelledby')?.split(' ').flatMap(id => document.getElementById(id) ?? []) ?? [];
  if (by.length) return by.map(item => (item.textContent ?? '').trim()).join(' ');
  return (element.getAttribute('aria-label') ?? (element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent : undefined)
    ?? (textWithout(element, `${GONE},[aria-hidden="true"]`) || element.closest('label')?.textContent) ?? '').trim();
};
const matches = (name: string, wanted: string | RegExp) => typeof wanted === 'string' ? name === wanted : wanted.test(name);
/** The one element of its kind a user sees. */
export function only(selector: string, root?: ParentNode): HTMLElement | undefined {
  const [first, second] = all(selector, root);
  if (second) throw new Error(`more than one ${selector}`);
  return first;
}

/** A cell as its value, so «93.20» in a table and «93.2» in a file are the same number. */
const plain = (cell: Row[number]) => {
  const text = String(cell ?? '').trim().replace('−', '-');
  return /^[+-]?[\d,]*\.?\d+$/.test(text) ? String(Number(text.replaceAll(',', '')) + 0) : text;
};
export const plainRows = (rows: readonly Row[]) => rows.map(row => row.map(plain));
/** The fixed table geometry of `setUp`: one row in view and eight kept beyond it. */
const RENDERED = 9;
const sameNumber = (a: number | null, b: number | null) => a === null || b === null ? a === b : Math.abs(a - b) < 1e-6;
const sameMarks = (a: readonly Mark[], b: readonly Mark[]) => a.length === b.length
  && a.every(([series, at, value], index) => { const other = b[index]; return other && series === other[0] && at === other[1] && sameNumber(value, other[2]); });
/** What a picture says beside its marks: the names of its axes and its unit line, each as it is written. A place that is left out says nothing. */
export type Said = { x?: string; y?: string; line?: string };
/** A fact about a picture with what that picture says. Without `says` it says nothing at all. */
export type Saying<T> = T & { says?: Said };
const SAID = ['x', 'y', 'line'] as const;
const sameSaid = (a: Said = {}, b: Said = {}) => SAID.every(place => a[place] === b[place]);
const sameChart = (a: Saying<Drawn>, b: Saying<Drawn>) => a.type === b.type && sameSaid(a.says, b.says) && sameMarks(a.marks, b.marks) && sameMarks(a.lines ?? [], b.lines ?? []);

type Axis = { type?: string; name?: string; data?: string[]; axisLabel?: { formatter?: unknown } };
type Line = { name?: string; xAxis?: number; yAxis?: number };
type Series = { id?: string; name?: string; type?: string; stack?: string; data?: unknown[]; markLine?: { data?: Line[] } };
/** One drawing of the engine, with the texts of the legend and of the unit line beside it. */
type Drawing = { xAxis?: Axis; yAxis?: Axis; tooltip?: unknown; series?: Series[]; legend?: string[]; unitLine?: string };
const numberOf = (item: unknown): unknown => item !== null && typeof item === 'object' && 'value' in item ? item.value : item;
/** A name belongs to an axis of numbers. On any other axis, such as one of dates, it is read with the kind of that axis. */
const nameOn = ({ type, name }: Axis = {}) => name && (type === 'value' ? name : `${name} [${type} axis]`);
/** The unit stands in one of these places, so none is read as another: a unit in the wrong place, said twice or not at all is another text here. */
const saidBy = ({ xAxis, yAxis, unitLine }: Drawing): Said => {
  const [x, y] = [nameOn(xAxis), nameOn(yAxis)];
  return { ...(x && { x }), ...(y && { y }), ...(unitLine && { line: unitLine }) };
};
/**
 * Every value of a chart, the kind of its series, its reference lines and what it says beside them, without the helper series the chart adds
 * for labels. A series has the name its legend shows. One that no legend names has its own name in brackets.
 */
export function drawnBy(drawing: Drawing): Saying<Drawn> {
  const { xAxis, yAxis, series = [], legend = [] } = drawing;
  const [x, y, label] = [xAxis?.data, yAxis?.data, xAxis?.axisLabel?.formatter];
  const own = series.filter(item => !item.id?.startsWith('__'));
  const lines = series.flatMap(item => item.markLine?.data ?? []).map(({ name = '', xAxis: across, yAxis: up }): Mark => [name, across === undefined ? 'y' : 'x', across ?? up ?? null]);
  return { type: [...new Set(own.map(item => item.type))].join('+'), lines, says: saidBy(drawing), marks: own.flatMap((item, place) => (item.data ?? []).map((point, index): Mark => {
    const named = legend.length === own.length ? legend[place] : undefined;
    const name = named ?? (item.name ? `(${item.name})` : '');
    const value = numberOf(point);
    if (Array.isArray(value) && x && y) return [name, `${y[Number(value[1])]} · ${x[Number(value[0])]}`, Number(value[2])];
    // A time axis has no list of labels: each point holds its own time.
    if (Array.isArray(value) && xAxis?.type === 'time') return [name, new Date(Number(value[0])).toISOString().slice(0, 10), value[1] === null ? null : Number(value[1])];
    // Points spread around a category: the axis names the nearest one.
    if (Array.isArray(value)) return [name, typeof label === 'function' ? String(label(Math.round(Number(value[0])))) : '', Number(value[1])];
    return [name, (x ?? y)?.[index] ?? '', typeof value === 'number' ? value : null];
  })) };
}

export class Screen {
  readonly user: UserEvent = userEvent.setup();
  private last: Facts | undefined;
  constructor(private readonly canvas: Canvas) {}
  /** Call when another address opens. */
  reopen() { this.last = undefined; }

  // Reading
  get address() { return new URLSearchParams(window.location.search); }
  get main(): HTMLElement { const main = only('main'); if (!main) throw new Error('no page'); return main; }
  get page() { return read(this.main); }
  /** The steps on the path bar after the whole. */
  get path() {
    const [whole, ...steps] = all('nav[aria-label="드릴 경로"] button').map(read);
    if (whole !== undefined && whole !== '전체') throw new Error(`the path starts with ${whole}`);
    return steps;
  }
  /** What the selection bar names. */
  get selected() { const bar = only('[role="group"][aria-label="분석 선택"]'); return bar ? read(bar).replace('모두 지우기', '') : ''; }
  private get actions() { return only('[role="group"][aria-label="다음 분석"]'); }
  get next(): HTMLElement { const group = this.actions; if (!group) throw new Error('no next-analysis group'); return group; }
  get hasNext() { return this.actions !== undefined; }
  /** The tab titles of each panel group, both in their order on the page. */
  get groups() { return all('[data-dock-group]').map(group => all('[role="tab"]', group).filter(tab => !tab.closest('[data-dock-panel]')).map(nameOf)); }
  get panels() { return all('[data-dock-panel]').map(item => item.dataset.dockPanel ?? ''); }
  find(selector: string, wanted: string | RegExp, root: ParentNode = document): HTMLElement | undefined {
    return all(selector, root).find(element => !(element as HTMLButtonElement).disabled && matches(nameOf(element), wanted));
  }
  get(selector: string, wanted: string | RegExp, root: ParentNode = document): HTMLElement {
    const found = this.find(selector, wanted, root);
    if (!found) throw new Error(`no usable ${selector} named ${String(wanted)}`);
    return found;
  }
  panel(id: string): HTMLElement {
    const panel = only(`[data-dock-panel="${id}"]`);
    if (!panel) throw new Error(`panel ${id} is not open`);
    return panel;
  }
  /** The layer of that name, or the one that holds the focus. */
  layer(name?: string | RegExp): HTMLElement {
    const layer = name === undefined ? document.activeElement?.closest<HTMLElement>(LAYERS) : this.find(LAYERS, name);
    if (!layer || !shown(layer)) throw new Error(`no open layer ${String(name ?? 'has the focus')}`);
    return layer;
  }
  /** The texts in `root` that match, each from the smallest element that holds it, outside `beyond`. */
  saying(wanted: RegExp, root: HTMLElement, beyond: string): string[] {
    const own = (element: Element) => textWithout(element, `${GONE},${SILENT},${beyond}`);
    const holds = all('*', root).filter(element => wanted.test(element.textContent ?? '') && !element.closest(`${beyond},${SILENT}`) && wanted.test(own(element)));
    return holds.filter(element => !holds.some(other => other !== element && element.contains(other))).map(own);
  }
  /** Why the panel has no result: all its own notice says, or its note about a shared notice and all that one says. */
  outcome(panelId: string): string[] {
    const panel = this.panel(panelId);
    if (this.live(panel).length || this.hasTable(panel)) throw new Error('the panel still shows a result');
    const note = only('[data-widget-state]', panel);
    const notice = only(note ? `[id="${note.getAttribute('aria-describedby') ?? ''}"]` : '[role="status"]', note ? document : panel);
    if (!notice) throw new Error('no notice says why');
    return [...note ? this.saying(/./, note, BUTTONS).slice(-1) : [], ...this.saying(/./, notice, BUTTONS)].filter(text => !text.startsWith('추적 번호'));
  }
  hasTable(root: ParentNode) { return all(TABLES, root).length > 0; }
  /** The one table in `root`. */
  table(root: ParentNode): { headers: string[]; rows: string[][] } {
    const element = only(TABLES, root);
    if (!element) throw new Error('no table');
    const [head = [], ...rows] = all('tr,[role="row"]', element).map(row => [...row.children].map(read));
    // The column of row checks has no head and no text.
    const from = head[0] === '' ? 1 : 0;
    return { headers: head.slice(from), rows: rows.map(row => row.slice(from)) };
  }
  /** What each chart in `root` shows now, by the element it lives in: its last full drawing. The engine is told that element for its tooltip. */
  private charts(root: Element): Map<Element, Drawing> {
    const charts = new Map<Element, Drawing>();
    for (const option of this.canvas.options as Drawing[]) {
      const host = ([option.tooltip].flat()[0] as { appendTo?: () => Element | null } | undefined)?.appendTo?.();
      if (host?.isConnected && root.contains(host) && shown(host)) charts.set(host, option);
    }
    return charts;
  }
  live(root: Element = document.body): Drawing[] {
    return [...this.charts(root)].map(([host, option]) => {
      const legend = only('[role="group"][aria-label="범례"]', host.closest('section') ?? root);
      const unitLine = only('[data-chart-unit]:not([aria-hidden])', host.closest('section') ?? root);
      return { ...option, unitLine: unitLine ? read(unitLine) : '', legend: legend ? all('label,li:not([data-chart-unit])', legend).map(read) : [] };
    });
  }
  /** Whether a chart of the panel was given something to do on a double-click. Read from the props it received, however the menu wrote them. */
  splitsOnDoubleClick(panelId: string) {
    type Fiber = { memoizedProps: { chartId?: string; pointActivation?: unknown; onPointClick?: unknown } | null; return: Fiber | null };
    return [...this.charts(this.panel(panelId)).keys()].some(host => {
      let fiber = Object.entries(host).find(([key]) => key.startsWith('__reactFiber$'))?.[1] as Fiber | null | undefined;
      while (fiber && !fiber.memoizedProps?.chartId) fiber = fiber.return;
      if (!fiber) throw new Error(`no chart declaration in ${panelId}`);
      return Boolean(fiber.memoizedProps?.pointActivation ?? fiber.memoizedProps?.onPointClick);
    });
  }
  /** What a live chart of the panel does on `event`. */
  chart(panelId: string, event = 'click') {
    const panel = this.panel(panelId);
    return [...this.canvas.handlers].find(([element, events]) => panel.contains(element) && shown(element) && events.has(event))?.[1].get(event);
  }
  /** Waits until the panel has a live chart. */
  async alive(panelId: string, event?: string) { return until(`the chart of ${panelId}`, () => { const found = this.chart(panelId, event); if (!found) throw new Error('no live chart'); return found; }); }
  /** No table and no chart anywhere. */
  get isBlank() { return !this.hasTable(document) && this.canvas.handlers.size === 0 && this.live().length === 0; }

  // Proving
  /** The columns of `sheet` by name: the rows, their order, and how many there are, whether or not each one is rendered. */
  checkSheet(root: HTMLElement, { head, rows, paged }: Sheet) {
    const { headers, rows: cells } = this.table(root);
    const at = head.map(name => headers.indexOf(name));
    const twice = head.filter(name => headers.indexOf(name) !== headers.lastIndexOf(name));
    if (twice.length) throw new Error(`more than one column is named ${twice.join(', ')}`);
    if (at.includes(-1)) throw new Error(`the heads are ${headers.join(', ')}, not ${head.join(', ')}`);
    const got = plainRows(cells.map(row => at.map(index => row[index] ?? ''))).map(row => row.join(' | '));
    const wanted = plainRows(rows).slice(0, paged ? RENDERED : undefined).map(row => row.join(' | '));
    if (got.join('\n') !== wanted.join('\n')) throw new Error(`the table shows\n${got.join('\n')}\nnot\n${wanted.join('\n')}`);
    const said = /([\d,]+)건 · \d/.exec(read(root))?.[1]?.replaceAll(',', '');
    if (said !== (paged ? String(rows.length) : undefined)) throw new Error(`the table says it holds ${said} rows, not ${rows.length}`);
  }
  /** One live chart in `root` has exactly this kind and these marks, and says exactly this on its axes and its unit line. */
  checkChart(root: HTMLElement, wanted: Saying<Drawn>) {
    const drawn = this.live(root).map(drawnBy);
    if (!drawn.some(chart => sameChart(chart, wanted))) {
      const say = ({ type, marks, lines = [], says = {} }: Saying<Drawn>) => `${type} ${JSON.stringify(says)} ${JSON.stringify(marks.slice(0, 6))} (${marks.length} marks) ${JSON.stringify(lines)}`;
      throw new Error(`no live chart is ${say(wanted)}. Live: ${drawn.map(say).join('; ').slice(0, 1500)}`);
    }
  }
  /** Each bar of a histogram counts the values between its edges, and together they count all. A value on an edge may count on either side. */
  private checkCounts(root: HTMLElement, { name, values, says = {} }: Saying<Counts>) {
    const drawing = this.live(root).find(({ series }) => series?.[0]?.id === 'histogram-bins');
    // The axis names what is counted, and no legend repeats it.
    expect([drawing?.yAxis?.name, drawing?.legend]).toEqual([name, []]);
    expect(drawing && saidBy(drawing)).toEqual(says);
    const bars = drawing?.series?.[0]?.data?.map(item => numberOf(item) as [number, number, number]) ?? [];
    const between = (low: number, high: number, slack: number) => values.filter(value => value > low - slack && value < high + slack).length;
    if (bars.reduce((total, [, , count]) => total + count, 0) !== values.length || bars.some(([low, high, count]) => count < between(low, high, -1e-9) || count > between(low, high, 1e-9))) {
      throw new Error(`the histogram counts ${JSON.stringify(bars)}, not the ${values.length} runs`);
    }
  }
  private check({ tables, charts, counts = {} }: Facts) {
    const each = <T>(facts: Readonly<Record<string, T>>, prove: (panel: HTMLElement, fact: T) => void) => {
      for (const [id, fact] of Object.entries(facts)) try { prove(this.panel(id), fact); } catch (error) { throw new Error(`panel ${id}: ${(error as Error).message}`, { cause: error }); }
    };
    each(tables, (panel, sheet) => this.checkSheet(panel, sheet));
    each(charts, (panel, chart) => this.checkChart(panel, chart));
    each(counts, (panel, values) => this.checkCounts(panel, values));
  }
  /** Every table and every mark is as the data says. */
  async shows(facts: Facts) {
    await until('the result', () => this.check(facts));
    this.last = facts;
  }
  /** The one proof most abilities need: the screen shows other facts first, and `to` only after `act`. */
  async leadsTo(to: Facts, act: () => Promise<void>) {
    if (!this.last) throw new Error('prove the screen before the action first');
    if (JSON.stringify(this.last) === JSON.stringify(to)) throw new Error('the action would change nothing, so it cannot be proven');
    await act();
    await this.shows(to);
  }
  async showsSheet(what: string, root: () => HTMLElement, sheet: Sheet) { await until(what, () => this.checkSheet(root(), sheet)); }
  async showsChart(what: string, root: () => HTMLElement, chart: Drawn) { await until(what, () => this.checkChart(root(), chart)); }

  // Doing
  async click(element: HTMLElement) { await this.user.click(element); await settle(); }
  async press(name: string | RegExp, root?: ParentNode) { await this.click(await until(`button ${String(name)}`, () => this.get(BUTTONS, name, root))); }
  async choose(name: string | RegExp) { await this.click(await until(`choice ${String(name)}`, () => this.get(ITEMS, name, this.layer()))); }
  offersChoice(name: string | RegExp) { return this.find(ITEMS, name, this.layer()) !== undefined; }
  /** A button that belongs to a panel: in its body or in the strip above it. */
  buttonOf(panelId: string, name: string | RegExp) {
    for (let root: HTMLElement | null = this.panel(panelId); root && root !== document.body; root = root.parentElement) {
      if (root.querySelectorAll('[data-dock-panel]').length > 1) break;
      const found = this.find(BUTTONS, name, root);
      if (found) return found;
    }
    throw new Error(`panel ${panelId} has no usable button ${String(name)}`);
  }
  async pressOn(panelId: string, name: string | RegExp) { await this.click(await until(`panel ${panelId}`, () => this.buttonOf(panelId, name))); }
  /** The full condition editor, opened unless it already is. */
  async openConditions() { if (this.find(BUTTONS, '조회 조건 펼치기')) await this.press('조회 조건 펼치기'); }
  async apply() { await this.press(/^적용$/); }
  async setDate(label: string, value: string) { fireEvent.change(this.get('input', label), { target: { value } }); await settle(); }
  /** Moves with Tab until `target` has the focus. */
  async tabTo(target: () => HTMLElement) {
    // Tab and native focus must agree on hidden ancestors. Restore the cascade while
    // tabbing so user-event also sees the browser's default styles.
    await vi.mocked(window.getComputedStyle).withImplementation(computedStyle, async () => {
      for (let stop = 0; stop < 80; stop++) {
        const wanted = target();
        if (document.activeElement === wanted && wanted.tabIndex >= 0) return;
        await this.user.tab();
      }
      throw new Error(`Tab does not reach ${nameOf(target())}`);
    });
  }
  async back() {
    await act(goBack);
    if (atStart()) throw new Error('Back left the menu');
    await settle();
  }

  // The chart engine has no layout here, so a mark is pressed through the event the engine reports for it.
  private async engine(panelId: string, event: string, params: object) {
    const handler = await this.alive(panelId, event);
    act(() => handler(params));
    await settle();
  }
  async openChart(mark: MarkName) { if (mark.tab) await this.click(await until(`tab ${mark.tab}`, () => this.get('[role="tab"]', mark.tab ?? ''))); }
  pointAt(mark: MarkName, { value, index }: { value: string; index: number } = mark, event: 'click' | 'dblclick' = 'click') {
    return this.engine(mark.panel, event, { seriesId: mark.series, name: value, dataIndex: index, value: 1, event: { event: { preventDefault() {} } } });
  }
  selectDays(panelId: string, range: readonly [number, number]) { return this.engine(panelId, 'brushEnd', { areas: [{ coordRange: [...range] }] }); }
}
