import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { House } from 'lucide-react';
import { PlatformDataTable, type PlatformColumn } from '@ap/components';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
// eslint-disable-next-line no-restricted-imports -- The standalone browser fixture uses the Kernel's public test adapter.
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { Button } from '@ap/ui';
import './style.css';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true,
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management',
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});

const session = testSession(['platform:view'], { user: { id: 'e2e-user' } });
const adapter = testAdapter({ session: () => session });

type Row = { id: string; code: string; summary: string };

function makeRows(count: number, prefix: string): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i + 1}`,
    code: `${prefix}-ITEM-${String(i + 1).padStart(2, '0')}`,
    summary: `Natural row content number ${i + 1} for ${prefix} geometry verification`,
  }));
}

const columns: PlatformColumn<Row>[] = [
  { id: 'code', header: '코드', size: 220, sortable: false, cell: row => row.code },
  { id: 'summary', header: '내용', size: 420, sortable: false, cell: row => row.summary },
];

function TableScene() {
  const [rows, setRows] = useState(() => makeRows(32, 'SNTL-TBL'));
  const [loading, setLoading] = useState(false);
  const [filterKey, setFilterKey] = useState('first');
  return (
    <>
      <div className="mb-3 flex gap-2">
        <Button onClick={() => setLoading(true)}>행 조회 시작</Button>
        <Button onClick={() => setLoading(false)}>행 조회 완료</Button>
        <Button onClick={() => { setRows(makeRows(4, 'SNTL-SHORT')); setLoading(false); }}>짧은 행 목록</Button>
        <Button onClick={() => setFilterKey('second')}>표 필터 변경</Button>
      </div>
      <PlatformDataTable<Row>
        title="보류된 표"
        ariaLabel="보류된 표"
        columns={columns}
        getRowId={row => row.id}
        rows={rows}
        rowsLoading={loading}
        filterKey={filterKey}
        withholdRowsWhileLoading
        pinnedRowId={rows[0]?.id}
        externalPagination={{ summary: loading ? '' : `${rows.length}건`, controls: null }}
        preferenceKey="e2e-held-table-geometry"
        pageSize={32}
        height={320}
      />
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing fixture mount point');
createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <main className="p-4">
          <TableScene />
        </main>
      </PlatformProvider>
    </I18nProvider>
  </StrictMode>,
);
