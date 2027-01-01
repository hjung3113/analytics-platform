// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import type { TimelineRows, TimelineView } from '@ap/components';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse } from '@ap/contracts';
import { CircleGauge } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY, type MccWaferVisitRow } from '../endpoints';
import { useCompareSource, useCompareVisits } from '../compare/useCompareReads';
import { manifests } from '../index';
import { MCC_PERMISSION } from '../permission';
import type { MccSummary } from '../summary';
import { useWaferReadIdentity, useWaferRows, useWaferStart } from '../useWaferRows';
import { useTimelineLayers, type MccChunkPart } from '../timelineLayers';
import * as waferLinksModule from '../waferLinks';
import { buildWaferRows, firstWaferInSight, readWaferChunk, readWaferLinks, waferChunkState, waferWords, type WaferRows } from '../waferRows';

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
      rows: { rows: model?.rows ?? [], placements, failed: failures }, words: () => undefined,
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
        const model = visitRead === 'ready' && !denied ? buildWaferRows(visits, 'ko') : null;
        expect(model?.rows.map(row => row.id) ?? []).toEqual(visitRead === 'ready' && !denied ? order.map(id) : []);
        const visible = [];
        const placements = new Map();
        const pieces = new Map<string, MccChunkPart>();
        const failures: { from: number; to: number }[] = [];
        for (const slot of [0, 1]) {
          if (barReads[slot] !== 'ready') continue;
          const link = linkReads[slot];
          const data = barChunk(slot, version);
          pieces.set(data.chunk.key, { status: 'ready', data, response });
          const part = { data: answer(slot, version, link === 'missing') };
          const result = waferChunkState({
            changed: false, denied, visits: visitRead === 'ready' ? 'ready' : visitRead === 'failed' ? 'visits-failed' : 'loading',
            links: link === 'failed' ? 'failed' : link === 'ready' || link === 'missing'
              ? () => model ? readWaferChunk(data, model, part) : readWaferLinks(data.chunk, null, part) : 'loading',
          });
          const expected = denied ? 'denied'
            : link === 'failed' ? 'links-failed'
            : visitRead === 'failed' ? 'visits-failed'
            : link === 'waiting' ? 'loading'
            : visitRead !== 'ready' ? 'loading'
            : link === 'missing' ? 'missing-visit' : 'ready';
          expect(result.status).toBe(expected);
          if (result.status === 'links-failed' || result.status === 'visits-failed' || result.status === 'missing-visit') {
            failures.push({ from: data.chunk.from, to: data.chunk.to });
          }
          if (model && 'placement' in result && 'bar' in result.placement) {
            const { placement } = result;
            const rows = Array.from(result.placement.bar, (bar, index) => [bar, model.rows[placement.row[index]!]!.id]);
            const expectedRows = [[0, id('first')], [0, id(slot ? 'second' : 'outside')], [1, id('none')], [2, id('unknown-link')]];
            expect(rows).toEqual(expectedRows);
            visible.push({ chunk: data.chunk, placement });
            placements.set(data.chunk.key, placement);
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
it.each(Array.from({ length: 12 }, (_, i) => 492200 + i))('matches the row and chunk tables for scene %i', run, 1000);

const times = ['2026-09-25T09:00:00', '2026-09-25T09:30:00', '2026-09-25T10:00:00'] as const;
const actualDomain = [wallClockEpochMs(times[0])!, wallClockEpochMs(times[2])!] as const;
const summary: MccSummary = {
  modules: [{ id: 'm', name: 'Module fixture', type: 'PM' }],
  kinds: [{ moduleId: 'm', motion: 'Process' }],
  kindOf: () => 0,
  revision: 'v1',
  chunks: [0, 1].map((piece) => ({ key: `${piece}/0`, params: { from: times[piece]!, to: times[piece + 1]!, version: 'v1' } })),
};
const registry = createRegistry({
  spaces: [{ id: spaceId('mars'), label: { ko: 'MARS', en: 'MARS' }, description: { ko: 'MARS', en: 'MARS' }, homeMenuId: 'mcc' }],
  groups: [{ id: groupId('mcc'), label: { ko: 'MCC', en: 'MCC' }, icon: CircleGauge, space: spaceId('mars') }],
  menus: manifests,
  permissions: [MCC_PERMISSION],
});
const session = testSession([MCC_PERMISSION], { scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 }] });
const protectedResponse = {
  ...response, assessments: [{ kind: 'collection', state: 'clear' }, { kind: 'coverage', state: 'clear' }],
} satisfies typeof response;
const visitsReply = (rows: MccWaferVisitRow[]) => ({
  ...protectedResponse, data: packColumnarRows(rows, { dictionary: MCC_WAFER_VISITS_DICTIONARY }),
});
const linksReply = (piece: number, missing = false) => ({ ...protectedResponse, data: answer(piece, 0, missing) });

it.each(Array.from({ length: extra ? 200 : 12 }, (_, i) => 492200 + i))('joins held answers in the wafer reader for seed %i', async seed => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const before = window.location.pathname + window.location.search;
  window.history.replaceState(null, '', `/mars/mcc?v=1&scopeId=MEM&from=${times[0]}&to=${times[2]}&selectedEquipmentIds=SYNTH`);
  const root = createRoot(document.createElement('div'));
  const held = new Map<string, (reply: MenuQueryResponse<unknown>) => void>();
  const adapter = testAdapter({
    session: () => session,
    menuQuery: req => new Promise(resolve => {
      held.set(req.endpoint === 'mcc.waferVisits' ? 'visits' : (req.params as { from: string }).from, resolve);
    }),
  });
  let current: {
    visitRead: ReturnType<typeof useCompareVisits>['read'];
    wafer: ReturnType<typeof useWaferRows>;
    source: ReturnType<typeof useCompareSource>;
  };
  let enabled = true, chosen = 0, chosenId = '0/0';
  let parts = new Map<string, MccChunkPart>();
  function putBars(piece: number, reversed = false) {
    const bar = barChunk(piece, 0);
    const from = wallClockEpochMs(times[piece]!)!, to = wallClockEpochMs(times[piece + 1]!)!;
    const shift = (values: Float64Array) => Float64Array.from(reversed ? [...values].reverse() : values, value => from + value);
    const chunk = { ...bar.chunk, from, to, start: shift(bar.chunk.start), end: shift(bar.chunk.end),
      barId: (i: number) => bar.chunk.barId(reversed ? 2 - i : i) };
    parts = new Map(parts).set(chunk.key, { status: 'ready', data: { ...bar, chunk }, response });
  }
  function Probe({ enabled, chosen, chosenId, parts }: {
    enabled: boolean; chosen: number; chosenId: string; parts: ReadonlyMap<string, MccChunkPart>;
  }) {
    const identity = useWaferReadIdentity(summary.revision);
    const key = summary.chunks[chosen]!.key;
    const read = useCompareVisits(true, summary.revision, identity);
    const wafer = useWaferRows(enabled, summary, [times[0], times[2]], parts, read, 'ko', identity, actualDomain, key);
    const part = parts.get(key);
    const chunk = part?.status === 'ready' ? part.data.chunk : undefined;
    const index = chunk ? chunk.start.findIndex((_start, i) => chunk.barId(i) === chosenId) : -1;
    const source = useCompareSource(chunk && index >= 0 ? { id: chosenId, chunk, index } : undefined, read, wafer);
    current = { visitRead: read.read, wafer, source };
    return null;
  }
  const render = () => root.render(createElement(I18nProvider, null,
    createElement(PlatformProvider, { registry, adapter, children: createElement(Probe, { enabled, chosen, chosenId, parts }) })));
  const publish = (key: string, reply: MenuQueryResponse<unknown>) => {
    const accept = held.get(key);
    expect(accept, key).toBeDefined();
    held.delete(key);
    accept!(reply);
  };
  const settle = async (advance: () => void) => {
    await act(async () => advance());
    await act(async () => { vi.advanceTimersToNextFrame(); });
  };
  const placement = (piece: number) => {
    const { wafer } = current;
    const key = summary.chunks[piece]!.key;
    const result = wafer.rows.placements.get(key);
    const part = parts.get(key);
    if (!result || !('bar' in result) || part?.status !== 'ready') return [];
    return Array.from(result.bar, (index, i) => [
      part.data.chunk.barId(index), wafer.rows.rows[result.row[i]!]!.id,
    ]).sort();
  };
  const expected = (piece: number) => [
    ['0/0', id('first')], ['0/0', id(piece ? 'second' : 'outside')], ['0/1', id('none')], ['0/2', id('unknown-link')],
  ].sort();
  try {
    await settle(() => render());
    expect([...held.keys()].sort()).toEqual(['visits', times[0], times[1]].sort());
    const order = fc.sample(fc.shuffledSubarray(['visits', 'links', 'bars', 'away'], { minLength: 4 }), { seed, numRuns: 1 })[0]!;
    let visitsDone = false, linksDone = false, readSecond = false, barsDone = false;
    for (const step of order) {
      await settle(() => {
        if (step === 'visits') {
          publish('visits', visitsReply(list));
          visitsDone = true;
        } else if (step === 'links') {
          publish(times[0], linksReply(0));
          publish(times[1], linksReply(1));
          linksDone = true;
          readSecond = enabled;
        } else if (step === 'bars') {
          putBars(0);
          putBars(1);
          render();
          barsDone = true;
        } else {
          enabled = false;
          render();
        }
      });
      for (const piece of [0, 1]) {
        const read = linksDone && (piece === 0 || readSecond);
        expect(placement(piece), `${step}, ${piece}: ${current!.visitRead.status}, ${current!.wafer.chunks.get(summary.chunks[piece]!.key)?.status}`)
          .toEqual(enabled && visitsDone && read && barsDone ? expected(piece) : []);
        if (!enabled && piece === 0 && visitsDone && read && barsDone) {
          expect(current!.source).toMatchObject({ status: 'linked', visit: { visitId: 'first' } });
        }
      }
    }
    enabled = true;
    await settle(() => render());
    if (current!.wafer.linkParts.get(summary.chunks[1]!.key)?.status !== 'ready') {
      await settle(() => publish(times[1], linksReply(1)));
    }
    expect(placement(1)).toEqual(expected(1));
    await settle(() => { putBars(0, true); render(); });
    expect(placement(0)).toEqual(expected(0));

    await settle(() => current.visitRead.retry());
    await settle(() => publish('visits', visitsReply([...list].reverse())));
    expect(placement(0)).toEqual(expected(0));
    expect(placement(1)).toEqual(expected(1));
    expect(current!.wafer.rows.rows.map(row => row.id)).toEqual(['outside', 'first', 'second', 'unknown', 'none', 'unknown-link'].map(id));
    await settle(() => { chosen = 1; chosenId = '0/1'; render(); });
    expect(current!.source.status).toBe('none');
    await settle(() => { chosenId = '0/0'; render(); });
    expect(current!.source).toMatchObject({ status: 'linked', visit: { visitId: 'first' } });

    await settle(() => current.wafer.retry([summary.chunks[1]!.key]));
    await settle(() => publish(times[1], { ...protectedResponse, data: { count: 1, columns: {} } }));
    expect(current!.source.status).toBe('failed');
    expect(placement(1)).toEqual([]);
    await settle(() => current.wafer.retry([summary.chunks[1]!.key]));
    await settle(() => publish(times[1], linksReply(1)));
    expect(placement(1)).toEqual(expected(1));

    await settle(() => { enabled = false; current.wafer.retry([summary.chunks[1]!.key]); render(); });
    await settle(() => publish(times[1], { ...protectedResponse, outcome: 'forbidden', data: null }));
    expect(current!.source.status).toBe('denied');
    expect(current!.wafer.rows.rows).toEqual([]);
    expect(placement(0)).toEqual([]);
    await settle(() => { enabled = true; render(); });
    expect(current!.wafer.rows.rows).toEqual([]);
    await settle(() => current.wafer.retryAccess());
    await settle(() => {
      publish('visits', visitsReply(list));
      publish(times[0], linksReply(0));
      publish(times[1], linksReply(1));
    });
    expect(placement(0)).toEqual(expected(0));
    expect(placement(1)).toEqual(expected(1));
  } finally {
    act(() => root.unmount());
    window.history.replaceState(null, '', before);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
}, 1000);

it('reports loading then visits-failed from chunks and readOf while decoding valid links once when visits fail', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const decodeSpy = vi.spyOn(waferLinksModule, 'decodeMccWaferLinks');
  const before = window.location.pathname + window.location.search;
  window.history.replaceState(null, '', `/mars/mcc?v=1&scopeId=MEM&from=${times[0]}&to=${times[2]}&selectedEquipmentIds=SYNTH`);
  const root = createRoot(document.createElement('div'));
  const held = new Map<string, (reply: MenuQueryResponse<unknown>) => void>();
  const adapter = testAdapter({
    session: () => session,
    menuQuery: req => new Promise(resolve => {
      held.set(req.endpoint === 'mcc.waferVisits' ? 'visits' : (req.params as { from: string }).from, resolve);
    }),
  });
  let current: { wafer: ReturnType<typeof useWaferRows> } | undefined;
  const bar = barChunk(0, 0);
  const from = wallClockEpochMs(times[0])!, to = wallClockEpochMs(times[1])!;
  const shift = (values: Float64Array) => Float64Array.from(values, value => from + value);
  const chunk = { ...bar.chunk, from, to, start: shift(bar.chunk.start), end: shift(bar.chunk.end) };
  const parts = new Map<string, MccChunkPart>([[chunk.key, { status: 'ready', data: { ...bar, chunk }, response }]]);

  function Probe() {
    const identity = useWaferReadIdentity(summary.revision);
    const read = useCompareVisits(true, summary.revision, identity);
    const wafer = useWaferRows(true, summary, [times[0], times[2]], parts, read, 'ko', identity, actualDomain, chunk.key);
    current = { wafer };
    return null;
  }

  const settle = async (advance: () => void) => {
    await act(async () => advance());
    await act(async () => { vi.advanceTimersToNextFrame(); });
  };
  const publish = (key: string, reply: MenuQueryResponse<unknown>) => {
    const accept = held.get(key);
    expect(accept, key).toBeDefined();
    held.delete(key);
    accept!(reply);
  };

  try {
    await settle(() => root.render(createElement(I18nProvider, null,
      createElement(PlatformProvider, { registry, adapter, children: createElement(Probe) }))));
    expect(held.has('visits')).toBe(true);
    expect(held.has(times[0])).toBe(true);

    await settle(() => publish(times[0], linksReply(0)));
    expect(current!.wafer.chunks.get(chunk.key)?.status).toBe('loading');
    const loadingSurface = current!.wafer.readOf([chunk.key]);
    expect(loadingSurface.chunks.get(chunk.key)?.status).toBe('loading');
    expect(loadingSurface.lost).toEqual([]);
    expect(decodeSpy).toHaveBeenCalledTimes(1);

    await settle(() => publish('visits', { ...protectedResponse, outcome: 'error', data: null }));
    expect(current!.wafer.chunks.get(chunk.key)?.status).toBe('visits-failed');
    const failedSurface = current!.wafer.readOf([chunk.key]);
    expect(failedSurface.chunks.get(chunk.key)?.status).toBe('visits-failed');
    expect(failedSurface.lost).toEqual([]);
    expect(decodeSpy).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    decodeSpy.mockRestore();
    window.history.replaceState(null, '', before);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
}, 5000);
