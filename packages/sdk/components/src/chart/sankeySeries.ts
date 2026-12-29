import * as echarts from 'echarts/core';
import { SankeyChart } from 'echarts/charts';

/** One mark to outline, by its place in the `data` or `links` of the series. In the option: `series.outlines`. */
export type SankeyOutline = { dataType: 'node' | 'edge'; dataIndex: number; style: { stroke: string; lineWidth: number; opacity: number } };

type Installer = Extract<Parameters<typeof echarts.use>[0], (...args: never[]) => void>;
type Mark = ReturnType<typeof echarts.graphic.makePath>;
/** The outlines of a drawing by mark, held by the group of the marks: a redraw empties that group but keeps it. */
const held = new WeakMap<object, Map<string, Mark>>();

/**
 * Draws the outlines on the shapes that the engine laid out, last in their group: over the marks of their own kind and under the words. A redraw puts
 * an outline that is there already back in its place, so it makes no shape. Silent: an outline takes no pointer from the mark beside it.
 */
const outlines: Installer = registers => {
  registers.registerUpdateLifecycle('series:afterupdate', ecModel => {
    for (const series of ecModel.getSeriesByType('sankey')) {
      const asked = (series.option as { outlines?: readonly SankeyOutline[] }).outlines ?? [];
      const group = series.getData().getItemGraphicEl(0)?.parent;
      if (!group) continue;
      const before = held.get(group);
      const now = new Map<string, Mark>();
      for (const { dataType, dataIndex, style } of asked) {
        const mark = series.getData(dataType).getItemGraphicEl(dataIndex) as Mark | undefined;
        if (!mark) continue;
        const key = `${dataType}-${dataIndex}`;
        const outline = before?.get(key) ?? new (mark.constructor as new (options: { silent: boolean }) => Mark)({ silent: true });
        outline.attr({ shape: { ...mark.shape }, style: { ...style, fill: 'none' }, z: mark.z, zlevel: mark.zlevel, z2: mark.z2 });
        group.add(outline);
        now.set(key, outline);
      }
      held.set(group, now);
    }
  });
};

/** Called by the chunk that needs it. A bare `import './sankeySeries'` is dropped from a production build: the package declares only CSS as side effects. */
export function registerSankeySeries(): void {
  echarts.use([SankeyChart, outlines]);
}
