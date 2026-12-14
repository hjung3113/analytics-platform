import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ApiResponse, type AuditEvent, type AuditTrailPage, type AuditTrailQuery, groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../../index';
import AuditTrail from '../AuditTrail';

vi.mock('../../audit-window', async () => {
  const actual = await vi.importActual<typeof import('../../audit-window')>('../../audit-window');
  return { ...actual, viewerTimeZone: () => 'Asia/Seoul' };
});

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 1160; } });
});
afterAll(() => {
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
  if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
});

const registry = createRegistry({
  spaces: [{ id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations console' }, description: { ko: '목적', en: 'Purpose' }, permission: 'console:access', homeMenuId: 'admin-roles' }],
  groups: [{ id: groupId('admin'), label: { ko: '관리·감사', en: 'Administration' }, icon: House, space: spaceId('operations') }],
  menus: [...manifests, {
    id: 'equipment-detail', group: groupId('admin'), label: { ko: '설비 상세', en: 'Equipment detail' }, description: { ko: '', en: '' },
    path: '/admin/fixture-detail/:equipmentId', icon: House, permission: 'platform:view', requiresScope: true, pageType: 'catalog',
    context: { time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported' },
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [], navHidden: true,
  }],
});

const session = testSession(['console:access', 'platform:view'], { user: { id: 'admin-a', name: 'admin-a', title: { ko: '관리자', en: 'Administrator' } } });
const equipmentAxes = [{ id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false }];

const UNRESOLVED_UUID = '7c4e91a2-3b5d-4f10-9a22-6e8b4c1d0001';

const SETTINGS_EVENT: AuditEvent = {
  id: 'ws-1',
  at: '2026-12-13T01:30:00.000Z',
  actor: 'admin-a',
  actorLabel: '김민서',
  action: 'update',
  source: 'user',
  target: { type: 'workspace', id: '00000000-0000-4000-8000-000000000001', scopeId: null, label: '운영 워크스페이스' },
  reason: '정책 검토',
  changes: {
    permission_self_approval: ['allowed', 'forbidden'],
    survey_anonymity_threshold: ['5', '10'],
    voc_cluster_suggestions_enabled: ['false', 'true'],
  },
};

const SYSTEM_EVENT: AuditEvent = {
  id: 'ms-1',
  at: '2026-12-12T05:10:00.000Z',
  actor: 'admin-b',
  actorLabel: '박지호',
  action: 'update',
  source: 'user',
  target: { type: 'equipment', id: 'ETCH0101', scopeId: 'MEM', label: '검증 설비' },
  changes: {
    default_reviewer_actor_id: [UNRESOLVED_UUID, '이서연'],
  },
};

const NO_VALUE_EVENT: AuditEvent = {
  id: 'voc-1',
  at: '2026-12-11T04:00:00.000Z',
  actor: 'user-c',
  actorLabel: '한지민',
  action: 'update',
  source: 'user',
  target: { type: 'voc', id: '44440000-0000-4000-8000-000000000041', scopeId: null, label: 'VOC-2041' },
};

function DetailSlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="상세 패널" />;
}

function AuditHarness() {
  return <DetailPanelSlotProvider>
    <AuditTrail />
    <DetailSlotHost />
  </DetailPanelSlotProvider>;
}

function renderAudit(path: string, respond: (query: AuditTrailQuery) => AuditEvent[] | null | Promise<never> = () => [SETTINGS_EVENT, SYSTEM_EVENT, NO_VALUE_EVENT]) {
  window.history.replaceState(null, '', path);
  const calls: AuditTrailQuery[] = [];
  const adapter = testAdapter({
    session: () => session,
    auditTrail: async (query: AuditTrailQuery): Promise<ApiResponse<AuditTrailPage>> => {
      calls.push(query);
      const result = await respond(query);
      if (result === null) return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' };
      return { outcome: 'ok', data: { items: result, total: 26 }, assessments: [], trust: null, correlationId: 'fixture' };
    },
  });
  render(
    <I18nProvider>
      <PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
        <AuditHarness />
      </PlatformProvider>
    </I18nProvider>,
  );
  return { calls };
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 1160, height: 98, x: 0, y: 0, top: 0, left: 0, right: 1160, bottom: 98, toJSON() {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});


const auditPath = '/operations/admin-audit';

describe('audit change panel', () => {
  it('shows the first field and the remaining count in one named button, with the full field in its title', async () => {
    renderAudit(auditPath);
    const trigger = await screen.findByRole('button', { name: /운영 워크스페이스.*권한 요청 직접 승인 외 2/ });
    expect(trigger.textContent).toBe('권한 요청 직접 승인 외 2');
    const field = within(trigger).getByText('권한 요청 직접 승인');
    expect(field.getAttribute('title')).toBe('권한 요청 직접 승인');
    expect(field.classList.contains('truncate')).toBe(true);
    expect(within(trigger).getByText('외 2').classList.contains('shrink-0')).toBe(true);
    const single = await screen.findByRole('button', { name: /검증 설비.*기본 검토자/ });
    expect(single.textContent).toBe('기본 검토자');
    const empty = await screen.findByText('VOC-2041');
    expect(empty.closest('[role="row"]')?.querySelector('[data-column="changes"]')?.textContent).toBe('—');
  });

  it('opens a before/after table with reason, count, context and a safe title', async () => {
    renderAudit(auditPath);
    fireEvent.click(await screen.findByRole('button', { name: /운영 워크스페이스.*권한 요청 직접 승인/ }));
    const panel = await screen.findByRole('dialog', { name: '운영 워크스페이스' });
    const table = within(panel).getByRole('table');
    for (const name of ['항목', '변경 전', '변경 후']) expect(within(table).getByRole('columnheader', { name })).toBeTruthy();
    expect(within(table).getByText('응답 5건').closest('td')?.className).toContain('text-text-secondary');
    expect(within(table).getByText('응답 10건').closest('td')?.className).toContain('font-semibold');
    expect(within(panel).getByText('변경된 항목 3건')).toBeTruthy();
    expect(within(panel).getByText(/정책 검토/)).toBeTruthy();
    expect(within(panel).getByText(/김민서/)).toBeTruthy();
    expect(panel.textContent).not.toContain(SETTINGS_EVENT.target.id);
  });

  it('shows the raw actor ID once in audit detail', async () => {
    const actor = '14810000-0000-4000-8000-000000000501';
    renderAudit(auditPath, () => [{ ...SETTINGS_EVENT, actor }]);
    fireEvent.click(await screen.findByRole('button', { name: /운영 워크스페이스.*권한 요청 직접 승인/ }));
    const panel = await screen.findByRole('dialog', { name: '운영 워크스페이스' });
    expect(within(panel).getAllByText(actor, { exact: true })).toHaveLength(1);
    expect(within(panel).queryByTitle(actor)).toBeNull();
  });

  it('uses the target type if a display-ID collision would otherwise expose a full UUID in the heading', async () => {
    const otherId = SETTINGS_EVENT.target.id.replace('-0000-4000-', '-0001-4000-');
    renderAudit(auditPath, () => [
      { ...SETTINGS_EVENT, target: { ...SETTINGS_EVENT.target, label: undefined } },
      { ...SETTINGS_EVENT, id: 'ws-2', target: { ...SETTINGS_EVENT.target, id: otherId, label: undefined } },
    ]);
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(SETTINGS_EVENT.target.id) }));
    const drawer = await screen.findByRole('dialog');
    expect(drawer.getAttribute('aria-label') ?? drawer.textContent).not.toContain(SETTINGS_EVENT.target.id);
  });

  it('moves to clicked and keyboard-selected rows without losing table focus and restores focus on close', async () => {
    renderAudit(auditPath);
    const grid = await screen.findByRole('grid', { name: '변경 감사 목록' });
    const cell = async (name: string) => within(grid).findByRole('gridcell', { name });
    const first = await cell('운영 워크스페이스');
    fireEvent.doubleClick(first);
    await screen.findByRole('dialog', { name: '운영 워크스페이스' });
    const second = await cell('검증 설비');
    second.focus();
    fireEvent.click(second);
    const linked = await screen.findByRole('dialog', { name: '검증 설비' });
    expect(within(linked).getByRole('link').getAttribute('href')).toContain('/operations/equipment-detail/ETCH0101');
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'ArrowDown' });
    const empty = await screen.findByRole('dialog', { name: 'VOC-2041' });
    expect(within(empty).getByText('이 기록에는 보여 줄 변경 값이 없습니다.')).toBeTruthy();
    const third = await cell('VOC-2041');
    expect(document.activeElement).toBe(third);
    const close = within(empty).getByRole('button', { name: /닫기/ });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(third));
    fireEvent.keyDown(third, { key: 'Enter' });
    await screen.findByRole('dialog', { name: 'VOC-2041' });
  });

  it('returns focus to the record the panel shows after moving to another row from the keyboard', async () => {
    renderAudit(auditPath);
    const grid = await screen.findByRole('grid', { name: '변경 감사 목록' });
    const first = await within(grid).findByRole('gridcell', { name: '운영 워크스페이스' });
    first.focus();
    fireEvent.keyDown(first, { key: 'Enter' });
    await screen.findByRole('dialog', { name: '운영 워크스페이스' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const panel = await screen.findByRole('dialog', { name: '검증 설비' });
    const second = await within(grid).findByRole('gridcell', { name: '검증 설비' });
    const close = within(panel).getByRole('button', { name: /닫기/ });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(second));
  });

  it('returns focus to the summary button that opened the panel', async () => {
    renderAudit(auditPath);
    const trigger = await screen.findByRole('button', { name: /운영 워크스페이스.*권한 요청 직접 승인/ });
    trigger.focus();
    fireEvent.click(trigger);
    const panel = await screen.findByRole('dialog', { name: '운영 워크스페이스' });
    expect(trigger.isConnected).toBe(true);
    const close = within(panel).getByRole('button', { name: /닫기/ });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('closes the panel when the filter changes, before the new rows answer', async () => {
    renderAudit(auditPath, query => (query.action ? new Promise<never>(() => {}) : [SETTINGS_EVENT]));
    fireEvent.click(await screen.findByRole('button', { name: /운영 워크스페이스.*권한 요청 직접 승인/ }));
    await screen.findByRole('dialog', { name: '운영 워크스페이스' });
    fireEvent.click(document.querySelector('[data-filter-body="action"]')!);
    const editor = await screen.findByRole('dialog', { name: '작업' });
    fireEvent.click(within(editor).getByRole('radio', { name: '변경' }));
    fireEvent.click(within(editor).getByRole('button', { name: '적용' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '운영 워크스페이스' })).toBeNull());
  });

  it.each(['filter', 'sort', 'page', 'refused'] as const)('closes the panel when the open record leaves the %s result', async (change) => {
    renderAudit(auditPath, query => {
      if (change === 'refused' && query.sort) return null;
      if (query.sort || query.page === 2 || query.action) return [NO_VALUE_EVENT];
      return [SETTINGS_EVENT];
    });
    fireEvent.click(await screen.findByRole('button', { name: /운영 워크스페이스.*권한 요청 직접 승인/ }));
    await screen.findByRole('dialog', { name: '운영 워크스페이스' });
    if (change === 'filter') {
      fireEvent.click(document.querySelector('[data-filter-body="action"]')!);
      const editor = await screen.findByRole('dialog', { name: '작업' });
      fireEvent.click(within(editor).getByRole('radio', { name: '변경' }));
      fireEvent.click(within(editor).getByRole('button', { name: '적용' }));
    } else if (change === 'page') {
      fireEvent.click(screen.getByRole('button', { name: '다음' }));
    } else {
      fireEvent.click(screen.getByRole('button', { name: /^시각$/ }));
    }
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '운영 워크스페이스' })).toBeNull());
  });
});

it.each(['', '  ', 'internal-actor', UNRESOLVED_UUID])(
  'renders unavailable audit actors and person targets consistently for %j',
  actorLabel => {
    renderAudit('/operations/admin-audit', () => [{
      ...SYSTEM_EVENT,
      actor: 'internal-actor',
      actorLabel,
      target: { type: 'actor', id: UNRESOLVED_UUID, scopeId: null },
    }]);
    return waitFor(() => expect(screen.getAllByText('이름 확인 불가')).toHaveLength(2));
  },
);
