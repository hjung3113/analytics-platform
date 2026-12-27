import { useContext, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { observeDockPanelGeometry } from '../dock/panelGeometry';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { AXIS_LINES, panelFit, type PanelParts } from './chartTextFit';
import { elementTextFont, measureChartText, useChartFontGeneration } from './chartTextMeasure';

/**
 * What an element of a filled chart is to `panelFit`. `slack`: a region that holds the height of a taller one, which is lent like a hint.
 * An element without a part always stays, and one that holds a part is read by its children. `more`: the «+N» button, which adds no height.
 */
type FillPart = 'toolbar' | 'hint' | 'quiet' | 'extra' | 'extra-host' | 'instead' | 'slack' | 'legend' | 'side' | 'plot' | 'table' | 'more';
export const fillPart = (part: FillPart) => ({ 'data-fill-part': part });
/** On a chart that fills its panel, while something is chosen: the drawing then keeps a higher least height. Watched too: a point taken in the picker writes no line. */
export const fillChosen = (chosen: boolean) => ({ 'data-fill-chosen': chosen ? '' : undefined });
const PART = '[data-fill-part]';
const partOf = (element: Element) => (element as HTMLElement).dataset.fillPart as FillPart | undefined;

/** What the panel shows. `plot`: the height of the engine's box. `cut`: the legend shows some lines, and «+N» stands behind the last entry. */
export type PanelShown = {
  /** Of the lines that say how to use the chart, how many are shown, from the first. */
  hints: number;
  quiet: boolean;
  extra: boolean;
  plot: number;
  /** Minimum outer height (padding included) of the plot box, rounded down so that it never makes the panel scroll by itself. At its floor the panel scrolls instead of clipping the plot. */
  plotBox: number;
  cut?: { height: number; hidden: number; left: number; top: number; line: number };
  table?: { place: 'under' | 'instead'; height: number };
};

/** The box of an open table in a filled panel: under the plot at the height left for it, or in place of the plot and the legend. */
export function fittedTable(fit: PanelShown | null): CSSProperties | undefined {
  if (!fit?.table) return undefined;
  return fit.table.place === 'under'
    ? { flex: 'none', maxHeight: fit.table.height }
    : { flex: '1 1 0', minHeight: fit.table.height, maxHeight: 'none', contain: 'size' };
}

type Entry = { element: HTMLElement; left: number; right: number; top: number; bottom: number; title: boolean; keep?: boolean };
type SideList = { element: HTMLElement; paddingLeft: number; paddingTop: number; paddingBottom: number; entries: Entry[] };
type Natural = Omit<PanelParts, 'room'> & {
  /** The panel, without the least height that an undecided chart gives itself. */
  height: number;
  toolbar: number;
  list?: { element: HTMLElement; right: number; lines: Entry[][] };
  sideList?: SideList;
  tableMargin: number;
  plotPadding: number;
};

const px = (value: string) => Number.parseFloat(value) || 0;
const outerHeight = (element: Element, style: CSSStyleDeclaration) => element.getBoundingClientRect().height + px(style.marginTop) + px(style.marginBottom);
const inFlow = (style: CSSStyleDeclaration) => style.display !== 'none' && style.position !== 'absolute' && style.position !== 'fixed';

/** Free px between the last entry and «+N», and what the button adds to its number: padding and border. */
const MORE_GAP = 8;
const MORE_FRAME = 10;
const HIDDEN = 'data-legend-hidden';

/** The entries of the legend, through wrappers that have no box of their own. */
const entriesIn = (element: Element): HTMLElement[] => [...element.children].flatMap(child => {
  const style = getComputedStyle(child);
  if (style.display === 'contents') return entriesIn(child);
  return partOf(child) !== 'more' && inFlow(style) ? [child as HTMLElement] : [];
});

function readLines(list: HTMLElement): Entry[][] {
  const box = list.getBoundingClientRect();
  const lines: Entry[][] = [];
  let end = Infinity;
  for (const element of entriesIn(list)) {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    if (left < end - 1) lines.push([]);
    end = right;
    lines.at(-1)?.push({ element, left: left - box.left, right: right - box.left, top: top - box.top, bottom: bottom - box.top, title: element.tagName === 'STRONG' });
  }
  return lines;
}

/**
 * Every part as high as it is by itself at the present width: what gave way is put back for the reading, in one pass that ends before the browser
 * paints. Null where the chart has no plot, or where the panel is as high as its content, so that no height is there to divide.
 */
function readNatural(section: HTMLElement): Natural | null {
  const plot = section.querySelector<HTMLElement>('[data-fill-part="plot"]');
  if (!plot) return null;
  const held: { element: HTMLElement; css: string; hidden: HTMLElement['hidden']; scroll: number; srOnly: boolean }[] = [];
  const free = (element: HTMLElement, styles: Partial<CSSStyleDeclaration>, unhideSr = false) => {
    const srOnly = unhideSr && element.classList.contains('sr-only');
    held.push({ element, css: element.style.cssText, hidden: element.hidden, scroll: element.scrollTop, srOnly });
    element.hidden = false;
    if (srOnly) element.classList.remove('sr-only');
    Object.assign(element.style, styles);
  };
  try {
    free(section, { minHeight: '0' });
    const height = section.clientHeight;
    const child = [...section.children].find(each => each.contains(plot)) as HTMLElement;
    free(child, { marginBottom: `${height + 1000}px` });
    if (section.clientHeight !== height) return null;
    child.style.marginBottom = '';
    section.style.height = 'auto';
    for (let element = plot.parentElement; element && element !== section; element = element.parentElement) free(element, {});
    for (const element of section.querySelectorAll<HTMLElement>(PART)) {
      const part = partOf(element);
      if (part === 'plot') free(element, {});
      if (part === 'hint' || part === 'legend') free(element, { height: '', maxHeight: '' });
      if (part === 'quiet' || part === 'extra') free(element, { height: '', maxHeight: '' }, true);
      if (part === 'side') free(element, { height: 'auto', maxHeight: 'none' });
      if (part === 'slack') free(element, { height: 'auto' });
      if (part === 'table') free(element, { display: 'block', flex: 'none', maxHeight: '', minHeight: '', contain: '' });
    }
    const hints: number[] = [];
    let slack = 0;
    const read: Natural = { height, chosen: section.dataset.fillChosen !== undefined, toolbar: 0, kept: 0, hints, quiet: 0, extra: 0, legend: { lines: [], most: 0 }, tableMargin: 0, plotPadding: 0 };
    const walk = (parent: Element) => {
      for (const element of parent.children) {
        const style = getComputedStyle(element);
        const part = partOf(element);
        if (style.display !== 'contents' && !inFlow(style)) continue;
        if (part === undefined && (style.display === 'contents' || element.querySelector(PART))) { walk(element); continue; }
        if (part === 'more') continue;
        if (part === 'side') {
          const list = element as HTMLElement;
          for (const entry of list.querySelectorAll<HTMLElement>(`[${HIDDEN}]`)) entry.removeAttribute(HIDDEN);
          for (const entry of entriesIn(list)) entry.style.maxWidth = '';
          const box = list.getBoundingClientRect();
          const entries: Entry[] = entriesIn(list).map(entry => {
            const { left, right, top, bottom } = entry.getBoundingClientRect();
            const keep = entry.hasAttribute('data-chart-unit') || entry.hasAttribute('data-legend-keep');
            return { element: entry, left: left - box.left, right: right - box.left, top: top - box.top, bottom: bottom - box.top, title: entry.tagName === 'STRONG', keep };
          });
          const paddingBottom = px(style.paddingBottom);
          let protectedCount = 0;
          while (protectedCount < entries.length && entries[protectedCount]?.keep) protectedCount += 1;
          const protectedLast = protectedCount > 0 ? entries[protectedCount - 1] : undefined;
          const firstKey = entries[protectedCount];
          const second = entries[1];
          const first = entries[0];
          const gap = first && second ? Math.max(0, second.top - first.bottom) : 4;
          const moreLine = firstKey ? Math.max(16, firstKey.bottom - firstKey.top) : 16;
          const sideMin = protectedLast
            ? protectedLast.bottom + (firstKey ? gap + moreLine : 0) + paddingBottom
            : 0;
          const naturalSide = Math.max(outerHeight(list, style), list.scrollHeight, sideMin);
          if (naturalSide > 0) read.side = naturalSide;
          if (sideMin > 0) read.sideMin = sideMin;
          if (entries.length > 0) read.sideList = { element: list, paddingLeft: px(style.paddingLeft), paddingTop: px(style.paddingTop), paddingBottom, entries };
          continue;
        }
        if (part === 'plot') { read.plotPadding = px(style.paddingTop) + px(style.paddingBottom); continue; }
        if (part === 'legend') {
          const list = element as HTMLElement;
          const most = px(style.maxHeight) || Infinity;
          list.style.flex = list.style.maxHeight = 'none';
          for (const entry of list.querySelectorAll<HTMLElement>(`[${HIDDEN}]`)) entry.removeAttribute(HIDDEN);
          for (const entry of entriesIn(list)) entry.style.maxWidth = '';
          const whole = outerHeight(list, style);
          const lines = readLines(list);
          const heights = lines.map(line => Math.max(...line.map(entry => entry.bottom)) + px(style.paddingBottom));
          read.legend = { lines: [...heights.slice(0, -1), whole], most };
          read.list = { element: list, right: list.clientWidth - px(style.paddingRight), lines };
          continue;
        }
        if (part === 'extra-host') {
          const full = outerHeight(element, style);
          const extras = [...element.querySelectorAll<HTMLElement>('[data-fill-part="extra"]')];
          for (const extraEl of extras) extraEl.hidden = true;
          const base = outerHeight(element, style);
          for (const extraEl of extras) extraEl.hidden = false;
          read.kept += base;
          read.extra = (read.extra ?? 0) + Math.max(0, full - base);
          continue;
        }
        const size = outerHeight(element, style);
        if (part === 'toolbar') read.toolbar += size;
        else if (part === 'hint') hints.push(size);
        else if (part === 'quiet') read.quiet += size;
        else if (part === 'extra') read.extra = (read.extra ?? 0) + size;
        else if (part === 'instead') read.instead = (read.instead ?? 0) + size;
        else if (part === 'table') { read.table = size; read.tableMargin = px(style.marginTop) + px(style.marginBottom); }
        else if (part === 'slack') {
          // The region at the height its class gives it, and at the height of its text: the difference is lent.
          (element as HTMLElement).style.height = '';
          const full = outerHeight(element, style);
          read.kept += Math.min(size, full);
          slack += Math.max(0, full - size);
        } else read.kept += size;
      }
    };
    walk(section);
    if (read.toolbar >= height) return null;
    if (slack > 0) hints.push(slack);
    return read;
  } finally {
    for (const { element, css, hidden, scroll, srOnly } of held.reverse()) {
      element.style.cssText = css;
      element.hidden = hidden;
      if (srOnly) element.classList.add('sr-only');
      if (element.scrollTop !== scroll) element.scrollTop = scroll;
    }
  }
}

/** Shows the first `count` lines. Entries that would stand under «+N» go behind it too; the first of a line is shortened instead, so no line is empty. */
function cutLegend({ list, legend }: Natural, count: number): PanelShown['cut'] {
  if (!list) return undefined;
  const all = list.lines.flat();
  for (const { element } of all) { element.removeAttribute(HIDDEN); element.style.maxWidth = ''; }
  if (count >= list.lines.length) return undefined;
  const line = [...(list.lines[count - 1] ?? [])];
  const shown = new Set(list.lines.slice(0, count).flat());
  const font = elementTextFont(list.element);
  const drop = () => { const last = line.pop(); if (last) shown.delete(last); };
  for (;;) {
    // The title of a group with no entry left names nothing.
    while (line.length > 1 && line.at(-1)?.title) drop();
    const hidden = all.filter(entry => !entry.title && !shown.has(entry)).length;
    const width = Math.ceil(measureChartText(`+${hidden}`, font)) + MORE_FRAME;
    const last = line.at(-1);
    if (!last) return undefined;
    const most = list.right - width;
    if (last.right + MORE_GAP > most && line.length > 1) { drop(); continue; }
    if (last.right + MORE_GAP > most) last.element.style.maxWidth = `${Math.max(0, most - MORE_GAP - last.left)}px`;
    for (const entry of all) if (!shown.has(entry)) entry.element.setAttribute(HIDDEN, '');
    const top = Math.min(...line.map(entry => entry.top)); const bottom = Math.max(...line.map(entry => entry.bottom));
    return { height: legend.lines[count - 1] ?? 0, hidden, left: Math.min(last.right + MORE_GAP, most), top, line: bottom - top };
  }
}

/** Shows only whole items in a fitted side legend; protected entries (unit, colour ramp) never go behind «+N» or count in it. */
function cutSideLegend(sideList: SideList, plotHeight: number): PanelShown['cut'] {
  const { entries, paddingLeft, paddingTop, paddingBottom } = sideList;
  for (const { element } of entries) { element.removeAttribute(HIDDEN); element.style.maxWidth = ''; }
  const first = entries[0];
  const last = entries.at(-1);
  if (!first || !last || last.bottom + paddingBottom <= plotHeight + 0.5) return undefined;
  let protectedCount = 0;
  while (protectedCount < entries.length && entries[protectedCount]?.keep) protectedCount += 1;
  if (protectedCount >= entries.length) return undefined;
  const keyEntry = entries[protectedCount] ?? first;
  const moreLine = Math.max(16, keyEntry.bottom - keyEntry.top);
  const second = entries[1];
  const gap = second ? Math.max(0, second.top - first.bottom) : 4;
  let count = protectedCount;
  while (count < entries.length - 1) {
    const entry = entries[count];
    if (!entry || entry.bottom + gap + moreLine + paddingBottom > plotHeight + 0.5) break;
    count += 1;
  }
  while (count > protectedCount && entries[count - 1]?.title) count -= 1;
  for (let i = count; i < entries.length; i += 1) if (!entries[i]?.keep) entries[i]?.element.setAttribute(HIDDEN, '');
  const hidden = entries.slice(count).filter(entry => !entry.title && !entry.keep).length;
  if (hidden === 0) return undefined;
  const shownLast = count > 0 ? entries[count - 1] : undefined;
  const top = shownLast ? shownLast.bottom + gap : paddingTop;
  return { height: plotHeight, hidden, left: paddingLeft, top, line: moreLine };
}

const same = (a: PanelShown | null, b: PanelShown | null) => JSON.stringify(a) === JSON.stringify(b);

const REMOVABLE_FOCUS = '[data-fill-part="legend"],[data-fill-part="side"],[data-fill-part="hint"],[data-fill-part="quiet"],[data-fill-part="extra"],[data-fill-tip],[data-fill-popover-trigger]';
const isFitNode = (node: Node) => node instanceof Element && (partOf(node) === 'more' || node.hasAttribute('data-fill-tip'));

/** True when `target` is inside something the fit could hide or unmount: legend keys, «+N» / «주석 N» and their popovers, a hint, a tip (including docked), or the idle summary (#4560 C1). */
function isHeldTarget(section: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Element) || target === document.body) return false;
  if (section.contains(target) && target.closest(REMOVABLE_FOCUS)) return true;
  const tipId = section.dataset.fillTipId;
  if (tipId && target.closest(`[data-fill-tip="${tipId}"]`)) return true;
  for (const trigger of section.querySelectorAll('[data-fill-part="more"],[data-fill-popover-trigger]')) {
    const popoverId = trigger.getAttribute('aria-controls');
    if (popoverId && document.getElementById(popoverId)?.contains(target)) return true;
  }
  return false;
}

/** The panel's own height without `min-h-min`, so a chart whose plot hit its floor still reads the panel height rather than its own overflow. */
function panelHeight(section: HTMLElement): number {
  const prev = section.style.minHeight;
  section.style.minHeight = '0';
  const height = section.clientHeight;
  section.style.minHeight = prev;
  return height;
}

/** Reads the parts when the width or a text changes, and divides the height when that changes. A hidden panel keeps what it had. */
function watchPanel(section: HTMLElement, initial: { visible: boolean; fonts: number; axes: boolean }, show: (next: PanelShown | null) => void) {
  let natural: Natural | null = null;
  let [width, height] = [0, 0];
  let changed = true;
  let deferred = false;
  let hasFit = false;
  let { visible, fonts, axes } = initial;
  const read = (now: boolean, force = false) => {
    changed ||= now;
    if (!visible) return;
    if (!force && hasFit && isHeldTarget(section, document.activeElement)) { deferred = true; return; }
    deferred = false;
    const [nextWidth, nextHeight] = [section.clientWidth, panelHeight(section)];
    if (nextWidth === 0 || nextHeight === 0 || (!changed && nextWidth === width && nextHeight === height)) return;
    const reread = changed || nextWidth !== width || !natural;
    if (reread) natural = readNatural(section);
    changed = false;
    [width, height] = [nextWidth, nextHeight];
    if (!natural) { hasFit = false; show(null); return; }
    if (reread) height = natural.height;
    const { hints, quiet, lines, extra, plot, table, tableHeight = 0 } = panelFit({ ...natural, axes: axes ? AXIS_LINES : 0, room: Math.max(0, height - natural.toolbar) });
    const cut = natural.sideList ? cutSideLegend(natural.sideList, plot) : cutLegend(natural, lines);
    hasFit = true;
    show({
      hints, quiet, extra, plot: Math.max(0, Math.round(plot - natural.plotPadding)), plotBox: Math.max(0, Math.floor(plot)), ...(cut && { cut }),
      ...(table && { table: { place: table, height: Math.max(0, Math.floor(tableHeight - natural.tableMargin)) } }),
    });
  };
  const onFocusOut = (event: FocusEvent) => {
    if (!deferred) return;
    if (isHeldTarget(section, event.relatedTarget)) return;
    deferred = false;
    read(false, true);
  };
  // The plot draws by itself and never changes what stands around it; adding/removing «+N» or a hints-only tip by the fit itself must not re-measure (#4560 B2).
  const outside = ({ target, type, addedNodes, removedNodes }: MutationRecord) => {
    if ((target instanceof Element ? target : target.parentElement)?.closest('[data-fill-part="plot"],[data-fill-part="more"],[data-fill-tip]')) return false;
    if (type === 'childList' && (addedNodes.length > 0 || removedNodes.length > 0)
      && [...addedNodes].every(isFitNode) && [...removedNodes].every(isFitNode)) return false;
    return true;
  };
  const changes = new MutationObserver(records => { if (records.some(outside)) read(true); });
  changes.observe(section, { childList: true, characterData: true, subtree: true, attributeFilter: ['data-fill-chosen'] });
  const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => { read(false); });
  sizes?.observe(section);
  if (section.parentElement) sizes?.observe(section.parentElement);
  const leaveDock = observeDockPanelGeometry(section, { fill() { read(false); } });
  document.addEventListener('focusout', onFocusOut);
  if (visible) read(true);
  return {
    section,
    sync(next: { visible: boolean; fonts: number; axes: boolean }) {
      const becameVisible = !visible && next.visible;
      const dirty = next.fonts !== fonts || next.axes !== axes || changes.takeRecords().some(outside);
      visible = next.visible;
      fonts = next.fonts;
      axes = next.axes;
      if (dirty) changed = true;
      if (visible && (becameVisible || dirty)) read(false);
    },
    stop() { document.removeEventListener('focusout', onFocusOut); changes.disconnect(); sizes?.disconnect(); leaveDock?.(); },
  };
}

/**
 * What a chart that fills its panel shows at this height (06 §16.15). Null while nothing is decided: for a chart that does not fill a panel, one
 * whose menu declares its least height, and a panel as high as its content. The first answer comes in the commit the chart mounts in, before
 * its engine starts, and every later one before the engine resizes, so the plot is drawn once.
 */
export function usePanelFit(section: RefObject<HTMLElement | null>, enabled: boolean, axes: boolean): PanelShown | null {
  const visible = useContext(WorkspacePanelVisibleContext);
  const fonts = useChartFontGeneration({ enabled });
  const [shown, setShown] = useState<PanelShown | null>(null);
  const watch = useRef<ReturnType<typeof watchPanel> | null>(null);
  useLayoutEffect(() => {
    const node = enabled ? section.current : null;
    const now = watch.current;
    if (now && now.section === node) { now.sync({ visible, fonts, axes }); return; }
    now?.stop();
    const show = (next: PanelShown | null) => { setShown(previous => same(previous, next) ? previous : next); };
    watch.current = node && watchPanel(node, { visible, fonts, axes }, show);
    if (!node) show(null);
  });
  useLayoutEffect(() => () => { watch.current?.stop(); watch.current = null; }, []);
  return enabled ? shown : null;
}
