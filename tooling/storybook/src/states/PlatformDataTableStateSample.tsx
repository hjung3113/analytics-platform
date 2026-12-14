import { useId, useState } from 'react';
import { ArrowRight, Table2 } from 'lucide-react';
import { PlatformDataTable, RowAction, type PlatformColumn, type TableLoadPage } from '@ap/components';
import { defineAction, defineEndpoint, groupId, spaceId, type GroupedPageResult, type Outcome } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction } from '@ap/kernel';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { Button } from '@ap/ui';
import type { TableStateSample } from 'virtual:state-designs';

const OUTPUT = { panelId: 'source', key: 'equipment' };
const ENDPOINT = defineEndpoint<never, never>({
  id: 'table-states.list', menuId: 'home', paramKeys: {}, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
});
const REFRESH = defineAction<Record<string, never>, null>({
  id: 'table-states.refresh', menuId: 'home', inputKeys: {}, permission: 'platform:view',
  requiresScope: false, concurrency: 'none', invalidates: [ENDPOINT],
});
const envelope = { assessments: [], trust: null, correlationId: 'table-state-example' };

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: Table2, label: { ko: '표', en: 'Table' } }],
  menus: [testMenu({
    icon: Table2, context: noContext, pageType: 'analysis', query: { mode: 'live' },
    features: { export: true },
    pageKeys: [OUTPUT.key], repeatedPageKeys: [OUTPUT.key], contextResetKeys: [OUTPUT.key],
    panels: [{
      id: OUTPUT.panelId, title: { ko: '설비', en: 'Equipment' }, grain: 'execution',
      queryInputs: {}, displayInputs: {}, endpoints: [],
      outputs: [{ key: OUTPUT.key, action: 'select', selection: { shape: 'set', dimension: 'equipmentId' } }],
    }],
  })],
});

const ROWS = [
  { id: 'r1', name: 'Alpha', quantity: 20, line: 'A' },
  { id: 'r2', name: 'Beta', quantity: 10, line: 'A' },
  { id: 'r3', name: 'Gamma', quantity: 30, line: 'B' },
];
type Row = typeof ROWS[number];
const HOLD_ROW_COUNT = 14;
const HOLD_ROWS = [...ROWS, ...Array.from({ length: HOLD_ROW_COUNT - ROWS.length }, (_, index) => ({
  id: `extra-${index}`, name: `Equipment ${index + 1}`, quantity: index + 40, line: 'B',
}))];
const NEW_ROWS = [{ id: 'replacement', name: 'Epsilon', quantity: 40, line: 'B' }];
const ALL_RESULTS = 12;
const HEIGHT = 260;
const PAGE_SIZE = 25;

const NAME: PlatformColumn<Row> = { id: 'name', header: '이름', sortable: false, size: 144 };
const QUANTITY: PlatformColumn<Row> = { id: 'quantity', header: '수량', cellKind: 'number', sortable: true, size: 144 };
const LINE: PlatformColumn<Row> = { id: 'line', header: '라인', groupable: true, sortable: false };
const BASIC = [NAME, QUANTITY];
const COLUMNS = {
  filter: [{ ...NAME, filter: { kind: 'text', ops: ['equals'] } }, QUANTITY],
  highlighted: [{ ...NAME, cellLabel: row => row.name }, QUANTITY],
  grid: [{ ...NAME, analysisSelectionOutput: OUTPUT }, QUANTITY],
  group: [...BASIC, LINE],
  pinned: [{ ...NAME, initialPin: 'left' }, QUANTITY, { ...LINE, size: 220 }],
} satisfies Record<string, PlatformColumn<Row>[]>;

function failure(outcome: Exclude<Outcome, 'ok' | 'empty'>): Awaited<ReturnType<TableLoadPage<Row>>> {
  return { ...envelope, outcome, data: null, recovery: { retryable: outcome === 'error' || outcome === 'timeout' } };
}

function answer(data: GroupedPageResult<Row>): Awaited<ReturnType<TableLoadPage<Row>>> {
  return { ...envelope, outcome: 'ok', data };
}

function useSampleRead(sample: TableStateSample) {
  return useState(() => {
    let refresh: Promise<Awaited<ReturnType<TableLoadPage<Row>>>> | undefined;
    let settle: (() => void) | undefined;
    let first = true;
    const loadPage: TableLoadPage<Row> = async query => {
      if (refresh) {
        const pending = refresh;
        refresh = undefined;
        return pending;
      }
      if (first && sample.kind === 'outcome') {
        first = false;
        return failure(sample.outcome);
      }
      if (sample.kind === 'selection') return answer({ rows: ROWS, total: ALL_RESULTS });
      if (sample.kind === 'group' && query.groupBy === 'line') {
        return answer({ rows: ROWS, total: ROWS.length, groups: [
          { key: 'A', label: 'A', count: 2 }, { key: 'B', label: 'B', count: 1 },
        ] });
      }
      return answer({ rows: ROWS, total: ROWS.length });
    };
    return {
      loadPage,
      start: () => {
        refresh = new Promise(resolve => { settle = () => resolve(failure('error')); });
      },
      fail: () => settle?.(),
    };
  })[0];
}

const muted = (row: Row) => row.id !== 'r3';
const selectedAction = () => null;
const rowAction: NonNullable<Parameters<typeof PlatformDataTable<Row>>[0]['rowAction']> =
  (row, { compact }) => <RowAction compact={compact} icon={ArrowRight} label={`${row.name} 열기`} text="열기" onClick={() => {}} />;

function SampleTable({ sample }: { sample: TableStateSample }) {
  const action = useMenuAction(REFRESH);
  const read = useSampleRead(sample);
  const [phase, setPhase] = useState<'ready' | 'reading' | 'changed' | 'settled' | 'settled-changed'>('ready');
  const mode = sample.kind === 'rows' ? sample.mode : undefined;
  const variant = mode === 'pinned' || mode === 'highlighted' ? mode : sample.kind;
  const columns = variant in COLUMNS ? COLUMNS[variant as keyof typeof COLUMNS] : BASIC;
  const holding = sample.kind === 'hold';
  const refreshing = sample.kind === 'refresh';
  const waiting = phase === 'reading' || phase === 'changed';
  const withSelection = holding || sample.kind === 'selection' || sample.kind === 'group' ||
    mode === 'active' || mode === 'muted' || mode === 'highlighted' || mode === 'pinned';
  const rows = mode === 'loading' || mode === 'empty' ? [] : ROWS;
  const exportRows = holding ? { rows: async () => ({ ...envelope, outcome: 'ok' as const, data: HOLD_ROWS }) } : undefined;
  const source = holding ? {
    rows: (phase === 'settled' || phase === 'settled-changed') ? NEW_ROWS : HOLD_ROWS,
    rowsLoading: waiting, withholdRowsWhileLoading: true, filterKey: phase === 'changed' || phase === 'settled-changed' ? 'changed' : 'original',
  } : refreshing || sample.kind === 'outcome' || sample.kind === 'selection' || sample.kind === 'group' ? {
    loadPage: read.loadPage, refreshOn: refreshing ? [ENDPOINT] : undefined, selectAllResults: sample.kind === 'selection',
  } : { rows, rowsLoading: mode === 'loading' };

  return <>
    {(holding || refreshing) && <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" disabled={phase !== 'ready'} onClick={() => {
        setPhase('reading');
        if (refreshing) {
          read.start();
          void action.run({});
        }
      }}>다시 읽기</Button>
      {holding && <>
        <Button size="sm" variant="secondary" disabled={phase !== 'reading'} onClick={() => setPhase('changed')}>조회 조건 변경</Button>
        <Button size="sm" variant="secondary" disabled={!waiting} onClick={() => setPhase(phase === 'changed' ? 'settled-changed' : 'settled')}>새 행 표시</Button>
      </>}
      {refreshing && <Button size="sm" variant="secondary" disabled={!waiting} onClick={() => {
        read.fail();
        setPhase('settled');
      }}>오류로 완료</Button>}
    </div>}
    <PlatformDataTable
      {...source} title="설비" ariaLabel="설비 표" columns={columns} getRowId={row => row.id}
      preferenceKey="storybook:table-state-example" height={HEIGHT} pageSize={sample.kind === 'selection' ? ROWS.length : PAGE_SIZE}
      activeRowId={mode === 'active' || mode === 'muted' ? 'r1' : undefined}
      isRowMuted={mode === 'muted' ? muted : undefined}
      highlightedRowIds={mode === 'highlighted' ? ['r2'] : undefined}
      bulkActions={withSelection ? selectedAction : undefined}
      rowAction={mode === 'pinned' ? rowAction : undefined}
      export={exportRows}
    />
  </>;
}

export function PlatformDataTableStateSample({ sample }: { sample: TableStateSample }) {
  const id = useId();
  const [environment] = useState(() => {
    const session = testSession(['platform:view'], { user: { id: `storybook-table-state-${id}` } });
    const adapter = testAdapter({
      session: () => session,
      menuAction: async () => ({ ...envelope, outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false }),
    });
    let address = '/';
    return {
      adapter,
      location: {
        read: () => address,
        push: (url: string) => { address = url; },
        replace: (url: string) => { address = url; },
        href: (url: string) => url,
        absoluteUrl: (url: string) => new URL(url, window.location.origin).href,
      },
    };
  });
  // The server preference seam uses the fresh in-memory adapter for each mounted card.
  return <I18nProvider>
    <PlatformProvider {...environment} registry={registry} serverPreferences>
      <SampleTable sample={sample} />
    </PlatformProvider>
  </I18nProvider>;
}
