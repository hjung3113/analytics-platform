import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChartFrame } from '../AnalysisChartFrame';

const spy = vi.hoisted(() => ({ selectItemCalls: 0 }));

vi.mock('../EChartImpl', () => ({ default: () => <div role="img" aria-label="plot" /> }));
vi.mock('react/jsx-dev-runtime', async importOriginal => {
  const actual = await importOriginal<typeof import('react/jsx-dev-runtime')>();
  const { SelectItem } = await import('@ap/ui');
  return {
    ...actual,
    jsxDEV: (...args: Parameters<typeof actual.jsxDEV>) => {
      if (args[0] === SelectItem) spy.selectItemCalls += 1;
      return actual.jsxDEV(...args);
    },
  };
});

afterEach(() => {
  cleanup();
  spy.selectItemCalls = 0;
});

describe('Item 5: closed range editor does not build its SelectItem options', () => {
  const categories = Array.from({ length: 64 }, (_, i) => `UNIT-${String(i + 1).padStart(3, '0')}`);
  const series = [{ id: 's1', color: 'chart-blue' as const, name: 'S1', points: categories.map((x, i) => [x, i + 1] as [string, number]) }];

  it('builds 0 SelectItem elements while closed and builds them when opened', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <AnalysisChartFrame
          chartId="lazy-range-editor"
          title="Lazy Range"
          unit="ms"
          xType="category"
          series={series}
        />
      </I18nProvider>,
    );

    // While the range editor popover is closed, no SelectItem elements may be created.
    expect(spy.selectItemCalls).toBe(0);

    // Clicking the Brush button opens the range editor popover and renders the Select controls.
    await user.click(screen.getByRole('button', { name: '구간 선택' }));
    expect(screen.getByRole('group', { name: '시작과 끝으로 구간 선택' })).toBeInTheDocument();
    expect(spy.selectItemCalls).toBeGreaterThanOrEqual(categories.length * 2);
  });
});
