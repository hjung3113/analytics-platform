// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Boxes } from 'lucide-react';
import { lazy } from 'react';
import { createRegistry, I18nProvider, PlatformProvider, type MenuEntry } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../index';
import EquipmentDetail from './EquipmentDetail';
import { contextCapabilities, groupId, menuPermission, NO_FEATURES, spaceId, type ApiResponse, type AuditEvent, type EntityAuditPage, type EntityAuditRequest } from '@ap/contracts';

// ADR-0085: the audit tab reads cursor pages of the destination's changes. There was no screen test for this tab.
const registry = createRegistry({
  permissions: [menuPermission('equipment:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission: menuPermission('equipment:view'), homeMenuId: 'equipment-master' }],
  groups: [{ id: groupId('equipment'), label: { ko: '설비', en: 'Equipment' }, icon: Boxes, space: spaceId('mars') }],
  menus: manifests,
});
const session = testSession(['equipment:view', 'platform:view'], { user: { id: 'analyst-a', name: 'analyst-a', title: { ko: '분석가', en: 'Analyst' } }, scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 }] });
const ev = (id: string, minute: number, actor: string): AuditEvent => ({
  id, at: `2026-09-01T00:${String(minute).padStart(2, '0')}:00.000Z`, actor, action: 'update', source: 'user', target: { type: 'equipment', id: 'EQ1', scopeId: 'MEM' },
});
const page = (data: EntityAuditPage): ApiResponse<EntityAuditPage> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'corr-audit' });
const none = (outcome: 'empty' | 'forbidden'): ApiResponse<EntityAuditPage> => ({ outcome, data: null, assessments: [], trust: null, correlationId: 'corr-none', message: outcome === 'forbidden' ? 'No permission equipment:view' : undefined });

function renderAudit(entityAudit: (req: EntityAuditRequest, signal?: AbortSignal) => Promise<ApiResponse<EntityAuditPage>>) {
  window.history.replaceState(null, '', '/equipment/EQ1?v=1&scopeId=MEM&tab=audit');
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session, entityAudit })} registry={registry}><EquipmentDetail params={{ equipmentId: 'EQ1' }} /></PlatformProvider></I18nProvider>);
}


const topViewMenuBase = (id: string, path: string): MenuEntry => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '모듈', en: 'Module' },
  path, icon: Boxes, permission: menuPermission('equipment:view'), requiresScope: false, pageType: 'analysis', query: { mode: 'live' as const },
  context: contextCapabilities({ time: 'reference', roomNames: 'reference', condition: 'reference', selection: 'reference' }),
  features: NO_FEATURES, pageKeys: [], component: lazy(() => import('./EquipmentDetail')),
});
// The tab's existing cycle-time link needs its destination registered; this package does not own it.
const cycleTimeMenu: MenuEntry = { ...topViewMenuBase('cycle-time', '/cycle-time'), pageKeys: [] };
const topViewMenu: MenuEntry = { ...topViewMenuBase('eqv:topview', '/tools/topview'), label: { ko: 'Top View', en: 'Top View' }, permission: menuPermission('eqv:view'), pageKeys: ['equipment'] };
const registryFor = (extra: MenuEntry[]) => createRegistry({
  permissions: [menuPermission('equipment:view'), menuPermission('eqv:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission: menuPermission('equipment:view'), homeMenuId: 'equipment-master' }],
  groups: [{ id: groupId('equipment'), label: { ko: '설비', en: 'Equipment' }, icon: Boxes, space: spaceId('mars') }],
  menus: [...manifests, ...extra],
});
const withTopView = registryFor([cycleTimeMenu, topViewMenu]);
const withoutTopView = registryFor([cycleTimeMenu]);

function renderAnalysis(reg: typeof registry, permissions: Parameters<typeof testSession>[0]) {
  window.history.replaceState(null, '', '/equipment/EQ1?v=1&scopeId=MEM&tab=analysis');
  const s = testSession(permissions, { user: { id: 'analyst-a', name: 'analyst-a', title: { ko: '분석가', en: 'Analyst' } }, scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 }] });
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => s, getEntity: async () => ({ outcome: 'ok', data: { equipmentId: 'EQ1', status: 'active' }, assessments: [], trust: null, correlationId: 'corr-eq' }) })} registry={reg}><EquipmentDetail params={{ equipmentId: 'EQ1' }} /></PlatformProvider></I18nProvider>);
}

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

// #1167 / #1942 / #4036: in the narrow detail drawer, DataTrustIndicator keeps wrapping enabled and renders icon-only when clear.
describe('EquipmentDetail data trust line', () => {
  it('renders the trust indicator with the wrap API and icon-only clear form', async () => {
    window.history.replaceState(null, '', '/equipment/EQ1?v=1&scopeId=MEM&tab=attributes');
    render(<I18nProvider><PlatformProvider adapter={testAdapter({
      session: () => session,
      getEntity: async () => ({ outcome: 'ok', data: { equipmentId: 'EQ1', status: 'active' }, assessments: [], trust: { updatedAt: '2026-10-30T09:00:00.000Z', dataThrough: null, coverage: 0.98, provisional: false, source: 'synthetic' }, correlationId: 'corr-trust' }),
    })} registry={registry}><EquipmentDetail params={{ equipmentId: 'EQ1' }} /></PlatformProvider></I18nProvider>);
    const button = await screen.findByRole('button', { name: '데이터 신뢰 · 문제 없음' });
    expect(button.classList.contains('flex-wrap')).toBe(true);
    expect(button.classList.contains('text-left')).toBe(true);
    expect(button.classList.contains('break-keep')).toBe(true);
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg.lucide-database')).not.toBeNull();
  });
});

describe('EquipmentDetail related analysis tab: Top View link', () => {
  it('links to the EV Top View with the equipment page key when the menu is registered and allowed', async () => {
    renderAnalysis(withTopView, ['equipment:view', 'eqv:view', 'platform:view']);
    const link = await screen.findByRole('link', { name: '이 설비 Top View' });
    expect(link.getAttribute('href')).toContain('/mars/eqv-topview');
    expect(link.getAttribute('href')).toContain('equipment=EQ1');
  });

  it('only describes the cycle-time link with the destination name and its required conditions', async () => {
    const cycleTime: MenuEntry = { ...cycleTimeMenu, label: { ko: '사이클타임 상세', en: 'Cycle time detail' },
      context: { ...cycleTimeMenu.context, time: 'apply', roomNames: 'apply' }, features: { ...cycleTimeMenu.features, savedView: false }, savedViews: undefined, query: { mode: 'apply', required: { context: ['roomNames'] } } };
    renderAnalysis(registryFor([cycleTime, topViewMenu]), ['equipment:view', 'eqv:view', 'platform:view']);
    const cycle = await screen.findByRole('link', { name: '이 설비로 사이클타임 상세' });
    const description = cycle.getAttribute('aria-describedby');
    expect(description).toBeTruthy();
    const descriptions = description!.split(/\s+/).map(id => document.getElementById(id)?.textContent);
    expect(descriptions).toEqual(expect.arrayContaining([expect.stringMatching(/사이클타임 상세.*공정/)]));
    expect(cycle.getAttribute('href')).toContain('selectedEquipmentIds=EQ1');
    expect(screen.getByRole('link', { name: '이 설비 Top View' }).hasAttribute('aria-describedby')).toBe(false);
  });

  it('has no Top View link when the menu is not registered', async () => {
    renderAnalysis(withoutTopView, ['equipment:view', 'eqv:view', 'platform:view']);
    expect(await screen.findByRole('link', { name: '이 설비로 사이클타임 상세' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '이 설비 Top View' })).toBeNull();
  });

  it('reports the absent Top View as an optional link target at assembly (06 §22, #1903)', () => {
    expect(withTopView.missingLinkTargets).toEqual([]);
    expect(withoutTopView.missingLinkTargets).toEqual([{ menuId: 'equipment-detail', target: 'eqv:topview', level: 'optional' }]);
  });

  it('has no Top View link without the module permission', async () => {
    renderAnalysis(withTopView, ['equipment:view', 'platform:view']);
    expect(await screen.findByRole('link', { name: '이 설비로 사이클타임 상세' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '이 설비 Top View' })).toBeNull();
  });
});

describe('EquipmentDetail change history tab', () => {
  it('lists the first page for the ref and offers no button when it is the whole list', async () => {
    const refs: EntityAuditRequest[] = [];
    renderAudit(async req => { refs.push(req); return page({ events: [ev('a1', 1, 'actor-one')], nextCursor: null }); });
    expect(await screen.findByText('actor-one')).toBeTruthy();
    expect(refs).toEqual([{ type: 'equipment', id: 'EQ1', scopeId: 'MEM' }]);
    expect(screen.queryByRole('button', { name: '이전 변경 이력 더 보기' })).toBeNull();
  });

  it('appends the older page when the button is pressed and ends with the caption', async () => {
    const cursors: (string | undefined)[] = [];
    renderAudit(async (req) => {
      cursors.push(req.cursor);
      const response = req.cursor === undefined
        ? page({ events: [ev('a2', 2, 'actor-new')], nextCursor: 'c1' })
        : page({ events: [ev('a1', 1, 'actor-old')], nextCursor: null });
      return response;
    });
    expect(await screen.findByText('actor-new')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '이전 변경 이력 더 보기' }));
    expect(await screen.findByText('actor-old')).toBeTruthy();
    expect(cursors).toEqual([undefined, 'c1']);
    expect(screen.queryByRole('button', { name: '이전 변경 이력 더 보기' })).toBeNull();
    expect(screen.getByText('더 이전 변경 이력이 없습니다.', { selector: 'p.t-caption' })).toBeTruthy();
  });

  it('shows the query view empty state in the tab for a destination with no changes', async () => {
    renderAudit(async () => none('empty'));
    const panel = () => screen.getByRole('tabpanel');
    await waitFor(() => expect(within(panel()).getByText(/데이터가 없습니다|없습니다/)).toBeTruthy());
    expect(within(panel()).queryByRole('button', { name: '이전 변경 이력 더 보기' })).toBeNull();
  });

  it('shows the forbidden state of the first page through the query view, without an older-changes control', async () => {
    renderAudit(async () => none('forbidden'));
    const panel = () => screen.getByRole('tabpanel');
    await waitFor(() => expect(within(panel()).getByText('이 Scope에 접근 권한이 없습니다')).toBeTruthy());
    expect(within(panel()).queryByRole('button', { name: '이전 변경 이력 더 보기' })).toBeNull();
  });
});


describe('EquipmentDetail wall-clock display', () => {
  it.each(['attributes', 'validity'])('formats %s dates without ISO time separators', async tab => {
    window.history.replaceState(null, '', `/equipment/EQ1?v=1&scopeId=MEM&tab=${tab}`);
    render(<I18nProvider><PlatformProvider adapter={testAdapter({
      session: () => session,
      getEntity: async () => ({ outcome: 'ok', data: { equipmentId: 'EQ1', status: 'active', validFrom: '2025-12-24T00:00:00', validTo: '2026-09-14T00:00:00', updatedAt: '2026-09-14T10:32:00', chamberType: 'A' }, assessments: [], trust: null, correlationId: 'corr-dates' }),
    })} registry={registry}><EquipmentDetail params={{ equipmentId: 'EQ1' }} /></PlatformProvider></I18nProvider>);
    if (tab === 'attributes') {
      expect(await screen.findByText('2025-12-24')).toBeTruthy();
      expect(screen.getByText('2026-09-14')).toBeTruthy();
      expect(screen.getByText('2026-09-14 10:32')).toBeTruthy();
    } else {
      expect(await screen.findByText(/2025-12-24 →/)).toBeTruthy();
      expect(screen.getByText(/→ 2026-09-14$/)).toBeTruthy();
    }
    expect(screen.queryByText(/2025-12-24T|2026-09-14T/)).toBeNull();
  });
});

it('shares the same entity read between summary and attributes (#2056)', async () => {
  const getEntity = vi.fn(async () => ({ outcome: 'ok' as const, data: { equipmentId: 'EQ1', status: 'active' }, assessments: [], trust: null, correlationId: 'shared' }));
  window.history.replaceState(null, '', '/equipment/EQ1?v=1&scopeId=MEM&tab=attributes');
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session, getEntity })} registry={registry}><EquipmentDetail params={{ equipmentId: 'EQ1' }} /></PlatformProvider></I18nProvider>);
  await screen.findByText(/모든 필드 조회 전용/);
  expect(getEntity).toHaveBeenCalledTimes(1);
});

it('shows beside the summary ID that the viewed equipment is separate from the retained selection (#4694 C1)', async () => {
  window.history.replaceState(null, '', '/mars/equipment-detail/PHOTO0103?v=1&scopeId=MEM&selectedEquipmentIds=PHOTO0105');
  render(<I18nProvider><PlatformProvider adapter={testAdapter({
    session: () => session,
    getEntity: async () => ({ outcome: 'ok', data: { equipmentId: 'PHOTO0103', status: 'active' }, assessments: [], trust: null, correlationId: 'corr-c1' }),
  })} registry={registry}><EquipmentDetail params={{ equipmentId: 'PHOTO0103' }} /></PlatformProvider></I18nProvider>);
  const summary = await screen.findByText('이 설비는 위에 전달된 설비 선택과 별개입니다.');
  expect(within(summary.parentElement!).getByText('PHOTO0103')).toBeTruthy();
  expect(new URLSearchParams(window.location.search).get('selectedEquipmentIds')).toBe('PHOTO0105');
});
