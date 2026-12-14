// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, menuPermission, spaceId, type MenuQuery } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { PlatformDataTable, PlatformPage } from '@ap/components';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { manifests } from '../../index';
import { fixtureHierarchy } from '../analysis/hierarchy.fixtures';
import { useHwTimeFilter } from '../../shared/useHwTimeFilter';
import { HwTimeFilterContext } from '../../shared/HwTimeFilterContext';
import TablePage, { useRawTableColumns } from './RawTablePanel';
const registry = createRegistry({  permissions: [menuPermission('analytics:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: 'MARS', en: 'MARS' }, description: { ko: '분석', en: 'Analysis' }, homeMenuId: 'hw-time' }],
  groups: [{ id: groupId('hwTime'), label: { ko: 'HW Time', en: 'HW Time' }, icon: manifests[0].icon, space: spaceId('mars') }], menus: manifests });
const session = testSession(['analytics:view', 'platform:view']);
const row = { id: 'PHOTO0103', equipmentId: 'PHOTO0103', values: { LK1: 99, LK2: 2 }, total: 101,
  judgements: { LK1: { value: 99, lower: 1, upper: 2, status: 'under' as const }, LK2: { value: 2, lower: 1, upper: 2, status: 'over' as const } } };
const request = vi.fn(async (query: MenuQuery) => {
  const data = query.endpoint === 'hwTime.levelRows' ? { level: 0, series: ['LK1', 'LK2'].map(id => ({ id, name: id, color: 'chart-blue' })), rows: [row], totals: { values: row.values, total: 101 }, limits: { maxRows: 120 } }
    : { rows: [{ ...row, ...row.values }], total: 1 };
  return { outcome: 'ok' as const, data, assessments: [{ kind: 'collection' as const, state: 'clear' as const }, { kind: 'processing_delay' as const, state: 'clear' as const }, { kind: 'coverage' as const, state: 'clear' as const }], trust: null, correlationId: 'synthetic' };
});
const adapter = testAdapter({ session: () => session, menuQuery: request });
let restoreGeometry: (() => void) | undefined;
afterEach(() => { cleanup(); restoreGeometry?.(); vi.unstubAllGlobals(); });
function FilteredTable() {
  const filter = useHwTimeFilter(fixtureHierarchy);
  return <HwTimeFilterContext value={filter}><PlatformPage layout="fill"><TablePage params={{}} /></PlatformPage></HwTimeFilterContext>;
}
it('uses the checked type columns, recomputes the total, and displays the worst visible server judgement', async () => {
  restoreGeometry = stubCompactTableGeometry();
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&view=table&moduleType=LK&module=LK1');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><FilteredTable /></PlatformProvider></I18nProvider>);
  const table = await screen.findByRole('table', { name: 'HW Time 동작시간 표' });
  await waitFor(() => expect(within(table).getByText('HTM 하한 미달')).toBeTruthy());
  expect(within(table).getByRole('columnheader', { name: /LK1/ })).toBeTruthy();
  expect(within(table).queryByRole('columnheader', { name: /LK2/ })).toBeNull();
  expect(within(table).getByRole('columnheader', { name: /판정/ })).toBeTruthy();
  expect(within(table).queryByText('HTM 상한 초과')).toBeNull();
  expect(within(table).queryByText('101.00')).toBeNull();
  expect(within(table).getAllByText('99.00')).toHaveLength(2);
  expect(within(within(table).getByRole('columnheader', { name: /판정/ })).queryByRole('button')).toBeNull();
  expect(request.mock.calls.filter(([query]) => query.endpoint === 'hwTime.tableRows')[0]?.[0].params).toMatchObject({ moduleType: 'LK' });
});

it('allows the full verdict to wrap inside its column before the pinned action', () => {
  function Verdict() {
    const column = useRawTableColumns(0, null, ['LK1']).find(item => item.id === 'judgement');
    const fixture = { ...row, id: 'SYNTH0001', equipmentId: 'SYNTH0001', judgements: { LK1: { value: null, lower: null, upper: null, status: 'unjudgeable' as const, reason: 'recipe-unsplit' as const } } };
    return <>{column?.cell?.(fixture)}</>;
  }
  render(<I18nProvider><Verdict /></I18nProvider>);
  const badge = screen.getByText('Recipe 미구분 — 판정 불가');
  expect([...badge.classList]).toEqual(expect.arrayContaining(['min-w-0', 'whitespace-normal']));
  expect(badge.classList.contains('whitespace-nowrap')).toBe(false);
});

it('shows partly not measured verdict in the raw table when a checked Motion has no value', () => {
  function Verdict({ judgements }: { judgements: Record<string, import('../../endpoints').HtmJudgement> }) {
    const column = useRawTableColumns(1, null, ['Pump', 'Vent']).find(item => item.id === 'judgement');
    const fixture = { ...row, id: 'SYNTH0001.H1', equipmentId: 'SYNTH0001', subItem: 'H1' as const, judgements };
    return <>{column?.cell?.(fixture)}</>;
  }
  const notMeasured = { value: null, lower: 2, upper: 4, status: 'unjudgeable' as const, reason: 'not-measured' as const };
  const normal = { value: 3, lower: 2, upper: 4, status: 'normal' as const };
  render(<I18nProvider><Verdict judgements={{ Pump: normal, Vent: notMeasured }} /></I18nProvider>);
  expect(screen.getByText('일부 미측정 — 판정 불가')).toBeTruthy();
  expect(screen.queryByText('정상')).toBeNull();
  expect(screen.queryByText(/미등록/)).toBeNull();
});

it('treats checked explicit-null Motion values without a judgement entry as not measured while ignoring unchecked breaches and keeping L0 and server reasons', async () => {
  const rowWithExplicitNull = {
    id: 'PHOTO0103.H1',
    equipmentId: 'PHOTO0103',
    subItem: 'H1' as const,
    values: { Pump: 3, Vent: null, DoorOpen: 9, Inapplicable: null },
    total: null,
    judgements: {
      Pump: { value: 3, lower: 2, upper: 4, status: 'normal' as const },
      DoorOpen: { value: 9, lower: 2, upper: 4, status: 'over' as const },
    },
  };
  const l2NullWithoutEntry = {
    id: 'PHOTO0103.H2',
    equipmentId: 'PHOTO0103',
    subItem: 'H2' as const,
    values: { Pump: null, DoorOpen: 9 },
    total: null,
    judgements: {
      DoorOpen: { value: 9, lower: 2, upper: 4, status: 'over' as const },
    },
  };
  const customRequest = vi.fn(async (query: MenuQuery) => {
    const detailBlock = { series: [{ id: 'Pump', name: 'Pump', color: 'chart-blue' }], rows: [l2NullWithoutEntry], totals: { values: {}, total: null } };
    const data = query.endpoint === 'hwTime.levelRows'
      ? { ...detailBlock, level: 2, context: detailBlock, detail: detailBlock, limits: { maxRows: 120 } }
      : { rows: [{ ...l2NullWithoutEntry, ...l2NullWithoutEntry.values }], total: 1 };
    return { outcome: 'ok' as const, data, assessments: [{ kind: 'collection' as const, state: 'clear' as const }, { kind: 'processing_delay' as const, state: 'clear' as const }, { kind: 'coverage' as const, state: 'clear' as const }], trust: null, correlationId: 'synthetic' };
  });
  const customAdapter = testAdapter({ session: () => session, menuQuery: customRequest });
  restoreGeometry = stubCompactTableGeometry();
  vi.stubGlobal('localStorage', memoryStorage());

  // 1) Rendered L1 table via useRawTableColumns (same projection as AnalysisWorkspace nextAnalysisRows): Pump=3, Vent=null (no entry), unchecked DoorOpen=9 (over).
  function RenderedL1Table() {
    const columns = useRawTableColumns(1, null, ['Pump', 'Vent'], { projected: true });
    return <PlatformDataTable title="L1 raw" ariaLabel="L1 raw" columns={columns} rows={[rowWithExplicitNull]} getRowId={r => r.id} preferenceKey="hw-time-test:l1:v1" />;
  }
  window.history.replaceState(null, '', '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00');
  render(<I18nProvider><PlatformProvider adapter={customAdapter} registry={registry}><RenderedL1Table /></PlatformProvider></I18nProvider>);
  const l1Table = await screen.findByRole('table', { name: 'L1 raw' });
  expect(within(l1Table).getByText('일부 미측정 — 판정 불가')).toBeTruthy();
  expect(within(l1Table).queryByText('정상')).toBeNull();
  expect(within(l1Table).queryByText('HTM 상한 초과')).toBeNull();

  // 2) Rendered TablePage (L2) with explicit null Pump (no judgement entry) next to unchecked DoorOpen breach.
  cleanup();
  window.history.replaceState(null, '', '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&view=table&moduleType=LK&drillMotion=Pump&drillModule=LK1&motion=LK/Pump');
  render(<I18nProvider><PlatformProvider adapter={customAdapter} registry={registry}><FilteredTable /></PlatformProvider></I18nProvider>);
  const table = await screen.findByRole('table', { name: 'HW Time 동작시간 표' });
  await waitFor(() => expect(within(table).getByText('미측정 — 판정 불가')).toBeTruthy());
  expect(within(table).queryByText('HTM 상한 초과')).toBeNull();

  // 3) Cell and export accessor share one projection; omitted/inapplicable, explicit server reason, and L0 stay distinct.
  function AccessorCheck() {
    const l1 = useRawTableColumns(1, null, ['Pump', 'Vent'], { projected: true }).find(item => item.id === 'judgement')!;
    const l0 = useRawTableColumns(0, null, ['LK1', 'LK2'], { projected: true }).find(item => item.id === 'judgement')!;
    const explicitServerReason = {
      ...rowWithExplicitNull,
      values: { Pump: 3, Vent: null },
      judgements: {
        Pump: { value: 3, lower: 2, upper: 4, status: 'normal' as const },
        Vent: { value: null, lower: null, upper: null, status: 'unjudgeable' as const, reason: 'recipe-unsplit' as const },
      },
    };
    const omittedVent = {
      ...rowWithExplicitNull,
      values: { Pump: 3 },
      judgements: { Pump: { value: 3, lower: 2, upper: 4, status: 'normal' as const } },
    };
    const l0Row = {
      id: 'PHOTO0103',
      equipmentId: 'PHOTO0103',
      values: { LK1: 3, LK2: null },
      total: null,
      judgements: { LK1: { value: 3, lower: 2, upper: 4, status: 'normal' as const } },
    };
    return <>
      <span data-testid="export-explicit-null">{String(l1.value?.(rowWithExplicitNull))}</span>
      <span data-testid="export-server-reason">{String(l1.value?.(explicitServerReason))}</span>
      <span data-testid="export-omitted">{String(l1.value?.(omittedVent))}</span>
      <span data-testid="export-l0">{String(l0.value?.(l0Row))}</span>
    </>;
  }
  render(<I18nProvider><AccessorCheck /></I18nProvider>);
  expect(screen.getByTestId('export-explicit-null').textContent).toBe('일부 미측정 — 판정 불가');
  expect(screen.getByTestId('export-server-reason').textContent).toBe('Recipe 미구분 — 판정 불가');
  expect(screen.getByTestId('export-omitted').textContent).toBe('정상');
  expect(screen.getByTestId('export-l0').textContent).toBe('정상');
});

it.each(['toString', '__proto__'] as const)('treats a missing judgement for an Object.prototype-named Motion (%s) as not measured in cell and accessor', motionId => {
  const values = JSON.parse(`{"Pump":3,${JSON.stringify(motionId)}:null}`) as Record<string, number | null>;
  const fixture = {
    id: 'PHOTO0103.H1',
    equipmentId: 'PHOTO0103',
    subItem: 'H1' as const,
    values,
    total: null,
    judgements: { Pump: { value: 3, lower: 2, upper: 4, status: 'normal' as const } },
  };
  function PrototypeVerdict() {
    const column = useRawTableColumns(1, null, ['Pump', motionId], { projected: true }).find(item => item.id === 'judgement')!;
    return <>
      <div data-testid="proto-cell">{column.cell?.(fixture)}</div>
      <span data-testid="proto-value">{String(column.value?.(fixture))}</span>
    </>;
  }
  render(<I18nProvider><PrototypeVerdict /></I18nProvider>);
  expect(screen.getByTestId('proto-cell').textContent).toBe('일부 미측정 — 판정 불가');
  expect(screen.getByTestId('proto-value').textContent).toBe('일부 미측정 — 판정 불가');
});

it('honours an own judgement entry named toString with status over in the raw table', () => {
  const normal = { value: 3, lower: 2, upper: 4, status: 'normal' as const };
  const over = { value: 9, lower: 2, upper: 4, status: 'over' as const };
  const valuedRow = {
    id: 'PHOTO0103.H1',
    equipmentId: 'PHOTO0103',
    subItem: 'H1' as const,
    values: { Pump: 3, toString: 9 },
    total: 12,
    judgements: { Pump: normal, toString: over },
  };
  const nullValueWithOver = {
    ...valuedRow,
    id: 'PHOTO0103.H2',
    values: { Pump: 3, toString: null },
    total: null,
  };
  function OwnToStringVerdict() {
    const column = useRawTableColumns(1, null, ['Pump', 'toString'], { projected: true }).find(item => item.id === 'judgement')!;
    return <>
      <div data-testid="own-cell">{column.cell?.(valuedRow)}</div>
      <span data-testid="own-value">{String(column.value?.(valuedRow))}</span>
      <span data-testid="own-null-value">{String(column.value?.(nullValueWithOver))}</span>
    </>;
  }
  render(<I18nProvider><OwnToStringVerdict /></I18nProvider>);
  expect(screen.getByTestId('own-cell').textContent).toBe('HTM 상한 초과');
  expect(screen.getByTestId('own-value').textContent).toBe('HTM 상한 초과');
  expect(screen.getByTestId('own-null-value').textContent).toBe('HTM 상한 초과');
});

it.each(['toString', '__proto__'] as const)('reads own values only for series cell, sort accessor and export for %s', motionId => {
  const omittedRow = {
    id: 'PHOTO0103.H1',
    equipmentId: 'PHOTO0103',
    subItem: 'H1' as const,
    values: { Pump: 3 },
    total: 3,
    judgements: { Pump: { value: 3, lower: 2, upper: 4, status: 'normal' as const } },
  };
  const presentRow = {
    ...omittedRow,
    id: 'PHOTO0103.H2',
    values: JSON.parse(`{"Pump":3,${JSON.stringify(motionId)}:4.5}`) as Record<string, number | null>,
    total: 7.5,
  };
  let seriesColumn: ReturnType<typeof useRawTableColumns>[number] | undefined;
  function SeriesReads() {
    const columns = useRawTableColumns(1, null, ['Pump', motionId], { projected: true });
    seriesColumn = columns.find(item => item.header === `${motionId} (초)`);
    return <>
      <div data-testid="omitted-cell">{seriesColumn?.cell?.(omittedRow)}</div>
      <div data-testid="present-cell">{seriesColumn?.cell?.(presentRow)}</div>
    </>;
  }
  render(<I18nProvider><SeriesReads /></I18nProvider>);
  expect(seriesColumn).toBeDefined();
  expect(seriesColumn!.value?.(omittedRow)).toBeNull();
  expect(screen.getByTestId('omitted-cell').textContent).toBe('미측정');
  expect(seriesColumn!.exportValue?.(omittedRow)).toBe('미측정');
  expect(seriesColumn!.value?.(presentRow)).toBe(4.5);
  expect(screen.getByTestId('present-cell').textContent).toBe('4.50');
  expect(seriesColumn!.exportValue?.(presentRow)).toBe(4.5);
});
