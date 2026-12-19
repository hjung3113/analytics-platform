import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as EChartsCore from 'echarts/core';

type Measure = (text: string, font?: string) => { width: number };
const engine = vi.hoisted(() => ({ setPlatformAPI: vi.fn<(api: { measureText: Measure }) => void>() }));
vi.mock('echarts/core', () => engine);

class Context2D { font = ''; measureText = vi.fn((text: string) => ({ width: text.length * 7 })); }

// The module keeps its installed state, so each test loads its own copy.
const install = async () => { (await import('../chartEngineText')).installChartEngineText(); };

beforeEach(() => { vi.resetModules(); engine.setPlatformAPI.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A 2d context whose ideograph is narrower than its font size. */
class NarrowIdeograph extends Context2D {
  override measureText = vi.fn((text: string) => ({ width: Number(/([\d.]+)px/.exec(this.font)![1]) * (text === '国' ? 5 / 7 : 0.5 * text.length) }));
}
async function installed(context: Context2D) {
  vi.stubGlobal('CanvasRenderingContext2D', Context2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  await install();
  return engine.setPlatformAPI.mock.calls[0]![0];
}

it('measures the wide glyph once per family, scales it by size, and measures every other text in its font', async () => {
  const context = new NarrowIdeograph();
  const { measureText } = await installed(context);
  expect(measureText('国', '14px Pretendard').width).toBeCloseTo(10);
  expect(measureText('国', 'bold 28px Pretendard').width).toBeCloseTo(20);
  expect(context.measureText).toHaveBeenCalledOnce();
  measureText('国', '14px Other');
  expect(context.measureText).toHaveBeenCalledTimes(2);
  expect(measureText('Pump', '12px Pretendard').width).toBe(24);
  expect(context.font).toBe('12px Pretendard');
});

it('keeps the engine wrapping by the real width where an ideograph is narrower than the font size', async () => {
  const echarts = await vi.importActual<typeof EChartsCore>('echarts/core');
  echarts.setPlatformAPI(await installed(new NarrowIdeograph()) as never);
  const height = (text: string, width: number) => new echarts.graphic.Text({ style: { text, width, overflow: 'break', font: '14px Wrapped' } }).getBoundingRect().height;
  expect(height('장비', 22)).toBeCloseTo(10);
  expect(height('장비', 15)).toBeCloseTo(20);
});

it('leaves the engine its own estimate without a 2d context', async () => {
  vi.stubGlobal('CanvasRenderingContext2D', Context2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  await install();
  expect(engine.setPlatformAPI).not.toHaveBeenCalled();
});
