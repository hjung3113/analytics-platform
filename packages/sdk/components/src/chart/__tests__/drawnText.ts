import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
// Registers what every chart registers: series, components and the text layout.
import '../EChartImpl';
import { baseTextStyle } from '../EChart';
import { setChartTextMeasurer } from '../chartTextMeasure';

echarts.use([SVGRenderer]);

export type Box = { x: number; y: number; width: number; height: number };
type Element = { type: string; anid?: string; ignore?: boolean; invisible?: boolean; parent?: Element; style: { text?: string; fill?: string }; transform?: number[] | null; getBoundingRect: () => Box & { clone: () => Box & { applyTransform: (matrix: number[]) => void } } };
export type DrawnText = { text: string; box: Box; fill?: string; /** The place on its axis of an axis label. */ index?: number };
export type Drawing = { plot: Box; columns: DrawnText[]; rows: DrawnText[]; marks: DrawnText[]; bars: Box[]; width: number; height: number };
type Engine = { getModel: () => { getComponent: (type: string) => { coordinateSystem: { getRect: () => Box } }; eachSeries: (visit: (series: { subType: string; id: string; get: (key: string) => unknown; getData: () => { each: (visit: (index: number) => void) => void; getItemLayout: (index: number) => Box | undefined; getRawIndex: (index: number) => number } }) => void) => void } };

/** Every text the chart measured. */
export const measured: string[] = [];
export const widthOf = (text: string) => [...text].reduce((sum, letter) => sum + (letter === '\u200b' ? 0 : letter === '·' ? 3 : letter.charCodeAt(0) > 255 ? 12 : 7), 0);
/** One width for the fitting and for the renderer. `setPlatformAPI` cannot be undone, so a file that calls this owns it. */
export function installTestMeasure() {
  echarts.setPlatformAPI({ measureText: text => ({ width: widthOf(text) }) });
  setChartTextMeasurer(text => { measured.push(text); return widthOf(text); });
}

export const overlaps = (a: Box, b: Box, slack = 0.01) => a.x < b.x + b.width - slack && b.x < a.x + a.width - slack && a.y < b.y + b.height - slack && b.y < a.y + a.height - slack;
export const within = (box: Box, room: Box, slack = 0.01) => box.x >= room.x - slack && box.y >= room.y - slack && box.x + box.width <= room.x + room.width + slack && box.y + box.height <= room.y + room.height + slack;
const union = (a: Box, b: Box): Box => { const x = Math.min(a.x, b.x); const y = Math.min(a.y, b.y); return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }; };

export function engineFor(width: number, height: number) {
  return echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
}
export const rooted = (option: EChartsCoreOption): EChartsCoreOption => ({ textStyle: { ...baseTextStyle }, animation: false, ...option });

/** What stands on the canvas now: the texts with the box of their ink, and the bars. */
export function read(chart: echarts.ECharts): Drawing {
  const model = (chart as unknown as Engine).getModel();
  const { x, y, width, height } = model.getComponent('grid').coordinateSystem.getRect();
  const plot = { x, y, width, height };
  const texts = new Map<Element, DrawnText>();
  for (const element of chart.getZr().storage.getDisplayList(true) as unknown as Element[]) {
    if (element.type !== 'tspan' || element.ignore || element.invisible || !element.style.text) continue;
    const owner = element.parent ?? element;
    const box = element.getBoundingRect().clone();
    if (element.transform) box.applyTransform(element.transform);
    const line = { x: box.x, y: box.y, width: box.width, height: box.height };
    const drawn = texts.get(owner);
    if (drawn) { drawn.text += `\n${element.style.text}`; drawn.box = union(drawn.box, line); }
    else texts.set(owner, { text: element.style.text, box: line, fill: element.style.fill, ...(owner.anid?.startsWith('label_') ? { index: Number(owner.anid.slice(6)) } : {}) });
  }
  const bars: Box[] = [];
  model.eachSeries(series => {
    if (series.subType !== 'bar') return;
    const data = series.getData();
    data.each(index => {
      const bar = data.getItemLayout(index);
      if (bar && Number.isFinite(bar.width) && Number.isFinite(bar.height)) bars.push({ x: Math.min(bar.x, bar.x + bar.width), y: Math.min(bar.y, bar.y + bar.height), width: Math.abs(bar.width), height: Math.abs(bar.height) });
    });
  });
  const all = [...texts.values()];
  const labels = all.filter(text => text.index !== undefined).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return {
    plot, bars, width: chart.getWidth(), height: chart.getHeight(),
    columns: labels.filter(({ box }) => box.y >= y + height), rows: labels.filter(({ box }) => box.x + box.width <= x), marks: all.filter(text => text.index === undefined),
  };
}

export function draw(option: EChartsCoreOption, width: number, height: number): Drawing {
  const chart = engineFor(width, height);
  try {
    chart.setOption(rooted(option));
    return read(chart);
  } finally { chart.dispose(); }
}
