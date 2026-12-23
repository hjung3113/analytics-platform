import { afterEach, describe, expect, it } from 'vitest';
import { chartFontFamily, chartMarkFontSize } from '../chartMarks';
import { measureChartText, setChartTextMeasurer } from '../chartTextMeasure';
import { layoutSankey } from '../sankeyLayout';
import { buildSankey, readSankey, type SankeyNode } from '../sankeyModel';
import { fitSankey, sankeyColors, sankeyColumns, sankeyLabels, sankeyNames, sankeyOption, type SankeyLabels } from '../sankeyOption';
import type { SankeySpec } from '../sankeySpec';
import { sankeyText } from '../sankeyText';

/** A fixed narrow column, whatever its words need: what gives way in it is the subject here. */
const NARROW = 124;
const plain = (words: string) => words.replace(/\{\w+\|([^}]*)\}/g, '$1');
const widthOf = (words: string) => measureChartText(words, { fontFamily: chartFontFamily(), fontSize: chartMarkFontSize(), fontWeight: 400 });
type Drawing = { split?: (item: string, step?: number) => boolean; width?: number; maxSteps?: number; maxItems?: number };
const draw = (given: Omit<SankeySpec, 'kind'>, { split = () => false, width, maxSteps = 60, maxItems = 8 }: Drawing = {}) => {
  // The menu writes the unit in its own format, so a drawn value ends in it (#4605).
  const spec = { kind: 'sankey', ...given, valueFormat: value => `${given.valueFormat?.(value) ?? value} 건` } as SankeySpec;
  const graph = buildSankey(readSankey(spec), { maxSteps, maxItems, minShare: 0, isSplit: ({ item, step }) => split(item, step) });
  const columns = sankeyColumns(graph, width ?? NARROW * (Math.max(...graph.nodes.map(node => node.column)) + 1));
  const text = sankeyText(graph, spec, 'ko', '');
  const { option } = sankeyOption({ graph, layout: layoutSankey(graph, 440), columns, text, colorOf: sankeyColors(spec),
    ribbon: 'quiet', highlight: null, litKey: null, activeKey: null, pinnedKey: null, focusKey: null, overlap: () => undefined });
  const [{ data }] = option.series as [{ data: { depth: number; label: { formatter: string } }[] }];
  const names = (option.graphic as { id: string; style: { text: string } }[]).filter(({ id }) => id.startsWith('name-')).map(({ style }) => plain(style.text));
  return { graph, text, room: columns.label, names, at: (column: number) => data.filter(({ depth }) => depth === column).map(node => plain(node.label.formatter)), all: data.map(node => plain(node.label.formatter)) };
};

const labels = (label: string, lang: 'ko' | 'en') => {
  const spec: SankeySpec = { kind: 'sankey', items: [{ id: 'hub', label: '허브' }, { id: 'out', label: '출하' }], parts: { label },
    paths: ['1', '3', '12'].map(part => ({ steps: [{ item: 'hub', part }, 'out', 'hub', 'out', 'hub', 'out'], value: 1_234_567 })), valueFormat: value => `${value.toLocaleString('en-US')} wafers` };
  const graph = buildSankey(readSankey(spec), { maxSteps: 6, maxItems: 8, minShare: 0, isSplit: ({ item, step }) => item === 'hub' && step === 1 });
  const columns = sankeyColumns(graph, NARROW * 6);
  const { option } = sankeyOption({ graph, layout: layoutSankey(graph, 440), columns, text: sankeyText(graph, spec, lang, ''), colorOf: sankeyColors(spec),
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

describe('sankey labels: one bounded line', () => {
  it('bounds a long list of visits in the last column and keeps the whole list in words', () => {
    const steps = (repeats: number) => [...Array.from({ length: repeats }, () => 'a'), ...Array.from({ length: 31 - repeats }, () => 'x'), 'a'];
    const { graph, text, room, at } = draw({ items: [{ id: 'a', label: 'A' }, { id: 'x', label: 'X' }], paths: Array.from({ length: 16 }, (_, i) => ({ steps: steps(i * 2), value: 1 })) });
    const [label = ''] = at(31);
    expect(widthOf(label), label).toBeLessThanOrEqual(room);
    expect(label).toMatch(/^A · .*…$/);
    const last = graph.nodes.find(node => node.column === 31)!;
    expect(text.name(last)).toMatch(/29.*번째$/);
    expect(text.describe(last.key).join(' ')).toContain(text.name(last));
  });
  it('draws one line whatever line breaks the host gives', () => {
    const { all, names } = draw({ items: [{ id: 'a', label: '가람\n둘째 줄' }, { id: 'b', label: '나루\r\n끝' }], parts: { label: 'Slot\n번호' }, valueFormat: value => `${value}\n`,
      paths: [{ steps: [{ item: 'a', part: '1\n2' }, 'b'], value: 3 }, { steps: [{ item: 'a', part: '3' }, 'b'], value: 3 }] }, { split: item => item === 'a', width: 900 });
    expect([...all, ...names].join('|')).not.toMatch(/[\n\r]/);
    expect(names).toEqual([expect.stringContaining('가람 둘째 줄')]);
  });
  it('draws nothing where not one letter fits', () => {
    const spec = { kind: 'sankey', items: [{ id: 'a', label: '가람' }], paths: [{ steps: ['a'], value: 1 }] } as SankeySpec;
    const graph = buildSankey(readSankey(spec), { maxSteps: 6, maxItems: 8, minShare: 0, isSplit: () => false });
    const { option } = sankeyOption({ graph, layout: layoutSankey(graph, 440), columns: { ...sankeyColumns(graph, NARROW), label: 10 }, text: sankeyText(graph, spec, 'ko', '건'), colorOf: sankeyColors(spec),
      ribbon: 'quiet', highlight: null, litKey: null, activeKey: null, pinnedKey: null, focusKey: null, overlap: () => undefined });
    expect((option.series as [{ data: { label: { formatter: string } }[] }])[0].data.map(({ label }) => label.formatter)).toEqual(['']);
  });
});

describe('sankey labels: what gives way', () => {
  const long = '누리 정밀 후처리 보조 구간';
  const two = (second: string) => draw({ items: [{ id: 'a', label: long }, { id: 'b', label: second }], paths: [{ steps: ['a', 'b'], value: 59 }] }, { width: 280 });
  it('shortens the end of an item name to keep its value', () => {
    expect(two('출하').at(0)).toEqual([expect.stringMatching(/^누리.*…  59 건$/)]);
  });
  it('keeps the name and drops the value when the short form fits another item', () => {
    const [label] = two('누리 정밀 검사 구간').at(0);
    expect(label).toMatch(/^누리 정밀 후.*…$/);
    expect(label).not.toContain('59 건');
  });
  it('shows a share on every part of an item or on none', () => {
    const split = (width: number) => draw({ items: [{ id: 'a', label: '가람' }, { id: 'b', label: '나루' }], parts: { label: 'Slot' },
      paths: [['1', 86_000], ['2', 5], ['3', 46_000]].map(([id, value]) => ({ steps: [{ item: 'a', part: String(id) }, 'b'], value: Number(value) })) }, { split: item => item === 'a', width }).at(0).map(label => label.includes('%'));
    expect(split(900)).toEqual([true, true, true]);
    const seen = Array.from({ length: 40 }, (_, i) => split(250 + i * 10));
    expect(seen.some(shares => shares.every(shown => !shown))).toBe(true);
    for (const shares of seen) expect(new Set(shares).size).toBe(1);
  });
});

describe('sankey labels: a short name names one thing', () => {
  const line = 'Production processing line '.repeat(6);
  const items = (names: string[]) => draw({ items: names.map((label, i) => ({ id: `i${i}`, label })), paths: names.map((_, i) => ({ steps: [`i${i}`], value: 10 })) });
  const parts = (ids: string[], label = 'Chamber') => draw({ items: [{ id: 'a', label: 'A' }], parts: { label }, paths: ids.map(part => ({ steps: [{ item: 'a', part }], value: 10 })) }, { split: () => true });

  it.each([['items', items], ['parts', parts]] as const)('keeps the start and the end of %s whose starts are the same', (_, drawn) => {
    const { all, room } = drawn([`${line}North`, `${line}South`]);
    expect(all).toEqual([expect.stringMatching(/^Prod.*….*orth$/), expect.stringMatching(/^Prod.*….*outh$/)]);
    for (const label of all) expect(widthOf(label), label).toBeLessThanOrEqual(room);
  });
  it.each([['items', items], ['parts', parts]] as const)('draws no name for %s whose starts and ends are the same, and keeps the full name in words', (_, drawn) => {
    const names = ['North', 'South'].map(side => `${line}${side} ${line}`);
    const { all, graph, text } = drawn([...names, 'Zo']);
    expect(all.slice(0, 2)).toEqual(['', '']);
    expect(all[2]).toContain('Zo');
    graph.nodes.slice(0, 2).forEach((node, i) => { expect(text.describe(node.key).join(' ')).toContain(names[i]?.trim()); });
  });
  it('does not shorten a list of visits into the name of another item', () => {
    const { all } = draw({ items: [{ id: 'a', label: `${line}North` }, { id: 'b', label: `${line}South` }, { id: 'x', label: 'X' }],
      paths: ['a', 'b'].flatMap(id => Array.from({ length: 10 }, (_, i) => ({ steps: [...Array.from({ length: 20 }, (_, at) => at < i * 2 ? id : 'x'), id], value: 1 }))) });
    const starts = all.filter(label => label.startsWith('Pro'));
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.filter(label => !/rth|uth/.test(label))).toEqual([]);
  });
  it('tells a shortened part from another item', () => {
    const { all } = draw({ items: [{ id: 'hub', label: 'Hub' }, { id: 'east', label: 'Production East' }], parts: { label: 'Slot' }, valueFormat: () => '1'.repeat(30),
      paths: [{ steps: [{ item: 'hub', part: 'Production North' }], value: 10 }, { steps: ['east'], value: 10 }] }, { split: item => item === 'hub' });
    expect([...all].sort()).toEqual([expect.stringMatching(/^Prod.*….*ast$/), expect.stringMatching(/^Prod.*….*rth$/)]);
  });
  const recipes = (label: string, ids: string[]) => draw({ items: [{ id: 'oven', label: 'Oven' }, { id: 'soak', label: 'Temperature soak' }], parts: { label },
    paths: [...ids.map(part => ({ steps: [{ item: 'oven', part }], value: 10 })), { steps: ['soak'], value: 10 }] }, { split: item => item === 'oven' }).all;
  it('does not write a part id alone when it is the name of an item', () => {
    expect(recipes('Recipe', ['Temperature soak']).sort()).toEqual([expect.stringMatching(/^Rec.*….*oak$/), expect.stringMatching(/^T.*…/)]);
  });
  it('does not shorten a part to what every part is called', () => {
    expect(recipes('Processing chamber', ['Temperature soak', 'Bake']).filter(label => label.startsWith('Pro'))).toEqual([expect.stringMatching(/^Pro.*….*oak$/)]);
  });
  it('does not shorten a part to what the parts grouped beside it are called too', () => {
    const rest = ['cool', 'inspect', 'ship'];
    const { all } = draw({ items: [{ id: 'oven', label: 'Oven' }, { id: 'soak', label: 'Temperature soak' }, ...rest.map(id => ({ id, label: id }))], parts: { label: 'Processing chamber' },
      paths: [...Object.entries({ 'Temperature soak': 60, Bake: 30, Dry: 20 }).map(([part, value]) => ({ steps: [{ item: 'oven', part }, ...rest], value })), { steps: ['soak', ...rest], value: 40 }] }, { split: item => item === 'oven', width: 496, maxItems: 1 });
    expect(all.filter(label => label.startsWith('Pro'))).toEqual([expect.stringMatching(/^Pro.*….*ak  60 건$/)]);
  });
  it('does not write a part id alone when it is the whole name of another part', () => {
    const { all } = parts(['1', 'Chamber 1'], 'Chamber');
    expect(new Set(all.map(label => label.split('  ')[0])).size).toBe(2);
  });
});

describe('sankey labels: at every width a short form fits nothing else that is named', () => {
  type Given = Omit<SankeySpec, 'kind'> & { parts: { label: string } };
  const items = (names: Record<string, string>) => Object.entries(names).map(([id, label]) => ({ id, label }));
  const at = (item: string, part: string) => ({ item, part });
  const cases: [string, Given, string, number?][] = [
    ['a part and the visit label of an item', { items: items({ care: 'Treatment pathway', clinic: 'Clinic A', check: 'Check-in' }), parts: { label: 'Pathway' },
      paths: ['Clinic A 수술 뒤 2번째', 'Clinic A 수술 뒤 3번째'].map(part => ({ steps: [at('care', part), 'clinic', 'check', 'clinic'], value: 50 })) }, 'care'],
    ['parts of one item at different steps', { items: items({ oven: 'Oven', soak: 'Temperature soak', load: 'Load', prep: 'Prep', cool: 'Cool', inspect: 'Inspect', ship: 'Ship' }), parts: { label: 'Processing chamber' },
      paths: [{ steps: [at('oven', 'Temperature soak'), 'cool', 'inspect', 'ship'], value: 60 }, { steps: ['load', 'prep', at('oven', 'Bake'), 'ship'], value: 30 }, { steps: ['soak', 'cool', 'inspect', 'ship'], value: 40 }] }, 'oven'],
    ['a part and those grouped beside it', { items: items({ oven: 'Oven', soak: 'Temperature soak', cool: 'Cool', ship: 'Ship' }), parts: { label: 'Processing chamber' },
      paths: [...['Temperature soak', 'Bake', 'Dry'].map((part, i) => ({ steps: [at('oven', part), 'cool', 'ship'], value: 60 - i * 20 })), { steps: ['soak', 'cool', 'ship'], value: 40 }] }, 'oven', 1],
    ['a part and an item', { items: items({ hub: 'Hub', east: 'Production line East', end: 'End' }), parts: { label: 'Slot' },
      paths: [{ steps: [at('hub', 'Production line North'), 'end'], value: 10 }, { steps: [at('hub', 'Production line South'), 'end'], value: 10 }, { steps: ['east', 'end'], value: 10 }] }, 'hub'],
  ];
  const [, ovens] = cases[1]!;
  const twoOvens = (label: string, first: string, second: string): Given => ({ items: items({ oven: 'Oven', load: 'Load', prep: 'Prep', cool: 'Cool', inspect: 'Inspect', ship: 'Ship' }), parts: { label },
    paths: [{ steps: [at('oven', first), 'cool', 'inspect', 'ship'], value: 60 }, { steps: ['load', 'prep', at('oven', second), 'ship'], value: 30 }] });
  it.each([...cases.map(([name, given, item, maxItems]) => [name, given, (id: string) => id === item, maxItems] as const),
    ['parts of one item that is split at one step only', ovens, (id: string, step?: number) => id === 'oven' && step === 1, undefined] as const,
    ['a part whose id is what another part is called', twoOvens('Recipe', 'Recipe 17', '17'), (id: string) => id === 'oven', undefined] as const,
  ])('%s', (_, given, split, maxItems) => {
    let shortened = 0;
    for (let width = 250; width <= 1100; width += 6) {
      const { graph, text, all } = draw(given, { split, width, maxItems });
      const visited = graph.nodes.filter(node => !node.part && node.item !== undefined).flatMap(node => {
        const [name, visits] = [text.item(node.item), text.visits(node)];
        return [[name, name], [name, visits ? `${name} · ${visits}` : name]] as const;
      });
      const whole = new Map<string, string>();
      graph.nodes.forEach((node, i) => {
        const [words = ''] = (all[i] ?? '').split('  ');
        if (node.part?.kind !== 'named' || words === '') return;
        expect(whole.get(words) ?? node.part.id, `${width}: ${words}`).toBe(node.part.id);
        whole.set(words, node.part.id);
      });
      graph.nodes.forEach((node, i) => {
        const [words = ''] = (all[i] ?? '').split('  ');
        const [head, tail] = words.split('…');
        if (node.part?.kind === 'named' && words === '') shortened += 1; // Nothing tells it apart in this room, so it has no name.
        if (tail === undefined || head === undefined || node.part?.kind === 'other' || node.item === undefined) return;
        shortened += 1;
        const own = node.part?.kind === 'named' ? node.part.id : text.item(node.item);
        const others = [...visited.filter(([name]) => node.part || name !== own).map(([, words]) => words),
          ...all.filter((other, at) => at !== i && graph.nodes[at]?.part && !other.includes('…')).map(other => other.split('  ')[0] ?? ''),
          ...(node.part ? graph.nodes.filter(other => other.part && other.ref === node.ref).flatMap(other => other.part?.kind === 'named' ? [other.part.id] : [...other.members.keys()]).filter(id => id !== own).map(id => `${given.parts.label} ${id}`) : [])];
        // A part alone is called by its id where that is an item's name too: the host gave both the same words.
        expect(others.filter(other => other !== own && other.startsWith(head) && other.endsWith(tail)), `${width}: ${words}`).toEqual([]);
      });
    }
    expect(shortened).toBeGreaterThan(0);
  });
  it('keeps the end of a part whose id came with spaces after it', () => {
    const padded = 'Temperature soak        ';
    const { all } = draw({ items: items({ oven: 'Oven', soak: padded, cool: 'Cool', inspect: 'Inspect', ship: 'Ship' }), parts: { label: 'Processing chamber' },
      paths: [{ steps: [at('oven', padded), 'cool', 'inspect', 'ship'], value: 60 }, { steps: ['soak', 'cool', 'inspect', 'ship'], value: 40 }] }, { split: item => item === 'oven', width: 496 });
    expect(all.filter(label => label.startsWith('Pro'))).toEqual([expect.stringMatching(/^Pro.*….*ak  60 건$/)]);
  });
  it('does not depend on the name of a step that is folded', () => {
    const first = (third: string) => draw({ items: items({ a: 'Final inspection North', b: 'Packing', c: third }), paths: [{ steps: ['a', 'b', 'c'], value: 60 }] }, { width: 384, maxSteps: 2 }).at(0);
    expect(first('Dispatch')).toEqual([expect.stringMatching(/^Final.*…  60 건$/)]);
    expect(first('Final inspection South')).toEqual(first('Dispatch'));
  });
});

describe('one pixel at a time, a wider plot never shows fewer columns, names, whole values or shares', () => {
  type Given = Omit<SankeySpec, 'kind' | 'paths' | 'totals'> & { paths: { steps: string[]; value: number }[] };
  const chain = (names: string[], value = 1): Given => ({ items: names.map((label, i) => ({ id: `i${i}`, label })), paths: [{ steps: names.map((_, i) => `i${i}`), value }] });
  const ones = (count: number) => '1'.repeat(count);
  const [short, twins] = [chain(['ABC', 'DEF', 'GHI', 'JKL']), chain(['Production line for wafers north one two', 'Bb', 'Cc'])];
  const visits = chain(['Receiving inspection', 'Rework', 'Dispatch']);
  const cases: [string, Given, string][] = [
    ['a value over the cap that nearly fits', chain(['ABC', 'DEF', 'GHI'], 148_193), 'standard units received'],
    ['a value just under the cap', { ...chain(['Foundry line', 'Packing line', 'Dispatch']), valueFormat: () => ones(25) }, 'ea'],
    ['a value just over the cap', { ...chain(['Foundry line', 'Packing line', 'Dispatch']), valueFormat: () => ones(26) }, 'ea'],
    ['one long value beside short ones', { ...short, paths: [...short.paths, { steps: ['i1'], value: 5 }], valueFormat: value => value === 5 ? ones(27) : `${value}` }, 'ea'],
    ['a value that is drawn nowhere', { ...chain([...'ABCDEFGHIJ']), valueFormat: () => ones(100) }, 'ea'],
    ['a value whose name has no short form', { items: [...twins.items, { id: 'twin', label: 'Production line for wafers south one two' }], paths: [...twins.paths, { steps: ['twin'], value: 9 }], valueFormat: value => value === 9 ? ones(13) : `${value}` }, 'ea'],
    ['a long last name', chain(['Aaa', 'Bbb', 'Ccc', 'Final inspection and outbound packaging'], 420), 'units'],
    ['repeated visits', { ...visits, paths: [{ steps: ['i0', 'i1', 'i0', 'i1', 'i0', 'i2'], value: 420 }, { steps: ['i1', 'i0', 'i2'], value: 17 }] }, 'units'],
    ['ten steps', chain(Array.from({ length: 10 }, (_, i) => `Station number ${i}`), 1_234), 'units'],
  ];
  /** In a low panel `S` and `large` stand on one line, and the name of `large` takes more room than it may ask for. */
  const crowded: Given = {
    items: Object.entries({ S: 'S', large: 'Process A Assembly Bay', twin: 'Process B Assembly Bay', Big: 'Big', B: 'B', C: 'C', D: 'D', E: 'E' }).map(([id, label]) => ({ id, label })),
    paths: [{ steps: ['S'], value: 1 }, { steps: ['large', 'twin', 'C', 'D', 'E'], value: 2 }, { steps: ['Big', 'B', 'C', 'D', 'E'], value: 30 }],
  };
  /** Eight names in one column, of which some can be told apart only in much room, and in the last column too. */
  const alike = ['Process A Assembly Bay', 'Kit', 'Process B Assembly Bay', 'Oven', 'Process line north one', 'Wash', 'Process line south one', 'Dry'];
  const full: Given = { items: alike.map((label, i) => ({ id: `i${i}`, label })), paths: alike.map((_, i) => ({ steps: [`i${i}`, 'i1', `i${(i * 3 + 2) % 8}`], value: 1 + i * 5 % 8 })) };
  const mono = (words: string) => words.length * 7;
  /** Letters of 12px DejaVu Sans, near enough: a narrow one is less than a third of a wide one. */
  const proportional = (words: string) => [...words].reduce((sum, letter) => sum + (/[Wm…]/.test(letter) ? 11.87 : /[ijl]/.test(letter) ? 3.33 : /[\s,.·]/.test(letter) ? 3.81 : 7.64), 0);
  const plots = { 'a plot that grows': [198, false, mono], 'a low panel': [48, true, mono], 'a low panel, proportional font': [48, true, proportional] } as const;
  type Plot = keyof typeof plots;
  const fitter = (given: Given, unit: string, plot: Plot, inset: number) => {
    const [height, bounded, measurer] = plots[plot];
    setChartTextMeasurer(measurer);
    const spec = { kind: 'sankey', ...given } as SankeySpec;
    const graph = buildSankey(readSankey(spec), { maxSteps: 12, maxItems: 8, minShare: 0, isSplit: () => false });
    const [text, layout] = [sankeyText(graph, spec, 'en', unit), layoutSankey(graph, height, { bounded })];
    const names = sankeyNames(graph, text);
    const at = (available: number) => {
      const { columns, labels } = fitSankey({ graph, layout, text, available, inset, names });
      const marks = [...labels.marks];
      return { shown: columns.shown, pitch: columns.pitch, names: marks.filter(([, { name }]) => name).map(([key]) => key), values: marks.filter(([, { value }]) => value).map(([key]) => key), shares: marks.filter(([, { value }]) => value.includes('%')).map(([key]) => key) };
    };
    return { graph, at };
  };
  afterEach(() => setChartTextMeasurer(undefined));
  const all: typeof cases = [...cases, ['a line that a larger item could take later', crowded, ''], ['a column of names that are alike', full, 'units']];
  const sweeps = (Object.keys(plots) as Plot[]).flatMap(plot => all.map(([name, given, unit], i) => [name, plot, i % 2 ? 8 : 16, given, unit] as const).slice(plot === 'a low panel' ? cases.length : 0));
  // Every graph in a plot that grows and in a low one, the crowded ones there in both fonts. The padding of a panel and of a full card in turn, and both for the first and for the crowded one.
  const both = [[cases[0]!, 'a plot that grows', 8], [all[9]!, 'a low panel', 16]] as const;
  it.each([...sweeps, ...both.map(([[name, given, unit], plot, inset]) => [name, plot, inset, given, unit] as const)])('%s, %s, inset %s', { timeout: 30_000 }, (_, plot, inset, given, unit) => {
    const { graph, at } = fitter(given, unit, plot, inset);
    const up = Array.from({ length: 1_201 }, (_, i) => at(200 + i));
    const wrong = up.flatMap(({ shown, names, values, shares, pitch }, i) => {
      const before = up[i - 1] ?? { shown: 0, names: [], values: [], shares: [] };
      return [
        pitch - 12 < 24 - 1e-6 && 'under 24px between the bars',
        shown < before.shown && `${before.shown} to ${shown} columns`,
        before.names.some(key => !names.includes(key)) && `${before.names.length} to ${names.length} names`,
        before.values.some(key => !values.includes(key)) && `${before.values.length} to ${values.length} values`,
        before.shares.some(key => !shares.includes(key)) && `${before.shares.length} to ${shares.length} shares`,
      ].flatMap(what => what ? [`${200 + i}px: ${what}`] : []);
    });
    expect(wrong).toEqual([]);
    expect(at(5_000).shown).toBe(Math.max(...graph.nodes.map(({ column }) => column)) + 1);
    const down = Array.from({ length: 1_201 }, (_, i) => at(1_400 - i));
    expect(JSON.stringify(down.reverse()) === JSON.stringify(up), 'the same on the way down').toBe(true);
  });
  it.each([['with all columns in view', 470, 5], ['while it scrolls', 295, 3]] as const)('a larger name that gets room for itself takes no line from a written one, %s', (_, width, shown) => {
    const { at } = fitter(crowded, '', 'a low panel', 8);
    const [before, after] = [at(width), at(width + 1)];
    expect([before.shown, after.shown]).toEqual([shown, shown]);
    expect(before.values).toHaveLength(6);
    expect(after.values).toEqual(before.values);
  });
  it('writes a larger name where its line is free', () => {
    const { at } = fitter({ ...crowded, paths: crowded.paths.slice(1) }, '', 'a low panel', 8);
    expect([470, 1_200].map(width => at(width).names.length)).toEqual([5, 7]);
  });
  it('of two names that ask for no room, the one written in less keeps the line', () => {
    const names = { small: 'Process A Assembly Bay', large: 'Production line for wafers north one two', other: 'Process B Assembly Bay', twin: 'Production line for wafers south one two', Big: 'Big' };
    const { graph, at } = fitter({ items: Object.entries(names).map(([id, label]) => ({ id, label })), paths: [{ steps: ['small', 'other'], value: 1 }, { steps: ['large', 'twin'], value: 2 }, { steps: ['Big', 'Big'], value: 30 }] }, '', 'a low panel', 8);
    const first = (width: number) => graph.nodes.filter(({ key, column }) => column === 0 && at(width).names.includes(key)).map(({ item }) => item);
    expect([150, 300, 1_200].map(first)).toEqual([['Big'], ['small', 'Big'], ['small', 'Big']]);
  });
  it('an item without a name takes no line and asks for no width', () => {
    const { at } = fitter({ ...crowded, items: crowded.items.map(item => item.id === 'large' ? { ...item, label: ' ' } : item) }, '', 'a low panel', 8);
    expect(at(1_200).names).toHaveLength(7);
  });
  it('a value over 200px asks for no room, however narrow the letters beside it are', () => {
    const { at } = fitter({ ...chain(['WWWi', 'WWWj', 'WWWl']), valueFormat: () => ones(27) }, '', 'a low panel, proportional font', 16);
    expect(proportional(ones(27))).toBeGreaterThan(200);
    expect([350, 600].map(width => at(width).shown)).toEqual([3, 3]);
    expect([at(350).values.length, at(900).values.length]).toEqual([0, 3]);
  });
});

describe('at every width the plot scrolls only where its columns do not all fit at the width their words need', () => {
  const items = (names: Record<string, string>) => Object.entries(names).map(([id, label]) => ({ id, label }));
  const line = { a: 'Receiving inspection', b: 'Surface preparation', c: 'Precision assembly', d: 'Final verification', e: 'Outbound packaging' };
  const at = (part: string) => ({ item: 'b', part });
  const samples: [string, Omit<SankeySpec, 'kind'>][] = [
    ['a split item', { items: items(line), parts: { label: 'Slot' }, paths: [{ steps: ['a', at('North'), 'c', 'd', 'e'], value: 12_345 }, { steps: ['a', at('South'), 'c', 'd', 'e'], value: 9_876 }, { steps: ['a', 'd'], value: 1_000 }] }],
    ['repeated visits', { items: items(line), paths: [{ steps: ['a', 'b', 'a', 'c'], value: 420 }, { steps: ['b', 'a', 'c'], value: 17 }] }],
    ['columns without an order', { items: items(line), totals: [{ from: 'a', to: 'b', value: 320 }, { from: 'a', to: 'c', value: 180 }, { from: 'b', to: 'd', value: 250 }, { from: 'c', to: 'd', value: 60 }, { from: 'c', to: 'e', value: 90 }] }],
  ];
  const kept = ({ marks }: SankeyLabels) => [...marks.values()].reduce((sum, { name, value }) => sum + Number(name !== '') + Number(value !== ''), 0);
  /** Its value, up to 200px, beside three letters: the room below which a lost word is a reason to scroll. */
  const border = (text: ReturnType<typeof sankeyText>, node: SankeyNode) => {
    const name = node.part?.kind === 'named' ? node.part.id : text.item(node.item);
    return widthOf([...name].length > 3 ? `${name.slice(0, 3)}…  ` : `${name}  `) + Math.min(200, widthOf(text.amount(node.value)));
  };
  const formats = [['its own format', { valueFormat: (value: number) => `${value} wafers` }], ['the default format', {}]] as const;
  it.each(samples.flatMap(([name, given]) => formats.map(([format, how]) => [name, format, given, how] as const)))('%s, %s', (_, _format, given, how) => {
    const spec = { kind: 'sankey', ...given, ...how } as SankeySpec;
    const graph = buildSankey(readSankey(spec), { maxSteps: 8, maxItems: 8, minShare: 0, isSplit: ({ item }) => item === 'b' && spec.parts !== undefined });
    const [text, layout] = [sankeyText(graph, spec, 'en', ''), layoutSankey(graph, 300)];
    const seen = new Set<boolean>();
    for (const inset of [8, 16]) for (let width = 200; width <= 1100; width += 20) {
      const { columns, labels } = fitSankey({ graph, layout, text, available: width, inset });
      const scrolls = columns.shown < columns.count;
      seen.add(scrolls);
      for (const node of [...graph.nodes, ...graph.wholes.values()]) {
        const { name, value } = labels.marks.get(node.key) ?? { name: '', value: '' };
        const label = columns.left + columns.x(node.column) + 18 + widthOf(value ? `${name}  ${value}` : name);
        const end = node.column < columns.count - 1 ? columns.left + columns.x(node.column + 1) : columns.width - inset;
        expect(label, `${width}: ${name}  ${value}`).toBeLessThanOrEqual(end + 1e-3);
        if (value) expect(value.split(' · ')[0]).toBe(text.amount(node.value));
      }
      const nodes = [...graph.nodes, ...graph.wholes.values()];
      const end = columns.count - 1;
      const least = (columns: number[]) => Math.max(0, ...nodes.filter(({ column }) => columns.includes(column)).map(node => border(text, node)));
      const short = sankeyColumns(graph, width, inset, { last: least([end]) });
      const wide = short.label + 1e-3 >= least([end]) && short.between + 1e-3 >= least(Array.from({ length: end }, (_, column) => column));
      if (wide) expect(scrolls, `${width} has room for every value beside three letters`).toBe(false);
      const inView = kept(sankeyLabels({ graph, layout, text, columns: sankeyColumns(graph, width, inset) }));
      if (scrolls) expect(kept(labels), `${width} scrolls`).toBeGreaterThan(inView);
      // A name lost in the room of its border is read by pointer, keyboard and table: it is no reason to scroll.
      else if (!wide) for (let shown = 1; shown < columns.count; shown += 1) {
        expect(kept(sankeyLabels({ graph, layout, text, columns: sankeyColumns(graph, width, inset, { shown }) })), `${width} does not scroll, ${shown} columns at once`).toBeLessThanOrEqual(kept(labels));
      }
    }
    expect(seen.size).toBe(2);
  });
  afterEach(() => setChartTextMeasurer(undefined));
  it('stays in view when a word is lost and scrolling keeps no more', () => {
    setChartTextMeasurer(words => words.length * 7);
    const names = { a: 'Bo 0', b: 'Cutting 1', c: 'Bo 2', d: 'Cutting 3', e: 'Cutting 4', f: 'Cutting 5' };
    const spec: SankeySpec = { kind: 'sankey', items: items(names), paths: [{ steps: ['a', 'd'], value: 498 }, { steps: ['b', 'e'], value: 406 }, { steps: ['c', 'f'], value: 110_772_609 }] };
    const graph = buildSankey(readSankey(spec), { maxSteps: 6, maxItems: 8, minShare: 0, isSplit: () => false });
    const [text, layout] = [sankeyText(graph, spec, 'en', 'units'), layoutSankey(graph, 46, { bounded: true })];
    const { columns, labels } = fitSankey({ graph, layout, text, available: 400 });
    expect(kept(labels)).toBeLessThan(2 * graph.nodes.length);
    expect(kept(sankeyLabels({ graph, layout, text, columns: sankeyColumns(graph, 400, undefined, { shown: 1 }) }))).toBe(kept(labels));
    expect(columns.shown).toBe(columns.count);
  });
  it('stays in view for two names that no short form tells apart', () => {
    setChartTextMeasurer(words => words.length * 7);
    const names = { a: 'Production line for wafers north one two', b: 'Production line for wafers south one two', c: 'Bb' };
    const spec: SankeySpec = { kind: 'sankey', items: items(names), paths: [{ steps: ['a', 'b'], value: 9 }, { steps: ['a', 'c'], value: 1 }], valueFormat: value => `${value === 9 ? '1'.repeat(13) : value} units` };
    const graph = buildSankey(readSankey(spec), { maxSteps: 6, maxItems: 8, minShare: 0, isSplit: () => false });
    const [text, layout] = [sankeyText(graph, spec, 'en', ''), layoutSankey(graph, 20, { bounded: true })];
    const { columns, labels } = fitSankey({ graph, layout, text, available: 380 });
    expect(graph.nodes.filter(({ key }) => labels.marks.get(key)?.name).map(({ item }) => item)).toEqual(['a', 'b']);
    expect(columns.shown).toBe(columns.count);
  });
});
