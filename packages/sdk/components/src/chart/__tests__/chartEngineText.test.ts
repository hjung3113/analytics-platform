import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Measure = (text: string, font?: string) => { width: number };
const engine = vi.hoisted(() => ({ setPlatformAPI: vi.fn<(api: { measureText: Measure }) => void>() }));
vi.mock('echarts/core', () => engine);

class Context2D { font = ''; measureText = vi.fn((text: string) => ({ width: text.length * 7 })); }

// The module keeps its installed state, so each test loads its own copy.
const install = async () => { (await import('../chartEngineText')).installChartEngineText(); };

beforeEach(() => { vi.resetModules(); engine.setPlatformAPI.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('answers the line-height glyph from the font size and measures every other text in its font', async () => {
  const context = new Context2D();
  vi.stubGlobal('CanvasRenderingContext2D', Context2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  await install();
  const { measureText } = engine.setPlatformAPI.mock.calls[0]![0];
  expect(measureText('国', 'bold 13.5px Pretendard').width).toBe(13.5);
  expect(context.measureText).not.toHaveBeenCalled();
  expect(measureText('Pump', '12px Pretendard').width).toBe(28);
  expect(context.font).toBe('12px Pretendard');
});

it('leaves the engine its own estimate without a 2d context', async () => {
  vi.stubGlobal('CanvasRenderingContext2D', Context2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  await install();
  expect(engine.setPlatformAPI).not.toHaveBeenCalled();
});
