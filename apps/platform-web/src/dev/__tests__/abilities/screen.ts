/** Reads and drives the mounted screen by what a user sees: names, text, tables, marks, layers and the address. */
import { act, fireEvent } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';
import type { mockEchartsCanvas } from '@ap/components/testing/engines';
import { settle, until } from './test-support';
import type { Facts, Mark, MarkName, Row } from './subject';

export type Canvas = ReturnType<typeof mockEchartsCanvas>;

export const BUTTONS = 'button,[role="button"]';
const ITEMS = '[role="menuitem"],[role="menuitemradio"],[role="option"]';
const LAYERS = '[role="dialog"],[role="menu"],[role="alertdialog"]';
const PATH = 'nav[aria-label="드릴 경로"] button';
const NEXT = '[role="group"][aria-label="다음 분석"]';
const shown = (element: Element) => !element.closest('[inert],[hidden]');
const nameOf = (element: Element) => (element.getAttribute('aria-label')
  ?? (element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent : undefined)
  ?? (element.textContent || element.closest('label')?.textContent) ?? '').trim();
const matches = (name: string, wanted: string | RegExp) => typeof wanted === 'string' ? name === wanted : wanted.test(name);

export type Table = { headers: string[]; rows: string[][]; element: HTMLElement };

/** A cell as its value, so «93.20» in a table and «93.2» in a file are the same number. */
const plain = (cell: Row[number]) => {
  const text = String(cell ?? '').trim().replace('−', '-');
  return /^[+-]?[\d,]*\.?\d+$/.test(text) ? String(Number(text.replaceAll(',', '')) + 0) : text;
};
export const plainRows = (rows: readonly Row[]) => rows.map(row => row.map(plain));
/** The leading cells of `rows` must be `expected`, in order. A long table renders its first rows only and says how many there are. */
function sameRows(what: string, rows: readonly Row[], expected: readonly Row[], total = rows.length) {
  const got = plainRows(rows).map((row, index) => row.slice(0, expected[index]?.length));
  const wanted = plainRows(expected).slice(0, Math.max(rows.length, 1));
  if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what} shows\n${got.join('\n')}\nnot\n${wanted.join('\n')}`);
  if (total !== expected.length) throw new Error(`${what} holds ${total} rows, not ${expected.length}`);
}
const sameNumber = (a: number | null, b: number | null) => a === null || b === null ? a === b : Math.abs(a - b) < 1e-6;
const sameMarks = (a: readonly Mark[], b: readonly Mark[]) => a.length === b.length
  && a.every(([series, at, value], index) => { const other = b[index]; return other && series === other[0] && at === other[1] && sameNumber(value, other[2]); });

type Drawing = { xAxis?: { data?: string[] }; yAxis?: { data?: string[] }; series?: { id?: string; type?: string; data?: unknown[] }[] };
const numberOf = (item: unknown): unknown => item !== null && typeof item === 'object' && 'value' in item ? item.value : item;
/** Every value of one draw call, without the helper series the chart adds for labels. */
function marksOf(drawing: Drawing): Mark[] {
  const x = drawing.xAxis?.data;
  const y = drawing.yAxis?.data;
  return (Array.isArray(drawing.series) ? drawing.series : []).filter(series => !series.id?.startsWith('__')).flatMap(series => (series.data ?? []).map((item, index): Mark => {
    const value = numberOf(item);
    if (Array.isArray(value) && x && y) return ['', `${y[Number(value[1])]} · ${x[Number(value[0])]}`, Number(value[2])];
    // A time axis has no list of labels: each point holds its own time.
    if (Array.isArray(value) && typeof value[0] === 'number') return [series.id ?? '', new Date(value[0]).toISOString().slice(0, 10), Number(value[1])];
    return [series.id ?? '', (x ?? y)?.[index] ?? '', typeof value === 'number' ? value : null];
  }));
}

export class Screen {
  readonly user: UserEvent = userEvent.setup();
  /** Draw calls before this one belong to an earlier address. */
  private opened = 0;
  private last: Facts | undefined;
  constructor(private readonly canvas: Canvas) {}
  /** Call when another address opens. */
  reopen() { this.opened = this.canvas.options.length; this.last = undefined; }

  // Reading
  get address() { return new URLSearchParams(window.location.search); }
  get page() { return document.querySelector('main')?.textContent ?? ''; }
  get path() { return [...document.querySelectorAll(PATH)].map(item => (item.textContent ?? '').trim()); }
  /** What the selection bar names. */
  get selected() { return document.querySelector('[role="group"][aria-label="분석 선택"]')?.textContent ?? ''; }
  get next(): HTMLElement {
    const group = document.querySelector<HTMLElement>(NEXT);
    if (!group) throw new Error('no next-analysis group');
    return group;
  }
  get hasNext() { return document.querySelector(NEXT) !== null; }
  /** The tab titles of each panel group. */
  get groups() { return [...document.querySelectorAll('[role="tablist"]')].map(list => [...list.querySelectorAll('[role="tab"]')].map(nameOf).sort().join(' + ')).sort(); }
  get panels() { return [...document.querySelectorAll<HTMLElement>('[data-dock-panel]')].map(item => item.dataset.dockPanel ?? ''); }
  find(selector: string, wanted: string | RegExp, root: ParentNode = document): HTMLElement | undefined {
    return [...root.querySelectorAll<HTMLElement>(selector)].find(element => shown(element) && !(element as HTMLButtonElement).disabled && matches(nameOf(element), wanted));
  }
  get(selector: string, wanted: string | RegExp, root: ParentNode = document): HTMLElement {
    const found = this.find(selector, wanted, root);
    if (!found) throw new Error(`no usable ${selector} named ${String(wanted)}`);
    return found;
  }
  panel(id: string): HTMLElement {
    const panel = document.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
    if (!panel || !shown(panel)) throw new Error(`panel ${id} is not open`);
    return panel;
  }
  layer(): HTMLElement {
    const layer = [...document.querySelectorAll<HTMLElement>(LAYERS)].filter(element => shown(element) && element.textContent).at(-1);
    if (!layer) throw new Error('nothing opened');
    return layer;
  }
  tables(root: ParentNode): Table[] {
    return [...root.querySelectorAll<HTMLElement>('table,[role="table"],[role="grid"]')].filter(shown).map(element => {
      const [head = [], ...rows] = [...element.querySelectorAll('tr,[role="row"]')].map(row => [...row.children].map(cell => (cell.textContent ?? '').trim()));
      // The column of row checks has no head and no text.
      const from = head[0] === '' ? 1 : 0;
      return { element, headers: head.slice(from), rows: rows.map(row => row.slice(from)) };
    });
  }
  table(root: HTMLElement): Table {
    const [table] = this.tables(root);
    if (!table) throw new Error('no table');
    return table;
  }
  /** Whether a chart in the panel is alive: it holds an engine that answers `event`. */
  chart(panelId: string, event = 'click') {
    const panel = this.panel(panelId);
    return [...this.canvas.handlers].find(([element, events]) => panel.contains(element) && events.has(event))?.[1].get(event);
  }
  /** Waits until the panel has a live chart. */
  async alive(panelId: string, event?: string) { return until(`the chart of ${panelId}`, () => { const found = this.chart(panelId, event); if (!found) throw new Error('no live chart'); return found; }); }
  get charts() { return this.canvas.handlers.size; }
  get drawings() { return this.canvas.options.length; }
  private drew(marks: readonly Mark[], since: number) { return this.canvas.options.slice(since).some(option => sameMarks(marksOf(option as Drawing), marks)); }
  /** The numbers of each series of the scatter charts drawn since `since`. */
  scatters(since: number) {
    return (this.canvas.options.slice(since) as Drawing[]).map(option => (Array.isArray(option.series) ? option.series : []).filter(series => series.type === 'scatter')
      .map(series => (series.data ?? []).map(item => Number((numberOf(item) as number[])[1])).sort((a, b) => a - b)));
  }

  // Proving
  private check({ tables, marks }: Facts, since: number) {
    for (const [id, rows] of Object.entries(tables)) this.checkRows(id, rows);
    if (!this.drew(marks, since)) throw new Error(`no chart drew ${JSON.stringify(marks.slice(0, 6))}… (${marks.length} marks). Drawn: ${this.canvas.options.slice(since).map(option => JSON.stringify(marksOf(option as Drawing).slice(0, 6))).join(' | ').slice(0, 1500)}`);
  }
  /** With `head`, the columns of those names; without it, the leading ones. */
  private checkRows(panelId: string, rows: readonly Row[], head?: readonly string[]) {
    const panel = this.panel(panelId);
    const said = /([\d,]+)건 · \d/.exec(panel.textContent ?? '')?.[1];
    const { headers, rows: cells } = this.table(panel);
    sameRows(`panel ${panelId}`, head ? cells.map(row => head.map(name => row[headers.indexOf(name)])) : cells, rows, said === undefined ? undefined : Number(said.replaceAll(',', '')));
  }
  /** Every table and every mark is as the data says. */
  async shows(facts: Facts, since = this.opened) {
    await until('the result', () => this.check(facts, since));
    this.last = facts;
  }
  /** The settled screen does not show `facts`. No waiting: opening an address already waited for every read. */
  lacks(facts: Facts) { expect(() => this.check(facts, this.opened)).toThrow(); }
  /** The one proof most abilities need: the screen shows other facts first, and `to` only after `act`. */
  async leadsTo(to: Facts, act: () => Promise<void>) {
    const from = this.last;
    if (!from) throw new Error('prove the screen before the action first');
    if (JSON.stringify(from) === JSON.stringify(to)) throw new Error('the action would change nothing, so it cannot be proven');
    const since = this.drawings;
    await act();
    await this.shows(to, sameMarks(from.marks, to.marks) ? this.opened : since);
  }
  async showsRows(panelId: string, rows: readonly Row[], head?: readonly string[]) { await until(`the rows of ${panelId}`, () => this.checkRows(panelId, rows, head)); }
  async showsRowsIn(what: string, find: () => HTMLElement, rows: readonly Row[]) { await until(what, () => sameRows(what, this.table(find()).rows, rows)); }
  async draws(marks: readonly Mark[], since: number) { await until('the drawn marks', () => this.check({ tables: {}, marks }, since)); }

  // Doing
  async click(element: HTMLElement) { await this.user.click(element); await settle(); }
  async press(name: string | RegExp, root?: ParentNode) { await this.click(await until(`button ${String(name)}`, () => this.get(BUTTONS, name, root))); }
  async choose(name: string | RegExp) { await this.click(await until(`choice ${String(name)}`, () => this.get(ITEMS, name))); }
  offersChoice(name: string | RegExp) { return this.find(ITEMS, name) !== undefined; }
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
    for (let stop = 0; stop < 40; stop++) { if (document.activeElement === target()) return; await this.user.tab(); }
    throw new Error(`Tab does not reach ${nameOf(target())}`);
  }
  async back() {
    await act(async () => {
      const moved = new Promise<void>((resolve, reject) => {
        const limit = setTimeout(() => reject(new Error('Back did not move')), 2_000);
        window.addEventListener('popstate', () => { clearTimeout(limit); resolve(); }, { once: true });
      });
      window.history.back();
      await moved;
    });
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
