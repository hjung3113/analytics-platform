import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fitAxisNames, fitName, fitParts, leastName, leastNameWidth, leastParts, nameIndex } from '../chartTextFit';
import { setChartTextMeasurer, type ChartTextFont } from '../chartTextMeasure';

const font: ChartTextFont = { fontFamily: 'test', fontSize: 11, fontWeight: 400 };
/** 10px a letter, so a width reads as a number of letters. */
let measured: string[] = [];
beforeEach(() => { measured = []; setChartTextMeasurer(text => { measured.push(text); return [...text].length * 10; }); });
afterEach(() => { setChartTextMeasurer(undefined); });

describe('fitName', () => {
  it.each([
    ['whole', 'Packing', 70, [], 'Packing'],
    ['its start', 'Final inspection', 80, ['Packing'], 'Final i…'],
    ['its start and end where the start names another too', 'Final inspection North', 80, ['Final inspection South'], 'Fina…rth'],
    ['nothing where start and end name another too', 'Final A inspection', 70, ['Final B inspection'], ''],
    ['three letters at least', 'Packing', 40, [], 'Pac…'],
    ['nothing under three letters', 'Packing', 30, [], ''],
    ['nothing where a space makes up the third letter', 'AB CDEF', 40, [], ''],
  ])('keeps %s', (_, name, width, others, shown) => {
    expect(fitName(name, width, [name, ...others], font)).toBe(shown);
  });
  it('keeps the end where the caller says the start names a kind', () => {
    expect(fitName('Chamber 17', 80, [], font, { keepEnd: true })).toBe('Cham…17');
  });
  it('halves its way to the length instead of measuring each letter', () => {
    fitName('x'.repeat(1000), 500, [], font);
    expect(measured.length).toBeLessThanOrEqual(12);
  });
  it('says the least a name is shortened to', () => {
    expect(['Packing', 'AB CDEF', 'AB'].map(name => leastNameWidth(name, [], font))).toEqual([40, 50, 20]);
    // A space is no letter here either.
    expect(['Packing', 'AB CDEF', 'AB', 'A BC'].map(leastName)).toEqual(['Pac…', 'AB C…', 'AB', 'A BC']);
  });
});

describe('the least room for a name', () => {
  const names = ['Final inspection North', 'Final inspection South', 'Final A inspection', 'Final B inspection', 'Rework 1', 'Rework 11', 'Rework 21', 'AB CDEF', 'Pack'];
  it.each([false, true])('is where fitName starts to write it, and it writes it in every wider room (end kept: %s)', keepEnd => {
    for (const name of names) {
      const least = leastNameWidth(name, names, font, { keepEnd });
      const written = Array.from({ length: 25 }, (_, i) => fitName(name, i * 10, names, font, { keepEnd }) !== '');
      expect(written, name).toEqual(written.map((_, i) => i * 10 >= least));
    }
  });
  it('is where fitParts starts to write the name, and the value beside it', () => {
    const visits = ['visit 2', 'visit 12'].map(note => ({ name: 'Prep', note, value: '1 ea', repeats: ['Prep', 'Prep · visit 2', 'Prep · visit 12'] }));
    for (const parts of [...visits, ...names.map(name => ({ name, value: '1,234 ea' }))]) {
      const least = leastParts(parts, names, font);
      const drawn = Array.from({ length: 40 }, (_, i) => fitParts(parts, i * 10, names, font));
      expect(drawn.map(({ name }) => name !== ''), parts.name).toEqual(drawn.map((_, i) => i * 10 >= least.name));
      expect(drawn.map(({ value }) => value !== ''), parts.name).toEqual(drawn.map((_, i) => i * 10 >= least.value));
    }
  });
  it('gives the same answers from an index of the names as from the list', () => {
    const index = nameIndex(names);
    for (const name of names) for (let width = 0; width <= 250; width += 10) {
      expect(fitName(name, width, (head, tail, own) => index(head, tail, other => other === own), font), `${name} ${width}`).toBe(fitName(name, width, names, font));
    }
  });
});

describe('fitParts gives way in one order', () => {
  const parts = { name: 'Inspection', value: '1,234 ea', share: '33.9%' };
  it.each([
    [280, 'Inspection', '1,234 ea · 33.9%'],
    [270, 'Inspection', '1,234 ea'],
    [200, 'Inspection', '1,234 ea'],
    [190, 'Inspecti…', '1,234 ea'],
    [140, 'Ins…', '1,234 ea'],
    [130, 'Inspection', ''],
    [90, 'Inspecti…', ''],
    [30, '', ''],
    [5, '', ''],
  ])('at %spx', (width, name, value) => {
    expect(fitParts(parts, width, ['Inspection', 'Repair'], font)).toEqual({ name, value });
  });
  it('drops the value for a name that would read as another beside it', () => {
    expect(fitParts({ name: 'Line one north', value: '1,234' }, 130, ['Line two north'], font)).toEqual({ name: 'Line one nor…', value: '' });
  });
  it('leaves out a repeat whose cut note would name another one', () => {
    const second = { name: 'Prep', note: 'visit 2', value: '1 ea', repeats: ['Prep', 'Prep · visit 2', 'Prep · visit 3'] };
    expect(fitParts(second, 130, [], font)).toEqual({ name: 'Prep ·…isit 2', value: '' });
    expect(fitParts({ ...second, repeats: ['Prep', 'Prep · visit 2', 'Prep · visit 12'] }, 50, [], font)).toEqual({ name: '', value: '' });
  });
  it('cuts the note last, and never draws part of a value', () => {
    const noted = { name: 'Inspection', note: '2nd', value: '1,234 ea', share: '33.9%' };
    expect(fitParts(noted, 200, [], font)).toEqual({ name: 'Ins… · 2nd', value: '1,234 ea' });
    for (let width = 0; width <= 400; width += 5) expect(['', '1,234 ea', '1,234 ea · 33.9%']).toContain(fitParts(noted, width, [], font).value);
  });
});

describe('fitAxisNames', () => {
  const ten = Array.from({ length: 10 }, (_, i) => `N${i} ab cd`);
  it('writes a whole name on two lines where the strip has the height, and shortens it where not', () => {
    expect(fitAxisNames(['Final inspection'], { axis: 'column', width: 114, height: 24 }, font)).toEqual(['Final\ninspection']);
    expect(fitAxisNames(['Final inspection'], { axis: 'column', width: 114, height: 12 }, font)).toEqual(['Final insp…']);
    expect(fitAxisNames(['가나다라마바'], { axis: 'column', width: 44, height: 24 }, font)).toEqual(['가나다라\n마바']);
  });
  it('thins columns under 36px evenly from the first, with a dot for each hidden name', () => {
    expect(fitAxisNames(ten, { axis: 'column', width: 35, height: 24 }, font)).toEqual(ten.map((name, i) => i % 2 ? '·' : name.replace(' cd', '\ncd')));
  });
  it('leaves out only the dots a name would cover', () => {
    setChartTextMeasurer(text => text === '·' ? 3 : [...text].length * 10);
    expect(fitAxisNames(ten.map(name => name.slice(0, 2)), { axis: 'column', width: 10, height: 12 }, font)).toEqual(['N0', '', '·', '', 'N4', '', '·', '', 'N8', '']);
  });
  it.each(['column', 'row'] as const)('draws no two dots of a dense %s axis on each other or on a name', axis => {
    setChartTextMeasurer(text => text === '·' ? 3 : [...text].length * 10);
    for (const pitch of [0.5, 1, 2, 3, 5, 8, 12, 15]) {
      const drawn = fitAxisNames(Array.from({ length: 600 }, (_, i) => `N${i}`), axis === 'column' ? { axis, width: pitch, height: 12 } : { axis, width: 60, height: pitch }, font);
      // A row is 11px high here and its dot 3px; a name under a column is as wide as its letters.
      const places = drawn.flatMap((text, i) => text ? [{ text, at: i * pitch, half: (text === '·' ? 3 : axis === 'row' ? 11 : [...text].length * 10) / 2 }] : []);
      places.slice(1).forEach((place, i) => { expect(place.at - places[i]!.at, `${pitch}px: ${places[i]!.text} ${place.text}`).toBeGreaterThanOrEqual(places[i]!.half + place.half); });
      expect(places.some(({ text }) => text === '·'), `${pitch}px`).toBe(true);
    }
  });
  it('draws no dot wider than the gutter', () => {
    setChartTextMeasurer(text => text === '·' ? 3 : [...text].length * 10);
    expect(fitAxisNames(['Name'], { axis: 'row', width: 1, height: 20 }, font)).toEqual(['']);
    expect(fitAxisNames(['Name'], { axis: 'row', width: 3, height: 20 }, font)).toEqual(['·']);
  });
  it.each([
    ['nothing in a strip lower than a dot', { axis: 'column', width: 20, height: 1 }, ['', '', '']],
    ['dots alone in a strip lower than a line', { axis: 'column', width: 20, height: 5 }, ['·', '·', '·']],
    ['names in a strip of one line', { axis: 'column', width: 20, height: 11 }, ['Alo…', '·', 'X']],
    ['nothing on rows that are together lower than a dot', { axis: 'row', width: 90, height: 0.5 }, ['', '', '']],
    ['a dot on rows that are together lower than a line', { axis: 'row', width: 90, height: 2 }, ['·', '', '']],
  ] as const)('draws %s', (_, cell, drawn) => {
    setChartTextMeasurer(text => text === '·' ? 3 : [...text].length * 8);
    expect(fitAxisNames(['Along name', 'Another item', 'X'], cell, font)).toEqual(drawn);
  });
  it('thins rows under 16px and keeps every row of 16px', () => {
    expect(fitAxisNames(ten, { axis: 'row', width: 200, height: 16 }, font)).toEqual(ten);
    expect(fitAxisNames(ten, { axis: 'row', width: 200, height: 8 }, font)).toEqual(ten.map((name, i) => i % 2 ? '·' : name));
  });
  it('measures only the names that will show', () => {
    fitAxisNames(Array.from({ length: 10_000 }, (_, i) => `N${i}`), { axis: 'column', width: 0.05, height: 24 }, font);
    expect(measured.length).toBeLessThan(100);
  });
  it('gives ten names five places at 340px and ten at 550px', () => {
    setChartTextMeasurer(text => [...text].length * 6);
    const shown = (width: number) => fitAxisNames(ten, { axis: 'column', width: (width - 40) / 10, height: 28 }, font).filter(name => name !== '·');
    expect([shown(340).length, shown(550).length]).toEqual([5, 10]);
  });
  it('draws nothing in an axis without a size', () => {
    expect(fitAxisNames(['a'], { axis: 'row', width: 0, height: 0 }, font)).toEqual(['']);
    expect(measured).toEqual([]);
  });
});
