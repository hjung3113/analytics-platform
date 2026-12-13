// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Boxes } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../index';
import EquipmentMaster from './EquipmentMaster';
import { groupId, menuPermission, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';

// ADR-0037 compact action column: with the scrollport between 192px and 248px the 보기 action is an icon with the same name.
const registry = createRegistry({
  permissions: [menuPermission('equipment:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission: menuPermission('equipment:view'), homeMenuId: 'equipment-master' }],
  groups: [{ id: groupId('equipment'), label: { ko: '설비', en: 'Equipment' }, icon: Boxes, space: spaceId('mars') }],
  menus: [...manifests, { ...manifests[0]!, id: 'productivity-overview', primary: false, path: '/mars/productivity-overview' }],
});
const session = testSession(['equipment:view', 'platform:view'], { user: { id: 'analyst-a', name: 'analyst-a', title: { ko: '분석가', en: 'Analyst' } }, scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 }] });
const row = { equipmentId: 'EQ1', site: 'MEM', room: 'PHOTO', line: 'L1', stgroup: 'G', team: 'T', maker: 'M', model: 'X', chamberType: 'C', status: 'active', validFrom: '2026-01-01', validTo: null, updatedAt: '2026-01-02', updatedBy: 'u' };
const assessments = (['collection', 'processing_delay', 'coverage'] as const).map(kind => ({ kind, state: 'clear' as const }));
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments, trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
const empty: ApiResponse<never> = { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' };
const adapter = testAdapter({
  menuQuery: async (req: MenuQuery) => req.endpoint === 'equipment.master.page' ? ok({ rows: [row], total: 100 }) : req.endpoint === 'equipment.master.makers' ? ok(['M']) : empty,
  session: () => session,
});

let restoreGeometry: () => void;
beforeEach(() => {
  restoreGeometry = stubCompactTableGeometry();
});
afterEach(() => {
  cleanup(); restoreGeometry(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

function DetailSlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="상세 패널" />;
}

describe('EquipmentMaster compact action', () => {
  it('shows an icon-only 보기 with the same name and still opens the drawer', async () => {
    window.history.replaceState(null, '', '/equipment?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><EquipmentMaster /><DetailSlotHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    // The first render of this page (page, table, accessible-name lookup) exceeds the 1s default under parallel load (#434).
    const button = await screen.findByRole('button', { name: 'EQ1 보기' }, { timeout: 8000 });
    fireEvent.click(button);
    expect(new URLSearchParams(window.location.search).get('focus')).toBe('EQ1');
    expect(await screen.findByRole('heading', { name: 'EQ1' })).toBeTruthy();
  });
});

it('explains why all-result selection cannot be used as analysis IDs (#2056)', async () => {
  window.history.replaceState(null, '', '/equipment?v=1&scopeId=MEM');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><EquipmentMaster /><DetailSlotHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  await screen.findByRole('button', { name: 'EQ1 보기' });
  fireEvent.click(screen.getByRole('checkbox', { name: /현재 페이지/ }));
  fireEvent.click(await screen.findByRole('button', { name: /필터 결과 전체.*선택/ }));
  expect(await screen.findByText('선택 설비로 분석은 개별 선택에서만 가능합니다. 필터 결과 전체는 내보내기를 이용하세요.')).toBeTruthy();
});

it('starts with the equipment ID pinned left and the status immediately after it', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/equipment?v=1&scopeId=MEM');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><EquipmentMaster /><DetailSlotHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  await screen.findByRole('button', { name: 'EQ1 보기' });
  const table = within(screen.getByRole('table', { name: '설비 마스터 목록' }));
  const id = table.getByRole('columnheader', { name: /설비 ID/ });
  const status = table.getByRole('columnheader', { name: /상태/ });
  const selection = table.getByRole('columnheader', { name: '현재 페이지 전체 선택' });
  const headers = table.getAllByRole('columnheader').filter(header => header !== selection);
  expect({ position: id.style.position, leftPinned: id.style.left !== '', statusIsNext: headers[headers.indexOf(id) + 1] === status })
    .toEqual({ position: 'sticky', leftPinned: true, statusIsNext: true });
});
