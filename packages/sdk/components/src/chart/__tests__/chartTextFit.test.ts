import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fitAxisNames, fitName, fitParts, fittedWidth, leastName, leastNameWidth, leastParts, nameGutter, nameIndex, nameStrip, placeValues, type ValueBar, type ValueObstacle } from '../chartTextFit';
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
  it('measures the gap a renderer draws beside a value without a name, and none where the caller has none', () => {
    expect(fittedWidth({ name: '', value: '1,234' }, font)).toBe(fittedWidth({ name: 'ab', value: '1,234' }, font, ''));
    expect(fittedWidth({ name: '', value: '1,234' }, font, '')).toBe(50);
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
  it.each([
    ['가람 공정 대기 시간', 104, '가람 공정 대기\n시간'],
    ['다온 세정 반복 작업', 104, '다온 세정 반복\n작업'],
    ['가나다-라마바사', 64, '가나다-\n라마바사'],
    ['가나다_라마바사', 64, '가나다_\n라마바사'],
    ['가나다/라마바사', 64, '가나다/\n라마바사'],
    // What follows the space is longer than a line.
    ['가 나다라마바사', 54, '가 나다라\n마바사'],
    ['가나다라마바사', 54, '가나다라마\n바사'],
  ])('breaks a name at a space or a mark before it breaks between two letters: %s', (name, width, text) => {
    expect(fitAxisNames([name], { axis: 'column', width, height: 24 }, font)).toEqual([text]);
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
      // A row is 11px high here and its dot 3px, with half a line free on each side; a name under a column is as wide as its letters.
      const places = drawn.flatMap((text, i) => text ? [{ text, at: i * pitch, half: (text === '·' ? (axis === 'row' ? 3 + 11 : 3) : axis === 'row' ? 11 : [...text].length * 10) / 2 }] : []);
      places.slice(1).forEach((place, i) => { expect(place.at - places[i]!.at, `${pitch}px: ${places[i]!.text} ${place.text}`).toBeGreaterThanOrEqual(places[i]!.half + place.half); });
      // M4 (#4560): column axes keep `·` placeholders; thinned row axes leave unnamed rows blank for the 4px axis tick.
      expect(places.some(({ text }) => text === '·'), `${pitch}px`).toBe(axis === 'column');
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
    ['blank on rows that are together lower than a line (M4 tick replaces dot)', { axis: 'row', width: 90, height: 2 }, ['', '', '']],
  ] as const)('draws %s', (_, cell, drawn) => {
    setChartTextMeasurer(text => text === '·' ? 3 : [...text].length * 8);
    expect(fitAxisNames(['Along name', 'Another item', 'X'], cell, font)).toEqual(drawn);
  });
  it('thins rows under 16px and keeps every row of 16px', () => {
    expect(fitAxisNames(ten, { axis: 'row', width: 200, height: 16 }, font)).toEqual(ten);
    expect(fitAxisNames(ten, { axis: 'row', width: 200, height: 8 }, font)).toEqual(ten.map((name, i) => i % 2 ? '' : name));
    expect(fitAxisNames(ten, { axis: 'row', width: 200, height: 15 }, font)).toEqual(ten.map((name, i) => i % 2 ? '' : name));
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
  describe('of columns whose names share a start', () => {
    const lots = Array.from({ length: 130 }, (_, i) => `Before ${i + 1}`);
    const at = (width: number) => fitAxisNames(lots, { axis: 'column', width: width / lots.length, height: 12 }, font, { margin: [40, 16] });
    const shown = (width: number) => at(width).flatMap((text, i) => text && text !== '·' ? [i] : []);
    beforeEach(() => { setChartTextMeasurer(text => text === '·' ? 3 : [...text].length * 7); });
    it('thins until half of them have a form that tells them apart, and marks a place in between', () => {
      expect(shown(500).length).toBeGreaterThanOrEqual(5);
      expect(at(500)).toContain('·');
    });
    it('never thins them further as the axis grows, and loses none while the interval stays', () => {
      const pace = (places: number[]) => places.slice(1).reduce((least, place, i) => Math.min(least, place - (places[i] ?? 0)), Infinity);
      let before = shown(200);
      for (let width = 201; width < 1400; width += 3) {
        const now = shown(width);
        expect(pace(now), `${width}px`).toBeLessThanOrEqual(pace(before));
        if (pace(now) === pace(before)) expect(before.filter(place => !now.includes(place)), `${width}px`).toEqual([]);
        before = now;
      }
    });
  });
  it('keeps the first and the last name of the columns on the canvas', () => {
    const three = ['Long name one', 'Second name x', 'Third name yy'];
    const free = fitAxisNames(three, { axis: 'column', width: 134, height: 12 }, font);
    const held = fitAxisNames(three, { axis: 'column', width: 134, height: 12 }, font, { margin: [0, -17] });
    expect(free).toEqual(three);
    expect(held).toEqual([three[0], three[1], 'Third nam…']);
  });
  describe('of a date axis (#4747)', () => {
    const days = Array.from({ length: 8 }, (_, i) => `2026-09-${19 + i}`);
    const hourly = (join: string) => days.map(day => `${day}${join}09:00`);
    const column = (names: readonly string[], width: number, height = 12, more: Parameters<typeof fitAxisNames>[3] = {}) => fitAxisNames(names, { axis: 'column', width, height }, font, more);
    const written = (names: readonly string[], width: number, height = 12, more: Parameters<typeof fitAxisNames>[3] = {}) => column(names, width, height, more).filter(name => name && name !== '·');
    it('writes fewer whole dates in less room, and all of them where they fit', () => {
      for (const height of [12, 24]) expect([40, 60, 104].map(width => written(days, width, height)), `${height}px`)
        .toEqual([[days[0], days[3], days[6]], [days[0], days[2], days[4], days[6]], days]);
      for (const names of [days.map(day => day.slice(5)), days.map(day => day.slice(5).replace('-', '/')), ['2026-07', '2026-08', '2026-09'], ['09:00', '10:30', '23:59']]) {
        expect(written(names, 45).every(name => names.includes(name)), names[0]).toBe(true);
      }
    });
    it('writes each date whole and never fewer of them as the axis grows, at the edges of the canvas too', () => {
      for (const names of [days, days.map(day => day.slice(5)), days.map((_, i) => `2026-0${i + 1}`), days.map((_, i) => `0${i}:30`), hourly(' '), hourly('T')]) for (const height of [12, 24]) {
        const whole = new Set(names.flatMap(name => [name, name.replace(/[ T]/, '\n')]));
        let before = 0;
        for (let width = 1; width <= 200; width += 1) {
          const now = written(names, width, height, { margin: [20, 10] });
          expect(now.filter(name => !whole.has(name)), `${names[0]} ${width}px`).toEqual([]);
          expect(now.length, `${names[0]} ${width}px`).toBeGreaterThanOrEqual(before);
          before = now.length;
        }
        expect(before, names[0]).toBe(names.length);
      }
    });
    it('keeps a dot 4px clear of a date, or leaves it out', () => {
      const drawn = (width: number) => column(days, width).map((name, i) => name === days[i] ? 'date' : name);
      // A date is 100px and a dot 10px wide, so their middles stand 59px apart.
      expect(drawn(59)).toEqual(['date', '·', 'date', '·', 'date', '·', 'date', '·']);
      expect(drawn(58)).toEqual(['date', '', '', 'date', '', '', 'date', '']);
    });
    it.each([' ', 'T'])('writes a time under its date where there is a second line, joined by «%s»', join => {
      expect(written(hourly(join), 104, 24)).toEqual(days.map(day => `${day}\n09:00`));
      expect(written(hourly(join), 104)).toEqual(hourly(join).filter((_, i) => i % 2 === 0));
      expect(written(hourly(join), 164, 24)).toEqual(hourly(join));
    });
    it('stays one in a zoom window, and has room for the widest digit', () => {
      const others = days.map(day => day.slice(5));
      expect(written(others.slice(2, 5), 45, 12, { others })).toEqual([others[2], others[4]]);
      setChartTextMeasurer(text => [...text].reduce((sum, letter) => sum + (letter === '4' ? 11 : 10), 0));
      const mixed = ['2026-11-11', '2026-04-14', '2026-01-01', '2026-04-24', '2026-12-31'];
      // 2 marks and 8 digits of at most 11px, and 4px between two dates.
      expect([111, 112].map(width => written(mixed, width))).toEqual([mixed.filter((_, i) => i % 2 === 0), mixed]);
    });
    it('writes a date in a narrow gutter on two lines where the rows have the height, else not at all', () => {
      const rows = (height: number) => fitAxisNames(days, { axis: 'row', width: 90, height }, font);
      expect([rows(28), rows(16)]).toEqual([days.map(day => day.replace(/-(?=\d+$)/, '-\n')), days.map(() => '·')]);
    });
  });
  describe('of a list that is no date axis (#4747)', () => {
    // Recorded on main before the date rule: each list is fitted as any other names.
    it.each([
      ['the duration bins of a menu', ['0-30', '30-45', '45-60', '60-75', '75-90', '90+'], 44, 12, ['0-30', '30-…', '45-…', '60-…', '75-…', '90+']],
      ['dates among names, at 43px', ['09-19', 'East', '09-20', 'West', '09-21', 'Main', '09-22', 'Side'], 43, 12, ['09-19', '·', '09-20', '·', '09-21', '·', '09-22', '·']],
      ['dates among names, at 44px', ['09-19', 'East', '09-20', 'West', '09-21', 'Main', '09-22', 'Side'], 44, 12, ['09…9', 'East', '09…0', 'West', '09…1', 'Main', '09…2', 'Side']],
      ['dates after an ordinary first name', ['Before', '2026-09-19', '2026-09-20', '2026-09-21'], 56, 12, ['Befo…', '20…19', '20…20', '20…21']],
      ['dates of two forms', [...Array.from({ length: 7 }, (_, i) => `2026-09-${19 + i}`), '09-26'], 60, 12, ['20…19', '20…20', '20…21', '20…22', '20…23', '20…24', '20…25', '09-26']],
      ['no months and days', ['2026-13-01', '2026-00-10', '2026-09-32', '24:00', '9/19'], 60, 12, ['20…01', '20…10', '20…32', '24:00', '9/19']],
    ])('fits %s as before', (_, names, width, height, recorded) => {
      expect(fitAxisNames(names, { axis: 'column', width, height }, font)).toEqual(recorded);
    });
  });
  it('thins no row of a declared height', () => {
    expect(fitAxisNames(ten, { axis: 'row', width: 200, height: 12 }, font, { all: true })).toEqual(ten);
  });
  it('asks the names outside a zoom window what a short form may be', () => {
    const cell = { axis: 'column', width: 84, height: 12 } as const;
    expect(fitAxisNames(['Final inspection'], cell, font)).toEqual(['Final i…']);
    expect(fitAxisNames(['Final inspection'], cell, font, { others: ['Final inspection', 'Final integration'], margin: [0, 0] })).toEqual(['·']);
  });
  it('draws nothing in an axis without a size', () => {
    expect(fitAxisNames(['a'], { axis: 'row', width: 0, height: 0 }, font)).toEqual(['']);
    expect(measured).toEqual([]);
  });
});

describe('the room of names beside a plot', () => {
  it('is that of the widest name, and stops measuring at the most there is', () => {
    expect(nameGutter({ width: 0, next: 0 }, ['a', 'abcd', 'ab'], 200, font)).toBe(40);
    measured = [];
    expect(nameGutter({ width: 0, next: 0 }, ['abcdef', 'a', 'b'], 50, font)).toBe(50);
    expect(measured).toEqual(['abcdef']);
  });
  it('measures no name twice for another width', () => {
    const scan = { width: 0, next: 0 };
    nameGutter(scan, ['a', 'abcd', 'ab'], 200, font);
    measured = [];
    expect(nameGutter(scan, ['a', 'abcd', 'ab'], 30, font)).toBe(30);
    expect(measured).toEqual([]);
  });
  it('is one line under columns unless a name would break, and never shrinks the plot by a whole line at once', () => {
    const strip = (names: string[], pitch: number, most: number) => nameStrip({ width: 0, next: 0 }, names, pitch, most, font);
    // A line is 11px here, the width of its letter being 10.
    expect([strip(['Polish'], 40, 80), strip(['Final step'], 200, 80), strip(['Final step'], 60, 80)]).toEqual([11, 11, 22]);
    expect([5, 11, 15, 22, 90].map(most => strip(['Final step'], 60, most))).toEqual([11, 11, 15, 22, 22]);
  });
});

describe('placeValues', () => {
  const words = { along: 40, across: 12, ink: 8, first: 'inside', outside: true, bleed: 0 } as const;
  const bar = (to: number, center: number, text: Partial<NonNullable<ValueBar['text']>> = {}, thickness = 14): ValueBar => ({ from: 0, to, center, thickness, text: { ...words, ...text } });
  const place = (bars: ValueBar[], obstacles: ValueObstacle[] = [], end = 300) => placeValues(bars, obstacles, { along: [-end, end], across: [0, 200] });
  it('tries the bar, then its end, then nothing', () => {
    expect(place([bar(50, 20), bar(49.9, 60), bar(260, 100, { along: 251 }), bar(0, 140)])).toEqual(['inside', 'outside', undefined, 'outside']);
  });
  it('asks the end first for a selected column, and only the bar where the end is taken', () => {
    expect(place([bar(100, 20, { first: 'outside' }), bar(280, 60, { first: 'outside' }), bar(20, 100, { outside: false })])).toEqual(['outside', 'inside', undefined]);
  });
  it('mirrors a negative bar', () => {
    expect(place([bar(-50, 20), bar(-20, 60), bar(-270, 100, { along: 270 })])).toEqual(['inside', 'outside', undefined]);
  });
  it('needs a bar as thick as the ink of its value', () => {
    expect(place([bar(100, 20, {}, 7.9), bar(100, 60, {}, 8)])).toEqual(['outside', 'inside']);
  });
  it('leaves a longer bar and the value of an earlier bar free', () => {
    // Rows 8px apart: the text of one reaches over the next.
    expect(place([bar(30, 20, {}, 6), bar(120, 28, {}, 6)])).toEqual([undefined, 'outside']);
    expect(place([bar(30, 20, {}, 6), bar(28, 28, {}, 6)])).toEqual(['outside', undefined]);
    // Bars that run the other way do not meet.
    expect(place([bar(30, 20, {}, 6), bar(-28, 28, {}, 6)])).toEqual(['outside', 'outside']);
  });
  it('keeps the values of two bars each on the side of its own end, so that a larger plot loses neither', () => {
    // The value past the end at 100 takes 105–145. In the bar to 108 there is 63–103, clear at this size only: twice as wide they would meet.
    const pair = (scale: number) => place([bar(100 * scale, 20, { first: 'outside' }, 6), bar(108 * scale, 31, {}, 8)]);
    expect([pair(1), pair(2)]).toEqual([['outside', undefined], ['outside', undefined]]);
  });
  it('keeps off a mark in the plot, on whichever side of the end it stands', () => {
    const mark = (from: number, to: number): ValueObstacle => ({ from, to, center: 20, thickness: 10 });
    expect(place([bar(20, 20)], [mark(60, 80)])).toEqual([undefined]);
    expect(place([bar(20, 20)], [mark(66, 80)])).toEqual(['outside']);
    expect(place([bar(100, 20)], [mark(60, 70)])).toEqual(['outside']);
    expect(place([bar(20, 20)], [{ ...mark(60, 80), center: 60 }])).toEqual(['outside']);
    // Between a value and the end of its bar, or past a value that hangs on it: only the boxes count.
    expect(place([bar(100, 20)], [mark(96, 98)])).toEqual(['inside']);
    expect(place([bar(100, 20)], [mark(94, 98)])).toEqual(['outside']);
  });
  it('keeps inside the room across the bars', () => {
    expect([place([bar(100, 5), bar(100, 195)]), place([bar(100, 6)])]).toEqual([[undefined, undefined], ['inside']]);
  });
  // A mark moves at a pace of its own, so in a larger plot it can cross the place of a value: a value whose place is clear is written at each
  // size, and one that the mark then crosses has to go. Between bars alone nothing is lost.
  it('loses no value when the plot grows, whatever the bars, but one that a mark then crosses', () => {
    // Fixed pseudo-random numbers: the same cases in every run.
    let seed = 4604;
    const next = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
    for (let round = 0; round < 150; round += 1) {
      const count = 1 + Math.floor(next() * 8);
      const values = Array.from({ length: count }, () => next() * 1.6 - 0.6);
      const widths = values.map(() => 10 + next() * 60);
      const first = next() < 0.5 ? 'inside' : 'outside';
      const mark = { value: next(), width: 10 + next() * 40 };
      const drawn = (along: number, across: number, marked: boolean) => placeValues(
        values.map((value, i) => bar(value * along, (i + 0.5) * across / count, { along: widths[i] ?? 0, first }, across / count * 0.6)),
        marked ? [{ from: mark.value * along + 5, to: mark.value * along + 5 + mark.width, center: 11, thickness: 12 }] : [],
        { along: [-0.6 * along, along], across: [0, across] },
      );
      /** Whether the mark meets the row of a value and what its two places span. */
      const crossed = (i: number, along: number, across: number) => {
        const [end, reach, from] = [(values[i] ?? 0) * along, 5 + (widths[i] ?? 0), mark.value * along + 5];
        return Math.abs((i + 0.5) * across / count - 11) < 12 && from < end + reach && from + mark.width > end - reach;
      };
      for (const marked of [false, true]) {
        let [wide, high] = [drawn(80, 160, marked), drawn(200, 40, marked)];
        for (let step = 1; step < 40; step += 1) {
          const [along, across] = [80 + step * 12, 40 + step * 6];
          const [wider, higher] = [drawn(along, 160, marked), drawn(200, across, marked)];
          expect(wide.filter((was, i) => was && !wider[i] && !(marked && crossed(i, along, 160))), `round ${round}, wider ${step}, marked ${marked}`).toEqual([]);
          expect(high.filter((was, i) => was && !higher[i] && !(marked && crossed(i, 200, across))), `round ${round}, higher ${step}, marked ${marked}`).toEqual([]);
          [wide, high] = [wider, higher];
        }
      }
    }
  });
});
