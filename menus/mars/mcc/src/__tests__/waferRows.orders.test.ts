// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import type { TimelineRows, TimelineView } from '@ap/components';
import { packColumnarRows } from '@ap/contracts';
import { MCC_WAFER_LINKS_DICTIONARY, type MccWaferVisitRow } from '../endpoints';
import { useWaferStart } from '../useWaferRows';
import { useTimelineLayers, type MccChunkPart } from '../timelineLayers';
import { buildWaferRows, firstWaferInSight, readWaferChunk, waferWords, type WaferRows } from '../waferRows';

const events = [
  'wafer', 'module', 'time', 'bars', 'bars-failed', 'bars-retry', 'visits', 'visits-failed', 'visits-denied',
  'visits-retry', 'links', 'links-failed', 'links-missing', 'links-denied', 'links-retry', 'summary', 'choose', 'release',
] as const;
const scene = fc.array(fc.record({ type: fc.constantFrom(...events), piece: fc.constantFrom(0, 1) }), { minLength: 50, maxLength: 80 });

const names = ['outside', 'first', 'second', 'unknown'] as const;
const order = [...names, 'none', 'unknown-link'];
const visit = (visitId: string, at: number | null, enteredState: MccWaferVisitRow['enteredState']): MccWaferVisitRow => ({
  visitId, waferName: visitId, lotId: 'L', enteredAt: at, enteredState, leftAt: null, leftState: 'unknown',
});
const list = [
  visit('unknown', null, 'unknown'), visit('second', 32, 'known'), visit('outside', null, 'outside'), visit('first', 2, 'known'),
];
const id = (name: string) => name === 'none' ? 'wafer-none' : name === 'unknown-link' ? 'wafer-unknown' : JSON.stringify(['wafer', name]);
const visits = { visits: list, indexOf: new Map(list.map(({ visitId }, i) => [visitId, i])) };

function barChunk(piece: number, version: number) {
  return {
    chunk: { key: `${piece}/${version}`, from: piece * 30, to: (piece + 1) * 30, carried: piece,
      start: Float64Array.of(5, piece * 30 + 15, piece * 30 + 21), end: Float64Array.of(35, piece * 30 + 17, piece * 30 + 24),
      barId: (i: number) => `${version}/${i}` },
    columns: { kind: Uint16Array.of(0, 0, 0) }, gaps: [],
  };
}

function answer(piece: number, version: number, missing: boolean) {
  return packColumnarRows([
    { barId: `${version}/0`, state: 'wafer', visitId: missing ? 'absent' : 'first' },
    { barId: `${version}/0`, state: 'wafer', visitId: piece ? 'second' : 'outside' },
    { barId: `${version}/1`, state: 'none', visitId: null },
    { barId: `${version}/2`, state: 'unknown', visitId: null },
  ], { dictionary: MCC_WAFER_LINKS_DICTIONARY })!;
}

const domain: [number, number] = [0, 60];
const response: Extract<MccChunkPart, { status: 'ready' }>['response'] = {
  outcome: 'ok', data: { count: 1, columns: {} }, trust: null, assessments: [], correlationId: 'fixture',
};

function run(seed: number) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const root = createRoot(document.createElement('div'));
  let time: [number, number] = [0, 30], topRowId: string | null = null;
  const moves = new Set<Parameters<TimelineView['onMove']>[0]>();
  const set = vi.fn<TimelineView['set']>(next => { topRowId = next.topRowId ?? null; });
  const view: TimelineView = {
    get: () => ({ time, topRowId, rowHeight: 24 }), set,
    onMove: fn => { moves.add(fn); return () => { moves.delete(fn); }; },
    subscribe: () => () => {}, revealBar: () => false,
  };
  let timeline: ReturnType<typeof useTimelineLayers>['timeline'] | undefined;
  function Probe({ wafer, model, placements, pieces, generation, failures }: {
    wafer: boolean; model: WaferRows | null; placements: TimelineRows['placements'];
    pieces: ReadonlyMap<string, MccChunkPart>; generation: number; failures: readonly { from: number; to: number }[];
  }) {
    useWaferStart(wafer, model, placements, pieces, view, domain, true);
    timeline = useTimelineLayers(pieces, {
      modules: [{ id: 'm', name: 'Module fixture', type: 'PM' }],
      kinds: [{ moduleId: 'm', motion: 'Process' }],
      kindOf: () => 0,
      revision: String(generation),
      chunks: [0, 1].map(i => ({ key: `${i}/${generation}`, params: { from: '', to: '', version: String(generation) } })),
    }, domain, 'fixture', wafer ? 'wafer' : 'module', 'ko', {
      rows: { rows: model?.rows ?? [], placements }, failures, words: () => undefined,
    }).timeline;
    return null;
  }

  try {
    fc.assert(fc.property(scene, steps => {
      let wafer = false, picked = false, pending = false, version = 0, slotInView = 0;
      let barReads = ['waiting', 'waiting'], linkReads = ['waiting', 'waiting'], visitRead = 'waiting';
      let startCount = 0;
      for (const { type, piece } of steps) {
        switch (type) {
          case 'wafer': if (!wafer) pending = true; wafer = true; break;
          case 'module': wafer = false; pending = false; break;
          case 'time':
            slotInView = piece;
            time = [piece * 30, (piece + 1) * 30];
            for (const notify of moves) notify({ phase: 'start', by: 'person', state: view.get() });
            pending = false;
            break;
          case 'bars': barReads[piece] = 'ready'; break;
          case 'bars-failed': barReads[piece] = 'failed'; break;
          case 'bars-retry': barReads[piece] = 'waiting'; break;
          case 'visits': visitRead = 'ready'; break;
          case 'visits-failed': visitRead = 'failed'; break;
          case 'visits-denied': visitRead = 'denied'; break;
          case 'visits-retry': visitRead = 'waiting'; break;
          case 'links': linkReads[piece] = 'ready'; break;
          case 'links-failed': linkReads[piece] = 'failed'; break;
          case 'links-missing': linkReads[piece] = 'missing'; break;
          case 'links-denied': linkReads[piece] = 'denied'; break;
          case 'links-retry': linkReads[piece] = 'waiting'; break;
          case 'summary':
            version++;
            barReads = ['waiting', 'waiting'];
            linkReads = ['waiting', 'waiting'];
            visitRead = 'waiting';
            break;
          case 'choose': picked = true; break;
          case 'release': picked = false; break;
        }
        const denied = visitRead === 'denied' || linkReads.includes('denied');
        const unavailable = denied ? 'denied' : visitRead === 'failed' ? 'visits-failed' : 'loading';
        const model = visitRead === 'ready' && !denied ? buildWaferRows(visits, 'ko') : null;
        expect(model?.rows.map(row => row.id) ?? []).toEqual(visitRead === 'ready' && !denied ? order.map(id) : []);
        const visible = [];
        const placements = new Map();
        const pieces = new Map<string, MccChunkPart>();
        const failures: { from: number; to: number }[] = [];
        for (const slot of [0, 1]) {
          if (barReads[slot] !== 'ready') continue;
          const link = linkReads[slot];
          const part = link === 'ready' || link === 'missing' ? { status: 'ready' as const, data: answer(slot, version, link === 'missing') }
            : link === 'failed' ? { status: 'failed' as const } : undefined;
          const data = barChunk(slot, version);
          pieces.set(data.chunk.key, { status: 'ready', data, response });
          const result = readWaferChunk(data, model, part, unavailable);
          const expected = denied ? 'denied' : visitRead === 'failed' ? 'visits-failed'
            : visitRead !== 'ready' || link === 'waiting' ? 'loading'
            : link === 'failed' ? 'links-failed' : link === 'missing' ? 'missing-visit' : 'ready';
          expect(result.status).toBe(expected);
          if (result.status === 'links-failed' || result.status === 'visits-failed' || result.status === 'missing-visit') {
            failures.push({ from: data.chunk.from, to: data.chunk.to });
          }
          if (result.status === 'ready' && model && 'bar' in result.placement) {
            const rows = Array.from(result.placement.bar, (bar, index) => [bar, model.rows[result.placement.row[index]!]!.id]);
            const expectedRows = [[0, id('first')], [0, id(slot ? 'second' : 'outside')], [1, id('none')], [2, id('unknown-link')]];
            expect(rows).toEqual(expectedRows);
            visible.push({ chunk: data.chunk, placement: result.placement });
            placements.set(data.chunk.key, result.placement);
          }
          if ((wafer || picked) && expected !== 'ready') {
            expect(waferWords(result, 1, model?.visits ?? null, 'ko')).not.toMatch(/wafer 없음|wafer 연결 모름/u);
          }
        }
        const visibleHasLinks = barReads[slotInView] === 'ready' && linkReads[slotInView] === 'ready';
        const expectedFirst = visibleHasLinks ? id(slotInView ? 'first' : 'outside') : null;
        if (wafer && model) expect(firstWaferInSight(model, visible, time)).toBe(expectedFirst);
        act(() => root.render(createElement(Probe, { wafer, model, placements, pieces, generation: version, failures })));
        act(() => { vi.advanceTimersToNextFrame(); vi.advanceTimersToNextFrame(); });
        if (wafer && visitRead === 'ready' && !denied && pending) {
          startCount++;
          pending = false;
          expect(set).toHaveBeenLastCalledWith({ topRowId: expectedFirst });
        }
        expect(set).toHaveBeenCalledTimes(startCount);
        expect(timeline?.overview.rows.map(row => row.label)).toEqual(['Module fixture']);
        expect([...timeline?.overview.placements ?? []]).toEqual([...pieces.keys()].map(key => [key, { row: Uint32Array.of(0, 0, 0) }]));
        if (!wafer) expect(timeline?.rows).toBe(timeline?.overview);
      }
    }), { seed, numRuns: 1, endOnFailure: true });
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
}

const extra = process.env.MCC_WAFER_ORDER_SWEEP === '1';
it.each(Array.from({ length: extra ? 200 : 12 }, (_, i) => 492200 + i))('matches the row and chunk tables for scene %i', run, 1000);
