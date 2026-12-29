// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  sumTimelineRange,
  type DecodedTimelineChunk,
  type TimelineChunk,
  type TimelineColumns,
  type TimelineRowBasis,
} from '@ap/components';
import { NO_FEATURES, contextCapabilities, groupId, packColumnarRows, spaceId, type ColumnarRows, type PlatformAdapter } from '@ap/contracts';
import {
  I18nProvider,
  PlatformProvider,
  createRegistry,
  useProtectedChunks,
  type MenuEntry,
  type ProtectedChunkDescriptor,
  type ProtectedChunks,
} from '@ap/kernel';
// eslint-disable-next-line no-restricted-imports -- this test joins the mock server, the Kernel hook and the decoding; pages still never import the mock.
import { EQUIPMENT, createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { MCC_BARS_DICTIONARY, MCC_CONTEXT, MCC_PERMISSION, mcc, type MccBarRow, type MccBarsParams, type MccSummaryRow } from '../endpoints';
import { mccRowBasis } from '../rowBases';
import { decodeMccBars, readMccSummary, type MccSummary } from '../summary';
// eslint-disable-next-line ap/no-menu-mock-import -- this test joins the mock server, the Kernel hook and the decoding; pages still never import the mock.
import { bumpMccChunkVersion, generateMccBars, mccMock, resetMccChunkVersions } from '../mock';

const FROM = '2026-09-25T00:00:00';
const TO = '2026-09-25T02:00:00';
const LONG_FROM = '2026-09-25T00:15:00';
const LONG_TO = '2026-09-25T04:40:00';
const EMPTY_COLUMNAR: ColumnarRows = { count: 0, columns: {} };

const mccMenu: MenuEntry = {
  id: 'mcc',
  primary: true,
  group: groupId('mcc'),
  label: { ko: 'MCC', en: 'MCC' },
  description: { ko: '설비 사이클 분석 (예정)', en: 'Equipment cycle (planned)' },
  path: '/mcc',
  icon: CircleGauge,
  permission: MCC_PERMISSION,
  requiresScope: false,
  pageType: 'analysis',
  context: contextCapabilities(MCC_CONTEXT),
  query: { mode: 'live' },
  features: NO_FEATURES,
  pageKeys: [],
};

const registry = createRegistry({
  spaces: [{ id: spaceId('mars'), label: { ko: 'MARS', en: 'MARS' }, description: { ko: 'MARS', en: 'MARS' }, homeMenuId: 'mcc' }],
  groups: [{ id: groupId('mcc'), label: { ko: 'MCC', en: 'MCC' }, icon: CircleGauge, space: spaceId('mars') }],
  permissions: [MCC_PERMISSION],
  menus: [mccMenu],
});

const memEquipment = EQUIPMENT.filter(item => item.site === 'MEM');
const eq1 = memEquipment[0]!.equipmentId;
const eq2 = memEquipment[1]!.equipmentId;

const roots: { root: Root; host: HTMLElement }[] = [];

function mount(node: React.ReactNode): void {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push({ root, host });
  act(() => {
    root.render(node);
  });
}

function makeAdapter(): PlatformAdapter {
  return createMockAdapter({
    endpoints: mccMock,
    registry,
    permissions: registry.permissions,
    latency: 0,
  });
}

describe('MCC chunked query integration (mock server -> useProtectedChunks -> decodeMccBars)', () => {
  const previousRole = getRole();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    setRole('engineer');
    resetMccChunkVersions();
  });

  afterEach(() => {
    while (roots.length > 0) {
      const entry = roots.pop()!;
      act(() => {
        entry.root.unmount();
      });
      entry.host.remove();
    }
    resetMccChunkVersions();
    setRole(previousRole);
  });

  it('enforces single-equipment and required Scope/Context via platform rules', async () => {
    const sourceCalled = vi.fn();
    const spiedEndpoints = mccMock.map(ep => ({
      ...ep,
      handle: ((args: Parameters<typeof ep.handle>[0]) => {
        sourceCalled(ep.spec.id);
        return ep.handle(args as never);
      }) as typeof ep.handle,
    }));
    const adapter = createMockAdapter({
      endpoints: spiedEndpoints,
      registry,
      permissions: registry.permissions,
      latency: 0,
    });

    const missingScope = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: null, from: FROM, to: TO, selection: [eq1] },
      params: {},
    });
    expect(missingScope.outcome).toBe('forbidden');
    expect(missingScope.data).toBeNull();

    const deniedScope = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'UNAUTHORIZED_SCOPE', from: FROM, to: TO, selection: [eq1] },
      params: {},
    });
    expect(deniedScope.outcome).toBe('forbidden');
    expect(deniedScope.data).toBeNull();
    expect(sourceCalled).not.toHaveBeenCalled();

    const missingSelection = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: FROM, to: TO, selection: null },
      params: {},
    });
    expect(missingSelection.outcome).toBe('error');
    expect(missingSelection.data).toBeNull();

    const emptySelection = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: FROM, to: TO, selection: [] },
      params: {},
    });
    expect(emptySelection.outcome).toBe('empty');

    const twoEquipments = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: FROM, to: TO, selection: [eq1, eq2] },
      params: {},
    });
    expect(twoEquipments.outcome).toBe('too_large');
    expect(twoEquipments.message).toBe('fixed_equipment_limit: 2/1');
    expect(sourceCalled).not.toHaveBeenCalled();

    const oneEquipment = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: FROM, to: TO, selection: [eq1] },
      params: {},
    });
    expect(oneEquipment.outcome).toBe('ok');
    expect(Array.isArray(oneEquipment.data)).toBe(true);
    expect(sourceCalled).toHaveBeenCalledTimes(1);
  });

  it('summary and decoded mock bars agree on started and busyMs for every chunk and every kind', async () => {
    const adapter = makeAdapter();

    const summaryRes = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: LONG_FROM, to: LONG_TO, selection: [eq1] },
      params: {},
    });
    expect(summaryRes.outcome).toBe('ok');
    const summaryRows = summaryRes.data as readonly MccSummaryRow[];
    const summary = readMccSummary(summaryRows, { period: { from: LONG_FROM, to: LONG_TO }, previous: null });

    const decodedChunks: TimelineChunk[] = [];
    const columnsByKey = new Map<string, TimelineColumns>();
    const allGaps: { state: 'gap' | 'unknown'; values: readonly unknown[] }[] = [];
    let emptyChunkCount = 0;

    for (const desc of summary.chunks) {
      const barsRes = await adapter.menuQuery({
        endpoint: mcc.bars.id,
        context: { scopeId: 'MEM', from: LONG_FROM, to: LONG_TO, selection: [eq1] },
        params: desc.params,
      });
      expect(barsRes.outcome === 'ok' || barsRes.outcome === 'empty').toBe(true);
      const data = (barsRes.data ?? EMPTY_COLUMNAR) as ColumnarRows;
      const decoded = decodeMccBars(data, desc.params, summary);
      decodedChunks.push(decoded.chunk);
      columnsByKey.set(decoded.chunk.key, decoded.columns);
      for (const g of decoded.gaps) allGaps.push({ state: g.state, values: g.values });
      if (decoded.chunk.start.length === 0) emptyChunkCount++;
    }

    const expectedByChunk = new Map<string, Map<number, { started: number; busyMs: number }>>();
    for (const r of summaryRows) {
      const key = `${r.from}/${r.to}`;
      let byKind = expectedByChunk.get(key);
      if (!byKind) {
        byKind = new Map();
        expectedByChunk.set(key, byKind);
      }
      if (r.moduleId !== null && r.motion !== null) {
        const k = summary.kindOf([r.moduleId, r.motion, r.fromId, r.toId]);
        if (k !== undefined) {
          byKind.set(k, { started: r.started, busyMs: r.busyMs });
        }
      }
    }

    const kindBasis: TimelineRowBasis = {
      by: 'kind',
      rowOf: Uint32Array.from(summary.kinds.map((_, i) => i)),
      rowCount: summary.kinds.length,
    };

    for (const chunk of decodedChunks) {
      const sums = sumTimelineRange(decodedChunks, columnsByKey, kindBasis, [chunk.from, chunk.to]);
      const expected = expectedByChunk.get(chunk.key) ?? new Map();
      for (let k = 0; k < summary.kinds.length; k++) {
        const exp = expected.get(k) ?? { started: 0, busyMs: 0 };
        expect(sums.started[k]).toBe(exp.started);
        expect(sums.ms[k]).toBe(exp.busyMs);
      }
    }

    expect(emptyChunkCount).toBeGreaterThanOrEqual(1);
    expect(summary.kinds.some(k => k?.route !== undefined)).toBe(true);
    expect(allGaps.some(g => g.state === 'gap' && g.values[0] !== null)).toBe(true);
    expect(allGaps.some(g => g.state === 'gap' && g.values[0] === null)).toBe(true);
    expect(allGaps.some(g => g.state === 'unknown')).toBe(true);
  });

  it('handles a real chunk version change via bumpMccChunkVersion and refetches only the changed chunk on summary refresh', async () => {
    const baseAdapter = makeAdapter();

    // 1. Read the initial summary.
    const summaryRes1 = await baseAdapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: FROM, to: TO, selection: [eq1] },
      params: {},
    });
    expect(summaryRes1.outcome).toBe('ok');
    const summary1: MccSummary = readMccSummary(summaryRes1.data as readonly MccSummaryRow[], {
      period: { from: FROM, to: TO },
      previous: null,
    });
    expect(summary1.chunks).toHaveLength(4);

    // 2. Bump one chunk's version on the mock server before the hook reads bars.
    const changedChunk = summary1.chunks[1]!;
    bumpMccChunkVersion(eq1, changedChunk.params.from, changedChunk.params.to);

    const requestedBars: MccBarsParams[] = [];
    const adapter: PlatformAdapter = {
      ...baseAdapter,
      menuQuery(req, signal) {
        if (req.endpoint === mcc.bars.id) {
          requestedBars.push(req.params as MccBarsParams);
        }
        return baseAdapter.menuQuery(req, signal);
      },
    };

    window.history.replaceState(
      null,
      '',
      `/mars/mcc?v=1&scopeId=MEM&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}&selectedEquipmentIds=${encodeURIComponent(eq1)}`,
    );

    const holder: { current: ProtectedChunks<DecodedTimelineChunk, ColumnarRows> | null } = { current: null };
    let setState!: (next: { chunks: readonly ProtectedChunkDescriptor<MccBarsParams>[]; summary: MccSummary }) => void;

    function Probe() {
      const [state, update] = useState({ chunks: summary1.chunks, summary: summary1 });
      setState = update;
      holder.current = useProtectedChunks(mcc.bars, {
        chunks: state.chunks,
        first: [FROM, TO],
        decode: (data, params) => decodeMccBars(data, params, state.summary),
        empty: EMPTY_COLUMNAR,
      });
      return null;
    }

    mount(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <Probe />
        </PlatformProvider>
      </I18nProvider>,
    );

    await vi.waitFor(() => {
      const snap = holder.current;
      expect(snap?.status).toBe('open');
      if (snap?.status !== 'open') return;
      for (const desc of summary1.chunks) {
        const part = snap.parts.get(desc.key);
        expect(part?.status === 'ready' || part?.status === 'failed').toBe(true);
      }
    });

    const snap1 = holder.current;
    expect(snap1?.status).toBe('open');
    if (snap1?.status !== 'open') return;

    expect(snap1.outdated).toBe(true);

    const changedPart1 = snap1.parts.get(changedChunk.key);
    expect(changedPart1?.status).toBe('failed');
    if (changedPart1?.status === 'failed') {
      expect(changedPart1.response.message).toBe('chunk_version_changed');
    }

    const preservedData = new Map<string, DecodedTimelineChunk>();
    for (const desc of summary1.chunks) {
      if (desc.key === changedChunk.key) continue;
      const part = snap1.parts.get(desc.key);
      expect(part?.status).toBe('ready');
      if (part?.status === 'ready') {
        preservedData.set(desc.key, part.data);
      }
    }
    expect(preservedData.get(summary1.chunks[0]!.key)!.chunk.start.length).toBeGreaterThan(0);
    expect(preservedData.get(summary1.chunks[3]!.key)!.chunk.start.length).toBe(0);

    // 3. Re-read the summary and give the new chunk list to the hook.
    requestedBars.length = 0;
    const summaryRes2 = await baseAdapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: FROM, to: TO, selection: [eq1] },
      params: {},
    });
    expect(summaryRes2.outcome).toBe('ok');
    const summary2: MccSummary = readMccSummary(summaryRes2.data as readonly MccSummaryRow[], {
      period: { from: FROM, to: TO },
      previous: summary1,
    });
    expect(summary2.revision).not.toBe(summary1.revision);

    act(() => {
      setState({ chunks: summary2.chunks, summary: summary2 });
    });

    await vi.waitFor(() => {
      const snap = holder.current;
      expect(snap?.status).toBe('open');
      if (snap?.status !== 'open') return;
      const part = snap.parts.get(changedChunk.key);
      expect(part?.status).toBe('ready');
    });

    const snap2 = holder.current;
    expect(snap2?.status).toBe('open');
    if (snap2?.status !== 'open') return;

    expect(snap2.outdated).toBe(false);
    expect(requestedBars.map(r => r.from)).toEqual([changedChunk.params.from]);

    // Unchanged chunks keep the exact same decoded object reference.
    for (const [key, prev] of preservedData) {
      const nextPart = snap2.parts.get(key);
      expect(nextPart?.status).toBe('ready');
      if (nextPart?.status === 'ready') {
        expect(nextPart.data).toBe(prev);
      }
    }
  });

  it('marks an undecodable chunk failed while keeping all other chunks ready', async () => {
    const baseAdapter = makeAdapter();

    const summaryRes = await baseAdapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: FROM, to: TO, selection: [eq1] },
      params: {},
    });
    expect(summaryRes.outcome).toBe('ok');
    const summary: MccSummary = readMccSummary(summaryRes.data as readonly MccSummaryRow[], {
      period: { from: FROM, to: TO },
      previous: null,
    });
    const brokenChunk = summary.chunks[2]!;

    const adapter: PlatformAdapter = {
      ...baseAdapter,
      async menuQuery(req, signal) {
        const res = await baseAdapter.menuQuery(req, signal);
        if (
          req.endpoint === mcc.bars.id &&
          (req.params as { from?: string }).from === brokenChunk.params.from &&
          res.outcome === 'ok'
        ) {
          const bad: ColumnarRows = {
            count: 1,
            columns: {
              type: { values: ['bar'], at: [0] },
              id: ['broken-1'],
              start: [Date.UTC(2026, 8, 25, 1, 10, 0)],
              end: [Date.UTC(2026, 8, 25, 1, 5, 0)],
              moduleId: { values: ['m-pm1'], at: [0] },
              motion: { values: ['Process'], at: [0] },
              fromId: { values: [null], at: [0] },
              toId: { values: [null], at: [0] },
            },
          };
          return { ...res, data: bad };
        }
        return res;
      },
    };

    window.history.replaceState(
      null,
      '',
      `/mars/mcc?v=1&scopeId=MEM&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}&selectedEquipmentIds=${encodeURIComponent(eq1)}`,
    );

    const holder: { current: ProtectedChunks<DecodedTimelineChunk, ColumnarRows> | null } = { current: null };
    function Probe() {
      holder.current = useProtectedChunks(mcc.bars, {
        chunks: summary.chunks,
        first: [FROM, TO],
        decode: (data, params) => decodeMccBars(data, params, summary),
        empty: EMPTY_COLUMNAR,
      });
      return null;
    }

    mount(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <Probe />
        </PlatformProvider>
      </I18nProvider>,
    );

    await vi.waitFor(() => {
      const snap = holder.current;
      expect(snap?.status).toBe('open');
      if (snap?.status !== 'open') return;
      for (const desc of summary.chunks) {
        const part = snap.parts.get(desc.key);
        expect(part?.status === 'ready' || part?.status === 'failed').toBe(true);
      }
    });

    const snap = holder.current;
    expect(snap?.status).toBe('open');
    if (snap?.status !== 'open') return;

    expect(snap.parts.get(brokenChunk.key)?.status).toBe('failed');
    for (const desc of summary.chunks) {
      if (desc.key === brokenChunk.key) continue;
      expect(snap.parts.get(desc.key)?.status).toBe('ready');
    }
  });

  it('keeps retained chunks aligned with mccRowBasis and sumTimelineRange when refresh inserts an earlier-sorting kind and removes an old one', async () => {
    const periodFrom = '2026-09-25T00:00:00';
    const periodTo = '2026-09-25T01:00:00';
    const period = { from: periodFrom, to: periodTo };
    const chunk1From = '2026-09-25T00:30:00';
    const chunk1To = '2026-09-25T01:00:00';
    const chunk1FromMs = Date.UTC(2026, 8, 25, 0, 30, 0);
    const chunk1ToMs = Date.UTC(2026, 8, 25, 1, 0, 0);

    const baseAdapter = makeAdapter();
    let phase: 1 | 2 = 1;
    const requestedBars: MccBarsParams[] = [];

    const extraBarPhase1: MccBarRow = {
      type: 'bar',
      id: `${eq1}:phase1-only`,
      start: chunk1FromMs + 120_000,
      end: chunk1FromMs + 125_000,
      moduleId: 'm-pm2',
      motion: 'ZetaUnique',
      fromId: null,
      toId: null,
    };
    const extraBarPhase2: MccBarRow = {
      type: 'bar',
      id: `${eq1}:phase2-early`,
      start: chunk1FromMs + 130_000,
      end: chunk1FromMs + 137_500,
      moduleId: 'm-000-alpha',
      motion: 'AA_Early',
      fromId: null,
      toId: null,
    };

    const adapter: PlatformAdapter = {
      ...baseAdapter,
      async menuQuery(req, signal) {
        if (req.endpoint === mcc.bars.id) {
          requestedBars.push(req.params as MccBarsParams);
        }
        const res = await baseAdapter.menuQuery(req, signal);
        if (res.outcome !== 'ok') return res;

        if (req.endpoint === mcc.summary.id) {
          const baseRows = res.data as readonly MccSummaryRow[];
          const chunk1Version = baseRows.find(r => r.from === chunk1From && r.to === chunk1To)!.version;
          const injected: MccSummaryRow = phase === 1
            ? {
                from: chunk1From,
                to: chunk1To,
                version: chunk1Version,
                moduleId: 'm-pm2',
                moduleName: 'PM2',
                moduleType: 'PM',
                motion: 'ZetaUnique',
                fromId: null,
                toId: null,
                started: 1,
                busyMs: 5_000,
              }
            : {
                from: chunk1From,
                to: chunk1To,
                version: chunk1Version,
                moduleId: 'm-000-alpha',
                moduleName: 'Alpha0',
                moduleType: 'ALPHA',
                motion: 'AA_Early',
                fromId: null,
                toId: null,
                started: 1,
                busyMs: 7_500,
              };
          return { ...res, data: [...baseRows, injected] };
        }

        if (req.endpoint === mcc.bars.id && (req.params as MccBarsParams).from === chunk1From) {
          const rawBars = generateMccBars(eq1, chunk1FromMs, chunk1ToMs);
          const nextBars = [...rawBars, phase === 1 ? extraBarPhase1 : extraBarPhase2].sort(
            (a, b) => a.start - b.start || (a.id ?? '').localeCompare(b.id ?? ''),
          );
          const packed = packColumnarRows(nextBars, { dictionary: MCC_BARS_DICTIONARY })!;
          return { ...res, data: packed };
        }

        return res;
      },
    };

    const summaryRes1 = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: periodFrom, to: periodTo, selection: [eq1] },
      params: {},
    });
    expect(summaryRes1.outcome).toBe('ok');
    const summary1 = readMccSummary(summaryRes1.data as readonly MccSummaryRow[], { period, previous: null });
    expect(summary1.chunks).toHaveLength(2);
    const removedKindIdx = summary1.kindOf(['m-pm2', 'ZetaUnique', null, null]);
    expect(removedKindIdx).toBeDefined();

    window.history.replaceState(
      null,
      '',
      `/mars/mcc?v=1&scopeId=MEM&from=${encodeURIComponent(periodFrom)}&to=${encodeURIComponent(periodTo)}&selectedEquipmentIds=${encodeURIComponent(eq1)}`,
    );

    const holder: { current: ProtectedChunks<DecodedTimelineChunk, ColumnarRows> | null } = { current: null };
    let setState!: (next: { chunks: readonly ProtectedChunkDescriptor<MccBarsParams>[]; summary: MccSummary }) => void;

    function Probe() {
      const [state, update] = useState({ chunks: summary1.chunks, summary: summary1 });
      setState = update;
      holder.current = useProtectedChunks(mcc.bars, {
        chunks: state.chunks,
        first: [periodFrom, periodTo],
        decode: (data, params) => decodeMccBars(data, params, state.summary),
        empty: EMPTY_COLUMNAR,
      });
      return null;
    }

    mount(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <Probe />
        </PlatformProvider>
      </I18nProvider>,
    );

    await vi.waitFor(() => {
      const snap = holder.current;
      expect(snap?.status).toBe('open');
      if (snap?.status !== 'open') return;
      for (const desc of summary1.chunks) {
        expect(snap.parts.get(desc.key)?.status).toBe('ready');
      }
    });

    const snap1 = holder.current;
    expect(snap1?.status).toBe('open');
    if (snap1?.status !== 'open') return;
    const keptKey = summary1.chunks[0]!.key;
    const changedKey = summary1.chunks[1]!.key;
    const keptDecoded1 = snap1.parts.get(keptKey);
    expect(keptDecoded1?.status).toBe('ready');
    if (keptDecoded1?.status !== 'ready') return;

    // Phase 2: bump ONLY chunk 1, remove ZetaUnique, and insert AA_Early (which sorts before every existing kind).
    phase = 2;
    bumpMccChunkVersion(eq1, chunk1From, chunk1To);
    requestedBars.length = 0;

    const summaryRes2 = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: periodFrom, to: periodTo, selection: [eq1] },
      params: {},
    });
    expect(summaryRes2.outcome).toBe('ok');
    const summaryRows2 = summaryRes2.data as readonly MccSummaryRow[];
    const summary2 = readMccSummary(summaryRows2, { period, previous: summary1 });

    expect(summary2.kinds[removedKindIdx!]).toBeNull();
    expect(summary2.kindOf(['m-pm2', 'ZetaUnique', null, null])).toBeUndefined();
    expect(summary2.kindOf(['m-000-alpha', 'AA_Early', null, null])).toBe(summary1.kinds.length);

    act(() => {
      setState({ chunks: summary2.chunks, summary: summary2 });
    });

    await vi.waitFor(() => {
      const snap = holder.current;
      expect(snap?.status).toBe('open');
      if (snap?.status !== 'open') return;
      expect(snap.parts.get(changedKey)?.status).toBe('ready');
      expect(requestedBars.length).toBeGreaterThanOrEqual(1);
    });

    const snap2 = holder.current;
    expect(snap2?.status).toBe('open');
    if (snap2?.status !== 'open') return;

    // Only chunk 1 was refetched; chunk 0 kept its exact decoded object reference.
    expect(requestedBars.map(r => r.from)).toEqual([chunk1From]);
    const keptPart2 = snap2.parts.get(keptKey);
    const changedPart2 = snap2.parts.get(changedKey);
    expect(keptPart2?.status).toBe('ready');
    expect(changedPart2?.status).toBe('ready');
    if (keptPart2?.status !== 'ready' || changedPart2?.status !== 'ready') return;
    expect(keptPart2.data).toBe(keptDecoded1.data);

    // Compare mccRowBasis + sumTimelineRange over live (retained + refreshed) chunks vs a fresh read with previous: null.
    const liveChunks = [keptPart2.data.chunk, changedPart2.data.chunk];
    const liveCols = new Map<string, TimelineColumns>([
      [keptPart2.data.chunk.key, keptPart2.data.columns],
      [changedPart2.data.chunk.key, changedPart2.data.columns],
    ]);
    const liveBasis = mccRowBasis('module-motion', { modules: summary2.modules, kinds: summary2.kinds, wafers: [] });
    const range: [number, number] = [Date.UTC(2026, 8, 25, 0, 0, 0), Date.UTC(2026, 8, 25, 1, 0, 0)];
    const liveSums = sumTimelineRange(liveChunks, liveCols, liveBasis.basis, range);

    const freshSummary = readMccSummary(summaryRows2, { period, previous: null });
    const freshChunks: TimelineChunk[] = [];
    const freshCols = new Map<string, TimelineColumns>();
    for (const desc of freshSummary.chunks) {
      const res = await adapter.menuQuery({
        endpoint: mcc.bars.id,
        context: { scopeId: 'MEM', from: periodFrom, to: periodTo, selection: [eq1] },
        params: desc.params,
      });
      expect(res.outcome).toBe('ok');
      const dec = decodeMccBars(res.data as ColumnarRows, desc.params, freshSummary);
      freshChunks.push(dec.chunk);
      freshCols.set(dec.chunk.key, dec.columns);
    }
    const freshBasis = mccRowBasis('module-motion', { modules: freshSummary.modules, kinds: freshSummary.kinds, wafers: [] });
    const freshSums = sumTimelineRange(freshChunks, freshCols, freshBasis.basis, range);

    const toTotalsMap = (rows: readonly { id: string }[], sums: ReturnType<typeof sumTimelineRange>) =>
      new Map(rows.map((r, i) => [r.id, { started: sums.started[i]!, ms: sums.ms[i]! }]));

    const liveTotals = toTotalsMap(liveBasis.rows, liveSums);
    const freshTotals = toTotalsMap(freshBasis.rows, freshSums);
    expect(liveTotals.size).toBeGreaterThan(0);
    expect(liveTotals).toEqual(freshTotals);
  });

  it('decodes [00:35:00, 00:35:01) where PM2 appears only in a gap row', async () => {
    const adapter = makeAdapter();
    const shortFrom = '2026-09-25T00:35:00';
    const shortTo = '2026-09-25T00:35:01';

    const summaryRes = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: shortFrom, to: shortTo, selection: [eq1] },
      params: {},
    });
    expect(summaryRes.outcome).toBe('ok');
    const summary = readMccSummary(summaryRes.data as readonly MccSummaryRow[], {
      period: { from: shortFrom, to: shortTo },
      previous: null,
    });
    expect(summary.modules.some(m => m.id === 'm-pm2')).toBe(true);
    expect(summary.chunks).toHaveLength(1);

    const barsRes = await adapter.menuQuery({
      endpoint: mcc.bars.id,
      context: { scopeId: 'MEM', from: shortFrom, to: shortTo, selection: [eq1] },
      params: summary.chunks[0]!.params,
    });
    expect(barsRes.outcome).toBe('ok');
    const decoded = decodeMccBars(barsRes.data as ColumnarRows, summary.chunks[0]!.params, summary);
    expect(decoded.gaps.some(g => g.state === 'gap' && g.values[0] === 'm-pm2')).toBe(true);
    const { rows } = mccRowBasis('module', { modules: summary.modules, kinds: summary.kinds, wafers: [] });
    expect(rows.some(r => r.id === JSON.stringify(['module', 'm-pm2']))).toBe(true);
  });

  it('decodes a period beginning exactly at a boundary bar end through useProtectedChunks and agrees with summary', async () => {
    const boundaryFrom = '2026-09-25T00:30:00';
    const boundaryTo = '2026-09-25T01:00:00';
    const boundaryFromMs = Date.UTC(2026, 8, 25, 0, 30, 0);
    const adapter = makeAdapter();

    const summaryRes = await adapter.menuQuery({
      endpoint: mcc.summary.id,
      context: { scopeId: 'MEM', from: boundaryFrom, to: boundaryTo, selection: [eq1] },
      params: {},
    });
    expect(summaryRes.outcome).toBe('ok');
    const summaryRows = summaryRes.data as readonly MccSummaryRow[];
    const summary = readMccSummary(summaryRows, {
      period: { from: boundaryFrom, to: boundaryTo },
      previous: null,
    });
    expect(summary.chunks).toHaveLength(1);

    window.history.replaceState(
      null,
      '',
      `/mars/mcc?v=1&scopeId=MEM&from=${encodeURIComponent(boundaryFrom)}&to=${encodeURIComponent(boundaryTo)}&selectedEquipmentIds=${encodeURIComponent(eq1)}`,
    );

    const holder: { current: ProtectedChunks<DecodedTimelineChunk, ColumnarRows> | null } = { current: null };
    function Probe() {
      holder.current = useProtectedChunks(mcc.bars, {
        chunks: summary.chunks,
        first: [boundaryFrom, boundaryTo],
        decode: (data, params) => decodeMccBars(data, params, summary),
        empty: EMPTY_COLUMNAR,
      });
      return null;
    }

    mount(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <Probe />
        </PlatformProvider>
      </I18nProvider>,
    );

    const chunkKey = summary.chunks[0]!.key;
    await vi.waitFor(() => {
      const snap = holder.current;
      expect(snap?.status).toBe('open');
      if (snap?.status !== 'open') return;
      const part = snap.parts.get(chunkKey);
      expect(part?.status === 'ready' || part?.status === 'failed').toBe(true);
    });

    const snap = holder.current;
    expect(snap?.status).toBe('open');
    if (snap?.status !== 'open') return;
    const part = snap.parts.get(chunkKey);
    expect(part?.status).toBe('ready');
    if (part?.status !== 'ready') return;

    const { chunk, columns } = part.data;
    expect(chunk.carried).toBeGreaterThanOrEqual(1);
    let boundaryIdx = -1;
    for (let i = 0; i < chunk.carried; i++) {
      if (chunk.start[i]! < boundaryFromMs && chunk.end[i] === boundaryFromMs) {
        boundaryIdx = i;
        break;
      }
    }
    expect(boundaryIdx).toBeGreaterThanOrEqual(0);
    const boundaryKind = columns.kind[boundaryIdx]!;

    const kindBasis: TimelineRowBasis = {
      by: 'kind',
      rowOf: Uint32Array.from(summary.kinds.map((_, i) => i)),
      rowCount: summary.kinds.length,
    };
    const sums = sumTimelineRange([chunk], new Map([[chunk.key, columns]]), kindBasis, [chunk.from, chunk.to]);

    const expectedByKind = new Map<number, { started: number; busyMs: number }>();
    for (const r of summaryRows) {
      if (r.moduleId !== null && r.motion !== null) {
        const k = summary.kindOf([r.moduleId, r.motion, r.fromId, r.toId]);
        if (k !== undefined) expectedByKind.set(k, { started: r.started, busyMs: r.busyMs });
      }
    }
    expect(expectedByKind.get(boundaryKind)).toEqual({ started: 0, busyMs: 0 });
    for (let k = 0; k < summary.kinds.length; k++) {
      const exp = expectedByKind.get(k) ?? { started: 0, busyMs: 0 };
      expect(sums.started[k]).toBe(exp.started);
      expect(sums.ms[k]).toBe(exp.busyMs);
    }
  });
});
