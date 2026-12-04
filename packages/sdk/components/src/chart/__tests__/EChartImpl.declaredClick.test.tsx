import type { ReactNode } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';

// The shared engine seam replaces `echarts/core` and hands back each chart's engine event handlers (#3579, #3585).
const probe = await vi.hoisted(async () => (await import('../../testing-engines')).mockEchartsCanvas());
const { default: EChartImpl } = await import('../EChartImpl');

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const drawn = { series: [{ id: 'a', type: 'line' as const, data: [[1, 2]] }] };
const declared = (child: ReactNode) => <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>{child}</DeclaredQueryPanelContext.Provider>;

describe('declared panel skips an equal drawing (#3094)', () => {
  it('skips setOption for equal inputs and still calls the latest click handler', () => {
    // prefersReducedMotion reads window.matchMedia at every setOption.
    vi.stubGlobal('matchMedia', vi.fn().mockImplementation(() => ({ matches: false })));
    const first = vi.fn();
    const second = vi.fn();
    const before = probe.options.length;
    const { container, rerender } = render(declared(<EChartImpl option={drawn} onEvents={{ click: first }} ariaLabel="plot" />));
    const calls = probe.options.length;
    expect(calls).toBeGreaterThan(before);
    rerender(declared(<EChartImpl option={{ series: [{ id: 'a', type: 'line', data: [[1, 2]] }] }} onEvents={{ click: second }} ariaLabel="plot" />));
    expect(probe.options).toHaveLength(calls);
    const events = [...probe.handlers].find(([element]) => container.contains(element))?.[1];
    events?.get('click')?.({});
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });
});
