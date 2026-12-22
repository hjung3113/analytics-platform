/** Reads and drives the mounted screen by what a user sees: names, text, tables, layers and the address. */
import { act } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { mockEchartsCanvas } from '@ap/components/testing/engines';
import { settle } from './test-support';
import type { MarkName } from './subject';

type Canvas = ReturnType<typeof mockEchartsCanvas>;
/** The screen does not show what the step looked for. Any other error is a fault of the test itself. */
export class NotShown extends Error {}

const BUTTONS = 'button,[role="button"]';
const LAYERS = '[role="dialog"],[role="menu"],[role="alertdialog"]';
const shown = (element: Element) => !element.closest('[inert],[hidden]');
const nameOf = (element: Element) => (element.getAttribute('aria-label')
  ?? (element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent : undefined)
  ?? (element.textContent || element.closest('label')?.textContent) ?? '').trim();
const matches = (name: string, wanted: string | RegExp) => typeof wanted === 'string' ? name === wanted : wanted.test(name);

export type Table = { headers: string[]; rows: string[][]; element: HTMLElement };

export class Screen {
  readonly user: UserEvent = userEvent.setup();
  constructor(private readonly canvas: Canvas) {}

  // Reading
  get address() { return new URLSearchParams(window.location.search); }
  get text() { return [...document.querySelectorAll('main,[role="dialog"],[role="menu"]')].map(element => element.textContent).join('\n'); }
  labels(wanted: RegExp) { return [...document.querySelectorAll('[aria-label]')].some(element => shown(element) && wanted.test(nameOf(element))); }
  find(selector: string, wanted: string | RegExp, root: ParentNode = document): HTMLElement | undefined {
    return [...root.querySelectorAll<HTMLElement>(selector)].find(element => shown(element) && !(element as HTMLButtonElement).disabled && matches(nameOf(element), wanted));
  }
  get(selector: string, wanted: string | RegExp, root: ParentNode = document): HTMLElement {
    const found = this.find(selector, wanted, root);
    if (!found) throw new NotShown(`no usable ${selector} named ${String(wanted)}`);
    return found;
  }
  hasPanel(id: string) { return document.querySelector(`[data-dock-panel="${id}"]`) !== null; }
  panel(id: string): HTMLElement {
    const panel = document.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
    if (!panel) throw new NotShown(`no panel ${id}`);
    return panel;
  }
  tables(root: ParentNode = document): Table[] {
    return [...root.querySelectorAll<HTMLElement>('table,[role="table"],[role="grid"]')].filter(shown).map(element => {
      const cells = (row: Element) => [...row.children].map(cell => (cell.textContent ?? '').trim());
      const [head, ...rows] = [...element.querySelectorAll('tr,[role="row"]')].map(cells);
      return { element, headers: head ?? [], rows };
    });
  }
  table(panelId: string): Table {
    const [table] = this.tables(this.panel(panelId));
    if (!table) throw new NotShown(`panel ${panelId} shows no table`);
    return table;
  }
  column(table: Table, header: string): string[] {
    const index = table.headers.indexOf(header);
    if (index < 0) throw new NotShown(`no column ${header} among ${table.headers.join(', ')}`);
    return table.rows.map(row => row[index] ?? '');
  }

  // Doing
  async click(element: HTMLElement) { await this.user.click(element); await settle(); }
  async press(name: string | RegExp, root?: ParentNode) { await this.click(this.get(BUTTONS, name, root)); }
  async choose(name: string | RegExp) { await this.click(this.get('[role="menuitem"],[role="menuitemradio"],[role="option"]', name)); }
  async type(keys: string) { await this.user.keyboard(keys); await settle(); }
  /** A button that belongs to a panel: in its body or in the strip above it. */
  async pressOn(panelId: string, name: string | RegExp) {
    for (let root: HTMLElement | null = this.panel(panelId); root && root !== document.body; root = root.parentElement) {
      if (root.querySelectorAll('[data-dock-panel]').length > 1) break;
      const found = this.find(BUTTONS, name, root);
      if (found) return this.click(found);
    }
    throw new NotShown(`panel ${panelId} has no usable button ${String(name)}`);
  }
  /** The full condition editor, opened unless it already is. */
  async openConditions() { if (this.find(BUTTONS, '조회 조건 펼치기')) await this.press('조회 조건 펼치기'); }
  async openTab(name: string) { await this.click(this.get('[role="tab"]', name)); }
  layer(): HTMLElement {
    const layer = [...document.querySelectorAll<HTMLElement>(LAYERS)].filter(shown).at(-1);
    if (!layer) throw new NotShown('nothing opened');
    return layer;
  }
  async back() { await act(async () => { window.history.back(); await new Promise(resolve => setTimeout(resolve, 20)); }); await settle(); }

  // The chart engine has no layout here, so a mark is pressed through the event the engine reports for it.
  private async engine(panelId: string, event: string, params: object) {
    const find = () => [...this.canvas.handlers].find(([element]) => this.panel(panelId).contains(element))?.[1].get(event);
    // A panel that was behind a tab draws its chart one or two loads after the tab opens.
    for (let round = 0; round < 10 && !find(); round++) await settle();
    const handler = find();
    if (!handler) throw new NotShown(`panel ${panelId} draws no chart that answers ${event}`);
    act(() => handler(params));
    await settle();
  }
  async openChart(mark: MarkName) { if (mark.tab) await this.openTab(mark.tab); }
  pointAt(mark: MarkName, { value, index } = { value: mark.value, index: mark.index }, event: 'click' | 'dblclick' = 'click') {
    return this.engine(mark.panel, event, { seriesId: mark.series, name: value, dataIndex: index, value: 1, event: { event: { preventDefault() {} } } });
  }
  selectDays(panelId: string, range: readonly [number, number]) { return this.engine(panelId, 'brushEnd', { areas: [{ coordRange: [...range] }] }); }
}
