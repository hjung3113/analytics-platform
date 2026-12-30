import { cleanup, render, waitFor } from '@testing-library/react';
import { EChart, type EChartProps } from '@ap/components';
import { I18nProvider } from '@ap/kernel';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { expect, it, vi } from 'vitest';

const INITIAL_WIDTH = 640;
const OMITTED_WIDTH = 480;
const RETURNED_WIDTH = 650;
const HEIGHT = 240;
const EXIT_MS = 250;
const RETURN_MS = 100;
const EXIT_FILL = '#12805c';
const RETURNED_FILL = '#962eae';

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof echarts>();
  return {
    ...actual,
    init: (element: HTMLElement, theme: string | object) =>
      actual.init(element, theme, { renderer: 'svg', width: INITIAL_WIDTH, height: HEIGHT }),
  };
});

// The mount itself loads the chart chunk, with no preload, so a chart that never becomes ready fails here. A busy runner can take over 5 s to load it.
const READY_MS = 45_000;

it('verifies custom exit and return in installed SDK', { timeout: 60_000 }, async () => {
  echarts.use([SVGRenderer]);
  vi.useFakeTimers({ toFake: ['Date'] });
  let chart: Parameters<NonNullable<EChartProps['onReady']>>[0] | undefined;
  try {
    render(<I18nProvider><EChart ariaLabel="Installed custom chart" onReady={instance => { chart = instance; }} option={{
      baseOption: {
        animation: true, animationDuration: 0,
        series: [{
          id: 'installed-custom', type: 'custom', coordinateSystem: 'none', data: [1],
          renderItem: (_params: unknown, api: { getWidth(): number }) => {
            const width = api.getWidth();
            const stay = { type: 'rect', name: 'stay', shape: { x: 10, y: 10, width: 10, height: 10 } };
            const leaving = {
              type: 'rect', name: 'exit', shape: { x: 85, y: 10, width: 10, height: 10 },
              style: { fill: EXIT_FILL, opacity: 1, leaveTo: { opacity: 0.4 } },
              updateAnimation: { duration: EXIT_MS, easing: 'linear' },
            };
            const returned = {
              type: 'rect', name: 'exit', shape: { x: 98, y: 10, width: 10, height: 10 },
              style: { fill: RETURNED_FILL },
            };
            const children = [stay];
            if (width === INITIAL_WIDTH) children.push(leaving);
            if (width === RETURNED_WIDTH) children.push(returned);
            return { type: 'group', $mergeChildren: 'byName', children };
          },
        }],
      },
    }} /></I18nProvider>);
    await waitFor(() => expect(chart).toBeDefined(), { timeout: READY_MS });
    const instance = chart!;
    expect(instance.getOption()).toMatchObject({ useUTC: true, textStyle: { fontFamily: expect.any(String) } });

    const animation = instance.getZr().animation;
    animation.stop();
    const advance = (ms: number) => {
      animation.update();
      vi.setSystemTime(Date.now() + ms);
      animation.update();
    };
    const marks = (fill: string) => new DOMParser().parseFromString(instance.renderToSVGString(), 'image/svg+xml')
      .querySelectorAll(`[fill="${fill}"]`);
    expect(marks(EXIT_FILL)).toHaveLength(1);
    instance.resize({ width: OMITTED_WIDTH, height: HEIGHT });
    advance(RETURN_MS);
    expect(marks(EXIT_FILL)).toHaveLength(1);
    expect(marks(EXIT_FILL)[0]?.getAttribute('fill-opacity')).toMatch(/^0\./);

    instance.resize({ width: RETURNED_WIDTH, height: HEIGHT });
    advance(EXIT_MS);
    expect(marks(EXIT_FILL)).toHaveLength(0);
    expect(marks(RETURNED_FILL)).toHaveLength(1);
    expect(marks(RETURNED_FILL)[0]?.getAttribute('d')).toMatch(/^M98 /);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});
