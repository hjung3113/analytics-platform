import { describe, expect, it } from 'vitest';
import { chartFontFamily, chartMarkFontSize } from '../chartMarks';
import { measureChartText } from '../chartTextMeasure';
import { layoutSankey } from '../sankeyLayout';
import { buildSankey, readSankey } from '../sankeyModel';
import { sankeyColors, sankeyColumns, sankeyOption } from '../sankeyOption';
import type { SankeySpec } from '../sankeySpec';
import { sankeyText } from '../sankeyText';

const labels = (label: string, lang: 'ko' | 'en') => {
  const spec: SankeySpec = { kind: 'sankey', items: [{ id: 'hub', label: '허브' }, { id: 'out', label: '출하' }], parts: { label },
    paths: ['1', '3', '12'].map(part => ({ steps: [{ item: 'hub', part }, 'out', 'hub', 'out', 'hub', 'out'], value: 1_234_567 })) };
  const graph = buildSankey(readSankey(spec), { maxSteps: 6, maxItems: 8, minShare: 0, isSplit: ({ item, step }) => item === 'hub' && step === 1 });
  const columns = sankeyColumns(graph, 0);
  const { option } = sankeyOption({ graph, layout: layoutSankey(graph, 440), columns, text: sankeyText(graph, spec, lang, 'wafers'), colorOf: sankeyColors(spec),
    ribbon: 'quiet', highlight: null, litKey: null, activeKey: null, pinnedKey: null, focusKey: null, overlap: () => undefined });
  const [{ data }] = option.series as [{ data: { depth: number; label: { formatter: string } }[] }];
  const drawn = data.filter(({ depth }) => depth === 0).map(node => node.label.formatter.replace(/\{\w+\|([^}]*)\}/g, '$1'));
  for (const words of drawn) expect(measureChartText(words, { fontFamily: chartFontFamily(), fontSize: chartMarkFontSize(), fontWeight: 400 }), words).toBeLessThanOrEqual(columns.label);
  return drawn;
};

describe('sankey labels in the narrowest column', () => {
  it.each(['ko', 'en'] as const)('names every part of a split item in full before its numbers (%s)', lang => {
    expect(labels('Slot', lang)).toEqual([expect.stringMatching(/^Slot 1(\s|$)/), expect.stringMatching(/^Slot 3(\s|$)/), expect.stringMatching(/^Slot 12(\s|$)/)]);
  });
  it('falls back to the id when what a part is called takes the room', () => {
    expect(labels('Processing chamber', 'en').map(name => name.split(' ')[0])).toEqual(['1', '3', '12']);
  });
});
