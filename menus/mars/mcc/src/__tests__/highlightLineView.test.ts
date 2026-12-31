import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { TimelinePlacement } from '@ap/components';
import type { HighlightMatch, HighlightMatchedBar, HighlightTarget } from '../barHighlight';
import type { HighlightLine } from '../highlightList';
import {
  projectHighlightLineContent, projectHighlightLineWalk, resolveHighlightTargetName,
  waferProblems,
} from '../highlightLineView';
import { projectHighlightLine, type HighlightLineProjectionData } from './projectHighlightLine';
import type { MccSummary } from '../summary';
import type { MccChunkPart } from '../timelineLayers';
import type { MccWaferVisits } from '../waferLinks';
import type { WaferLinkState } from '../waferRows';

const readyBarPart = { status: 'ready' } as unknown as MccChunkPart;
const failedBarPart = { status: 'failed' } as unknown as MccChunkPart;
const readingBarPart = { status: 'reading' } as unknown as MccChunkPart;
const readyWaferChunk = { status: 'ready' } as unknown as WaferLinkState;
const failedWaferChunk = { status: 'links-failed' } as unknown as WaferLinkState;
const dummyPlacement = { row: Uint32Array.of(0) } as TimelinePlacement;

function baseData(overrides: Partial<HighlightLineProjectionData> = {}): HighlightLineProjectionData {
  return {
    chunkKeys: ['c1'],
    modules: new Map([['m1', { id: 'm1', name: 'VTM1', type: 'VTM' } as MccSummary['modules'][number]]]),
    parts: new Map([['c1', readyBarPart]]),
    barsFailed: false,
    visits: {
      visits: [{ visitId: 'v1', waferName: 'W01', lotId: 'L01', enteredAt: 1000, enteredState: 'known', leftAt: null, leftState: 'outside' }],
      indexOf: new Map([['v1', 0]]),
    } as MccWaferVisits,
    visitsStatus: 'ready',
    waferDenied: false,
    waferChunks: new Map([['c1', readyWaferChunk]]),
    waferLinkStatuses: new Map([['c1', 'ready']]),
    waferLost: [],
    waferNeedsSummary: false,
    unknownWaferLabel: 'wafer 이름 모름',
    placements: new Map([['c1', dummyPlacement]]),
    selectedBarId: null,
    chosenStart: undefined,
    ...overrides,
  };
}

const makeLine = (target: HighlightTarget, off = false): HighlightLine => ({
  id: 'hl-1', target, color: 1, off,
});

const makeMatch = (bars: readonly HighlightMatchedBar[]): HighlightMatch => ({
  byChunk: new Map(),
  bars,
});

describe('projectHighlightLine (Rule 1)', () => {
  it('resolves Module and wafer names from current data by stable id, hiding wafer/Lot names when visits has no answer', () => {
    const modules = new Map([['m1', { id: 'm1', name: 'VTM1-UPDATED', type: 'VTM' } as MccSummary['modules'][number]]]);
    const visits: MccWaferVisits = {
      visits: [
        { visitId: 'v1', waferName: 'W01-UPDATED', lotId: null, enteredAt: 1000, enteredState: 'known', leftAt: null, leftState: 'outside' },
        { visitId: 'v2', waferName: 'W02', lotId: 'L01', enteredAt: 2000, enteredState: 'known', leftAt: null, leftState: 'outside' },
      ],
      indexOf: new Map([['v1', 0], ['v2', 1]]),
    };
    expect(resolveHighlightTargetName({ field: 'Module', value: 'm1', name: 'VTM1' }, modules, visits, false)).toBe('VTM1-UPDATED');
    expect(resolveHighlightTargetName({ field: 'Module', value: 'm1', name: 'VTM1' }, modules, null, false)).toBe('VTM1-UPDATED');
    expect(resolveHighlightTargetName({ field: 'Motion', value: 'Transfer', name: 'Transfer' }, modules, null, false)).toBe('Transfer');
    expect(resolveHighlightTargetName({ field: 'wafer', value: 'v1', name: 'W01' }, modules, visits, false)).toBe('W01-UPDATED');
    expect(resolveHighlightTargetName({ field: 'wafer', value: 'v1', name: 'W01' }, modules, null, false)).toBeNull();
    expect(resolveHighlightTargetName({ field: 'Lot', value: 'L01', name: 'L01' }, modules, null, false)).toBeNull();
    expect(resolveHighlightTargetName({ field: 'Module', value: 'missing-mod', name: 'OLD_MOD' }, modules, visits, false)).toBe('OLD_MOD');
    expect(resolveHighlightTargetName({ field: 'wafer', value: 'missing-visit', name: 'OLD_W' }, modules, visits, false)).toBe('OLD_W');
    expect(resolveHighlightTargetName({ field: 'Lot', value: 'missing-lot', name: 'OLD_L' }, modules, visits, false)).toBe('OLD_L');
    expect(resolveHighlightTargetName({ field: 'wafer', value: 'v1', name: 'W01' }, modules, visits, true)).toBeNull();
    expect(resolveHighlightTargetName({ field: 'Lot', value: 'L01', name: 'L01' }, modules, null, true)).toBeNull();
  });

  it('hides saved wafer/Lot names in projectHighlightLineContent while visits is loading or failed', () => {
    const lotLine = makeLine({ field: 'Lot', value: 'L01', name: 'L01' });
    const waferLine = makeLine({ field: 'wafer', value: 'v1', name: 'W01' });
    const loadingData = baseData({ visits: null, visitsStatus: 'loading', waferChunks: new Map(), waferLinkStatuses: new Map() });
    const failedData = baseData({ visits: null, visitsStatus: 'visits-failed', waferChunks: new Map(), waferLinkStatuses: new Map() });

    const lotLoading = projectHighlightLine(lotLine, makeMatch([]), loadingData);
    expect(lotLoading.status).toBe('reading');
    expect(lotLoading.name).toBeNull();
    expect(lotLoading.label).toBeNull();

    const waferFailed = projectHighlightLine(waferLine, makeMatch([]), failedData);
    expect(waferFailed.status).toBe('failed');
    expect(waferFailed.name).toBeNull();
    expect(waferFailed.label).toBeNull();
  });

  it('masks wafer/Lot lines completely when refused while keeping Module/Motion readable', () => {
    const bar: HighlightMatchedBar = { id: 'b1', start: 100, chunks: ['c1'] };
    const lotLine = makeLine({ field: 'Lot', value: 'L01', name: 'L01' });
    const modLine = makeLine({ field: 'Module', value: 'm1', name: 'VTM1' });
    const data = baseData({ waferDenied: true });

    const lotView = projectHighlightLine(lotLine, makeMatch([bar]), data);
    expect(lotView.status).toBe('refused');
    expect(lotView.name).toBeNull();
    expect(lotView.label).toBeNull();
    expect(lotView.count).toBe(0);
    expect(lotView.matches).toEqual([]);
    expect(lotView.position).toBeNull();
    expect(lotView.previousBarId).toBeUndefined();
    expect(lotView.nextBarId).toBeUndefined();

    const modView = projectHighlightLine(modLine, makeMatch([bar]), data);
    expect(modView.status).toBe('complete');
    expect(modView.label).toBe('Module VTM1');
    expect(modView.count).toBe(1);
    expect(modView.nextBarId).toBe('b1');
  });

  it('keeps count on an off wafer line without saying reading for unrequested chunks, and distinguishes failed vs partial', () => {
    const lotLineOff = makeLine({ field: 'Lot', value: 'L01', name: 'L01' }, true);
    const bar: HighlightMatchedBar = { id: 'b1', start: 100, chunks: ['c1'] };

    // Off line with c1 already read and c2 never requested -> keeps count, status partial (not reading, not complete!)
    const offView = projectHighlightLine(lotLineOff, makeMatch([bar]), baseData({
      chunkKeys: ['c1', 'c2'],
      parts: new Map([['c1', readyBarPart], ['c2', readyBarPart]]),
      waferChunks: new Map([['c1', readyWaferChunk]]),
      waferLinkStatuses: new Map([['c1', 'ready']]),
    }));
    expect(offView.status).toBe('partial');
    expect(offView.count).toBe(1);

    // On line with c2 not yet read -> reading
    const onView = projectHighlightLine(makeLine({ field: 'Lot', value: 'L01', name: 'L01' }, false), makeMatch([bar]), baseData({
      chunkKeys: ['c1', 'c2'],
      parts: new Map([['c1', readyBarPart], ['c2', readyBarPart]]),
      waferChunks: new Map([['c1', readyWaferChunk]]),
      waferLinkStatuses: new Map([['c1', 'ready']]),
    }));
    expect(onView.status).toBe('reading');

    // All links failed -> failed
    const failedView = projectHighlightLine(makeLine({ field: 'Lot', value: 'L01', name: 'L01' }), makeMatch([]), baseData({
      waferChunks: new Map([['c1', failedWaferChunk]]),
      waferLinkStatuses: new Map([['c1', 'failed']]),
      waferLost: ['c1'],
    }));
    expect(failedView.status).toBe('failed');

    // One chunk ready, one failed -> partial
    const partialView = projectHighlightLine(makeLine({ field: 'Lot', value: 'L01', name: 'L01' }), makeMatch([bar]), baseData({
      chunkKeys: ['c1', 'c2'],
      parts: new Map([['c1', readyBarPart], ['c2', readyBarPart]]),
      waferChunks: new Map([['c1', readyWaferChunk], ['c2', failedWaferChunk]]),
      waferLinkStatuses: new Map([['c1', 'ready'], ['c2', 'failed']]),
      waferLost: ['c2'],
    }));
    expect(partialView.status).toBe('partial');

    // Bars still reading -> reading
    const readingBarView = projectHighlightLine(makeLine({ field: 'Module', value: 'm1', name: 'VTM1' }), makeMatch([]), baseData({
      parts: new Map([['c1', readingBarPart]]),
    }));
    expect(readingBarView.status).toBe('reading');

    // Bars failed -> failed
    const failedBarView = projectHighlightLine(makeLine({ field: 'Module', value: 'm1', name: 'VTM1' }), makeMatch([]), baseData({
      parts: new Map([['c1', failedBarPart]]),
      barsFailed: true,
    }));
    expect(failedBarView.status).toBe('failed');
  });

  it('property: position and previous/next neighbours obey the single-walker invariant for off or on, chosen or not', () => {
    const barArb = fc.record({
      id: fc.string({ minLength: 1, maxLength: 6 }),
      start: fc.integer({ min: 0, max: 500 }),
      placed: fc.boolean(),
    });

    fc.assert(fc.property(
      fc.uniqueArray(barArb, { selector: b => b.id, minLength: 0, maxLength: 12 }),
      fc.boolean(),
      fc.option(fc.integer({ min: 0, max: 15 }), { nil: null }),
      fc.option(fc.integer({ min: 0, max: 500 }), { nil: undefined }),
      (rawBars, off, chosenPick, fallbackStart) => {
        const sorted = [...rawBars].sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const bars: HighlightMatchedBar[] = sorted.map(b => ({
          id: b.id,
          start: b.start,
          chunks: [b.placed ? 'placed' : 'unplaced'],
        }));
        const placements = new Map<string, TimelinePlacement>([['placed', dummyPlacement]]);
        const chosenMatch = chosenPick !== null && chosenPick < bars.length ? bars[chosenPick] : undefined;
        const selectedBarId = chosenMatch ? chosenMatch.id : chosenPick !== null ? 'other-bar' : null;
        const chosenStart = chosenMatch ? chosenMatch.start : selectedBarId !== null ? fallbackStart : undefined;

        const viewOn = projectHighlightLine(
          makeLine({ field: 'Module', value: 'm1', name: 'VTM1' }, false),
          makeMatch(bars),
          baseData({ placements, selectedBarId, chosenStart }),
        );
        const viewOff = projectHighlightLine(
          makeLine({ field: 'Module', value: 'm1', name: 'VTM1' }, off),
          makeMatch(bars),
          baseData({ placements, selectedBarId, chosenStart }),
        );

        // Off or on produces identical position and neighbours
        expect(viewOff.position).toBe(viewOn.position);
        expect(viewOff.previousBarId).toBe(viewOn.previousBarId);
        expect(viewOff.nextBarId).toBe(viewOn.nextBarId);

        const isPlaced = (id: string) => sorted.find(b => b.id === id)?.placed === true;
        if (viewOn.previousBarId !== undefined) expect(isPlaced(viewOn.previousBarId)).toBe(true);
        if (viewOn.nextBarId !== undefined) expect(isPlaced(viewOn.nextBarId)).toBe(true);

        if (chosenMatch) {
          const idx = bars.findIndex(b => b.id === chosenMatch.id);
          expect(viewOn.position).toBe(idx + 1);
          const expectedPrev = [...bars.slice(0, idx)].reverse().find(b => isPlaced(b.id))?.id;
          const expectedNext = bars.slice(idx + 1).find(b => isPlaced(b.id))?.id;
          expect(viewOn.previousBarId).toBe(expectedPrev);
          expect(viewOn.nextBarId).toBe(expectedNext);
        } else {
          // Position is ALWAYS null until a bar of this line is chosen
          expect(viewOn.position).toBeNull();
          if (chosenStart !== undefined) {
            const expectedPrev = [...bars].reverse().find(b => b.start < chosenStart && isPlaced(b.id))?.id;
            const expectedNext = bars.find(b => b.start > chosenStart && isPlaced(b.id))?.id;
            expect(viewOn.previousBarId).toBe(expectedPrev);
            expect(viewOn.nextBarId).toBe(expectedNext);
          } else {
            expect(viewOn.previousBarId).toBeUndefined();
            expect(viewOn.nextBarId).toBe(bars.find(b => isPlaced(b.id))?.id);
          }
        }
      },
    ), { numRuns: 100 });
  });

  it('C8 probe: marks an off wafer line with half of its link chunks unrequested as partial without reading', () => {
    const lotLineOff = makeLine({ field: 'Lot', value: 'L01', name: 'L01' }, true);
    const bar: HighlightMatchedBar = { id: 'b1', start: 100, chunks: ['c1'] };
    const offHalf = projectHighlightLine(lotLineOff, makeMatch([bar]), baseData({
      chunkKeys: ['c1', 'c2'],
      parts: new Map([['c1', readyBarPart], ['c2', readyBarPart]]),
      waferChunks: new Map([['c1', readyWaferChunk]]),
      waferLinkStatuses: new Map([['c1', 'ready']]),
    }));
    expect(offHalf.status).toBe('partial');
    expect(offHalf.count).toBe(1);
  });

  it('C8: marks an off line with pending base bar windows as partial, never reading', () => {
    const bar: HighlightMatchedBar = { id: 'b1', start: 100, chunks: ['c1'] };
    const modOff = projectHighlightLine(makeLine({ field: 'Module', value: 'm1', name: 'VTM1' }, true), makeMatch([bar]), baseData({
      chunkKeys: ['c1', 'c2'],
      parts: new Map([['c1', readyBarPart], ['c2', readingBarPart]]),
    }));
    expect(modOff.status).toBe('partial');
    expect(modOff.count).toBe(1);

    const lotOff = projectHighlightLine(makeLine({ field: 'Lot', value: 'L01', name: 'L01' }, true), makeMatch([bar]), baseData({
      chunkKeys: ['c1', 'c2'],
      parts: new Map([['c1', readyBarPart], ['c2', readingBarPart]]),
      waferChunks: new Map([['c1', readyWaferChunk]]),
      waferLinkStatuses: new Map([['c1', 'ready']]),
    }));
    expect(lotOff.status).toBe('partial');
    expect(lotOff.count).toBe(1);
  });

  it('C9 probe: does not wrap nextBarId to the first match when a nonmatching chosen bar is past every match', () => {
    const bars: HighlightMatchedBar[] = [
      { id: 'b1', start: 100, chunks: ['c1'] },
      { id: 'b2', start: 200, chunks: ['c1'] },
    ];
    const view = projectHighlightLine(
      makeLine({ field: 'Module', value: 'm1', name: 'VTM1' }),
      makeMatch(bars),
      baseData({ selectedBarId: 'other-late', chosenStart: 300 }),
    );
    expect(view.position).toBeNull();
    expect(view.previousBarId).toBe('b2');
    expect(view.nextBarId).toBeUndefined();
  });

  it('C21: shows unknown wafer name for a present unnamed visit and keeps saved name only when absent', () => {
    const modules = new Map([['m1', { id: 'm1', name: 'VTM1', type: 'VTM' } as MccSummary['modules'][number]]]);
    const visits: MccWaferVisits = {
      visits: [
        { visitId: 'v1', waferName: null, lotId: null, enteredAt: 1000, enteredState: 'known', leftAt: null, leftState: 'outside' },
      ],
      indexOf: new Map([['v1', 0]]),
    };
    const bar: HighlightMatchedBar = { id: 'b1', start: 100, chunks: ['c1'] };

    // Present visit with waferName: null -> resolveHighlightTargetName returns null, label is «wafer 이름 모름»
    expect(resolveHighlightTargetName({ field: 'wafer', value: 'v1', name: 'W01' }, modules, visits, false)).toBeNull();
    const unnamedView = projectHighlightLine(
      makeLine({ field: 'wafer', value: 'v1', name: 'W01' }),
      makeMatch([bar]),
      baseData({ visits }),
    );
    expect(unnamedView.name).toBeNull();
    expect(unnamedView.label).toBe('wafer 이름 모름');
    expect(unnamedView.count).toBe(1);
    expect(unnamedView.status).toBe('complete');

    // Absent visit in a present answer -> keeps saved name
    expect(resolveHighlightTargetName({ field: 'wafer', value: 'missing-v', name: 'W99' }, modules, visits, false)).toBe('W99');
    const missingView = projectHighlightLine(
      makeLine({ field: 'wafer', value: 'missing-v', name: 'W99' }),
      makeMatch([]),
      baseData({ visits }),
    );
    expect(missingView.name).toBe('W99');
    expect(missingView.label).toBe('wafer W99');
  });

  it('waferProblems keeps every cause and gives one entry for each thing to do, and a refusal stands alone', () => {
    const fine = { denied: false, visits: 'ok', linksFailed: false, linksTooLarge: false, linksChanged: false } as const;
    for (const visits of ['ok', 'failed', 'too-large'] as const) for (let bits = 0; bits < 8; bits++) {
      const state = { ...fine, visits, linksFailed: Boolean(bits & 1), linksTooLarge: Boolean(bits & 2), linksChanged: Boolean(bits & 4) };
      expect(waferProblems({ ...state, denied: true })).toEqual([{ kind: 'denied', names: ['waferDenied'] }]);
      const said = waferProblems(state).flatMap(({ kind, names }) => names.map(name => `${kind}:${name}`));
      expect(said).toEqual([
        ...(visits === 'failed' ? ['failed:waferVisitsFailed'] : []), ...(state.linksFailed ? ['failed:waferLinksFailed'] : []),
        ...(visits === 'too-large' ? ['too-large:waferVisitsTooLarge'] : []), ...(state.linksTooLarge ? ['too-large:waferLinksTooLarge'] : []),
        ...(state.linksChanged ? ['changed:changedChunk'] : []),
      ]);
      const kinds = waferProblems(state).map(({ kind }) => kind);
      expect(new Set(kinds).size).toBe(kinds.length);
    }
  });

  it('Q1: projectHighlightLineContent for a Module line needs only bar data and projectHighlightLineWalk extends it', () => {
    const bars: HighlightMatchedBar[] = [
      { id: 'b1', start: 100, chunks: ['c1'] },
      { id: 'b2', start: 200, chunks: ['c1'] },
    ];
    const barData = {
      chunkKeys: ['c1'],
      modules: new Map([['m1', { id: 'm1', name: 'VTM1', type: 'VTM' } as MccSummary['modules'][number]]]),
      parts: new Map([['c1', readyBarPart]]),
      barsFailed: false,
    };
    const content = projectHighlightLineContent(makeLine({ field: 'Module', value: 'm1', name: 'VTM1' }), makeMatch(bars), barData);
    expect(content.label).toBe('Module VTM1');
    expect(content.status).toBe('complete');
    expect(content.count).toBe(2);

    const walk1 = projectHighlightLineWalk(content, { placements: new Map([['c1', dummyPlacement]]), selectedBarId: 'b1', chosenStart: 100 });
    const walk2 = projectHighlightLineWalk(content, { placements: new Map([['c1', dummyPlacement]]), selectedBarId: 'b2', chosenStart: 200 });
    expect(walk1.position).toBe(1);
    expect(walk1.nextBarId).toBe('b2');
    expect(walk2.position).toBe(2);
    expect(walk2.previousBarId).toBe('b1');
    expect(walk1.match).toBe(content.match);
    expect(walk2.match).toBe(content.match);
  });
});
