import '@ap/components';
import { format } from 'echarts/core';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.restoreAllMocks(); });

it('takes the height of a line from the font size in the installed SDK', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ font: '', measureText: () => ({ width: 100 }) } as unknown as CanvasRenderingContext2D);
  expect(format.getTextRect('Alpha', '12px sans-serif').height).toBe(12);
});
