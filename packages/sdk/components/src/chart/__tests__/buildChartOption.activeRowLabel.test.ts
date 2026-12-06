import { describe, expect, it } from 'vitest';
import { buildChartOption } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';

type Axis = { axisLabel: { formatter?: (key: string) => string; rich?: { active?: object } } };

describe('horizontal active row label (#3608)', () => {
  it('defines the active style for every row label it marks active, an empty-string category included', () => {
    const option = buildChartOption(baselineInput({
      categories: ['', 'R1'], activeCategory: '', categoryOther: { key: 'other', label: '기타', groupLabel: '기타 항목' },
    })) as unknown as { yAxis: Axis };
    const { formatter, rich } = option.yAxis.axisLabel;
    expect(formatter!('')).toBe('{active|}');
    expect(rich?.active).toBeDefined();
  });
});
