import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { instantEpochMs, type ApiResponse, type AuditEvent, type AuditTrailPage, type AuditTrailQuery, groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../index';
import AuditTrail from './AuditTrail';

const viewerTz = vi.hoisted(() => ({ value: 'Asia/Seoul' }));
vi.mock('../audit-window', async () => {
  const actual = await vi.importActual<typeof import('../audit-window')>('../audit-window');
  return { ...actual, viewerTimeZone: () => viewerTz.value };
});

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
beforeAll(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterAll(() => {
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});

const registry = createRegistry({
  spaces: [{ id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations console' }, description: { ko: '목적', en: 'Purpose' }, permission: 'console:access', homeMenuId: 'admin-roles' }],
  groups: [{ id: groupId('admin'), label: { ko: '관리·감사', en: 'Administration' }, icon: House, space: spaceId('operations') }],
  menus: [...manifests, {
    // The row link's destination (audit-destination → equipment-detail); the admin manifests alone don't register it.
    id: 'equipment-detail', group: groupId('admin'), label: { ko: '설비 상세', en: 'Equipment detail' }, description: { ko: '', en: '' },
    path: '/admin/fixture-detail/:equipmentId', icon: House, permission: 'platform:view', requiresScope: true, pageType: 'catalog',
    context: { time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported' },
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [], navHidden: true,
  }],
});

const session = testSession(['console:access', 'platform:view'], { user: { id: 'admin-a', name: 'admin-a', title: { ko: '관리자', en: 'Administrator' } } });
const FROM = '2026-09-26T02:00:00.000Z';
const TO = '2026-09-26T03:00:00.000Z';

type FixtureOptions = {
  filterWindow?: boolean;
  withDrawer?: true;
  scopes?: typeof session.scopes;
  readExactActor?: (actor: string, signal?: AbortSignal) => Promise<AuditEvent[] | null>;
  readExactTarget?: (targetId: string, signal?: AbortSignal) => Promise<AuditEvent[] | null>;
};

function usableAuditGrid() {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'row' ? 32 : 420;
  });
}

function holdActorRead() {
  let resolve!: (rows: AuditEvent[] | null) => void;
  const promise = new Promise<AuditEvent[] | null>(settle => { resolve = settle; });
  return { promise, resolve };
}

function fixture(items: AuditEvent[] = [], options?: FixtureOptions) {
  const calls: AuditTrailQuery[] = [];
  let viewer = options?.scopes ? { ...session, scopes: options.scopes } : session;
  const listeners = new Set<() => void>();
  const rowsFor = (query: AuditTrailQuery): AuditEvent[] => {
    if (!options?.filterWindow) return items;
    return items.filter(row => {
      const at = instantEpochMs(row.at);
      if (query.fromAt !== undefined && at < instantEpochMs(query.fromAt)) return false;
      if (query.toAt !== undefined && at >= instantEpochMs(query.toAt)) return false;
      return true;
    });
  };
  const adapter = testAdapter({
    session: () => viewer,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    auditTrail: async (query: AuditTrailQuery, signal?: AbortSignal) => {
      calls.push(query);
      const actorRead = query.actor ? options?.readExactActor?.(query.actor, signal) : undefined;
      const exactRead = actorRead ?? (query.targetId ? options?.readExactTarget?.(query.targetId, signal) : undefined);
      const rows = exactRead ? await exactRead : rowsFor(query);
      const empty = exactRead !== undefined && rows?.length === 0;
      const response: ApiResponse<AuditTrailPage> = {
        outcome: rows === null ? 'forbidden' : empty ? 'empty' : 'ok',
        data: rows === null || empty ? null : { items: rows, total: rows.length },
        assessments: [], trust: null, correlationId: 'fixture',
      };
      return response;
    },
  });
  return { adapter, calls, changeViewer(id: string) {
    viewer = { ...viewer, user: { ...viewer.user, id } };
    listeners.forEach(listener => listener());
  } };
}

function AuditDrawerHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

function renderAudit(path: string, items: AuditEvent[] = [], options?: FixtureOptions) {
  window.history.replaceState(null, '', path);
  const f = fixture(items, options);
  const view = <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><AuditTrail /></PlatformProvider></I18nProvider>;
  render(options?.withDrawer ? <DetailPanelSlotProvider>{view}<AuditDrawerHost /></DetailPanelSlotProvider> : view);
  return f;
}

const EVENT: AuditEvent = {
  id: 'a1', at: '2026-09-26T02:10:00.000Z', actor: 'admin-a', action: 'update', source: 'user',
  target: { type: 'equipment', id: 'ETCH0101', scopeId: 'MEM', label: 'ETCH0101' }, changes: { status: ['idle', 'maintenance'] },
};

const ACTION_KO = { create: '생성·등록·제출·발급·추가·연결', update: '변경', retire: '사용중지', sync: '동기화', delete: '삭제' } as const;

const line = () => document.querySelector<HTMLElement>('[data-filter-line]')!;
const body = (id: string) => line().querySelector<HTMLElement>(`[data-filter-body="${id}"]`)!;
const chip = (id: string) => line().querySelector<HTMLElement>(`[data-column-filter-chip="${id}"]`);
const NAME: Record<string, string> = { at: '시각', actor: '행위자', action: '작업', source: '출처', targetType: '대상 유형', targetId: '대상 ID' };
const openField = async (id: string) => {
  fireEvent.click(body(id));
  return screen.findByRole('dialog', { name: NAME[id] });
};
const apply = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: '적용' }));
const applyText = async (id: string, value: string) => {
  const dialog = await openField(id);
  fireEvent.change(within(dialog).getByRole('textbox', { name: '정확한 ID' }), { target: { value } });
  apply(dialog);
};
const applyOne = async (id: string, label: string) => {
  const dialog = await openField(id);
  fireEvent.click(within(dialog).getByRole('radio', { name: label }));
  apply(dialog);
};
const pick = (id: string) => waitFor(() => { const el = document.querySelector<HTMLElement>(`[data-filter-pick="${id}"]`); if (!el) throw new Error('no pick'); return el; });
const url = () => new URLSearchParams(window.location.search);
// The process zone is pinned to New York while the viewer zone (mocked `viewerTimeZone`) is Seoul/New York per test, so an editor that fell back
// to the machine zone would produce different instants than the literals below.
const originalTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/New_York'; });
afterAll(() => { if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz; });
// jsdom's datetime-local may append `.000` to a seconds value; a browser does not at step 1.
const fieldValue = (el: HTMLElement) => (el as HTMLInputElement).value.replace(/\.000$/, '');
const setBound = (dialog: HTMLElement, label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
const openAt = async (f: ReturnType<typeof renderAudit>) => {
  await waitFor(() => expect(f.calls).toHaveLength(1));
  fireEvent.click(line().querySelector('[data-filter-add]')!);
  fireEvent.click(await pick('at'));
  return screen.findByRole('dialog');
};

beforeEach(() => {
  window.history.replaceState(null, '', '/admin/audit');
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 1200, height: 98, x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 98, toJSON() {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  viewerTz.value = 'Asia/Seoul';
  window.history.replaceState(null, '', '/');
});

describe('AuditTrail filter model (ADR-0105, #1217 e2)', () => {
  it('has the table filter line and no rail: 작업 and 행위자 pinned in that order, the rest under + 필터', async () => {
    const f = renderAudit('/admin/audit');
    await waitFor(() => expect(f.calls).toHaveLength(1));
    expect(screen.queryByTestId('page-filter-bar')).toBeNull();
    expect(screen.queryByRole('region', { name: '필터' })).toBeNull();
    expect([...line().querySelectorAll('[data-filter-body]')].map(b => b.getAttribute('data-filter-body'))).toEqual(['action', 'actor']);
    expect(line().querySelector('[data-filter-add]')).toBeTruthy();
    expect(f.calls[0]).toEqual({ page: 1, pageSize: 25, includeLabels: true });
  });

  it('maps 행위자 (exact, case-sensitive) and 작업 (one value) onto the port query and keeps the address clean', async () => {
    const f = renderAudit('/admin/audit?sort=actor:desc');
    await waitFor(() => expect(f.calls).toHaveLength(1));
    await applyText('actor', 'Park.Seo');
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]).toMatchObject({ actor: 'Park.Seo', page: 1, sort: { field: 'actor', desc: true } });
    await applyOne('action', ACTION_KO.update);
    await waitFor(() => expect(f.calls).toHaveLength(3));
    expect(f.calls[2]).toMatchObject({ actor: 'Park.Seo', action: 'update' });
    expect(url().has('filter')).toBe(false);
    expect(url().get('sort')).toBe('actor:desc');
    expect(chip('actor')!.textContent).toContain('Park.Seo');
  });

  it('chooses labeled types while accepting saved exact-token conditions', async () => {
    const f = renderAudit('/admin/audit?filter=targetType:equals:permission_request');
    await waitFor(() => expect(f.calls[0]).toMatchObject({ type: 'permission_request' }));
    const dialog = await openField('targetType');
    expect(within(dialog).getByRole('radio', { name: '권한 요청' })).toHaveProperty('checked', true);
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Finding' }));
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ type: 'finding' }));
  });

  it('offers the actor type released by the real audit projection', async () => {
    const f = renderAudit('/admin/audit');
    fireEvent.click(line().querySelector('[data-filter-add]')!);
    fireEvent.click(await pick('targetType'));
    const dialog = await screen.findByRole('dialog', { name: '대상 유형' });
    fireEvent.click(within(dialog).getByRole('radio', { name: '행위자' }));
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ type: 'actor' }));
  });

  it('looks up a visible actor by name and sends their case-sensitive ID', async () => {
    const f = renderAudit('/admin/audit', [{ ...EVENT, actor: 'Park.Seo', actorLabel: '박서' }]);
    const dialog = await openField('actor');
    await within(dialog).findByRole('radio', { name: '박서' });
    fireEvent.change(within(dialog).getByRole('searchbox', { name: '이름 찾기' }), { target: { value: '박서' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: '박서' }));
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: 'Park.Seo' }));
  });

  const actorIds = [
    '14810000-0000-4000-8000-000000000501',
    '14810000-0000-4000-8000-000000000502',
  ] as const;
  const duplicateActors = (sources: AuditEvent['source'][]): AuditEvent[] => actorIds.map((actor, index) => ({
    ...EVENT, id: actor, actor, actorLabel: '김민서', source: sources[index]!,
  }));

  it('selects the exact actor behind a duplicate name with distinct source context', async () => {
    const f = renderAudit('/admin/audit', duplicateActors(['user', 'system']));
    const dialog = await openField('actor');
    expect(await within(dialog).findByRole('radio', { name: '김민서 · 사용자' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('radio', { name: '김민서 · 연동' }));
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: actorIds[1] }));
  });

  it('uses raw evidence and exact ID for duplicate named actors without distinct context', async () => {
    const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'row' ? 32 : 420;
    });
    try {
      const f = renderAudit('/admin/audit', duplicateActors(['user', 'user']));
      const raw = await screen.findAllByRole('button', { name: '원본' });
      fireEvent.click(raw[1]!);
      const evidence = await screen.findByRole('dialog', { name: '원본' });
      const selectedId = JSON.parse(evidence.querySelector('pre')!.textContent!).actor;
      expect(selectedId).toBe(actorIds[1]);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '원본' })).toBeNull());
      const dialog = await openField('actor');
      expect(within(dialog).queryAllByRole('radio', { name: /김민서/ })).toHaveLength(0);
      const exactId = within(dialog).getByRole('textbox', { name: '정확한 ID' });
      expect(document.getElementById(exactId.getAttribute('aria-describedby')!)?.textContent).toContain('«원본»에서 ID를 확인해 입력하세요');
      fireEvent.change(exactId, { target: { value: selectedId } });
      expect(within(dialog).queryByRole('alert')?.textContent).toBeUndefined();
      await waitFor(() => expect(within(dialog).getByRole('button', { name: '적용' })).toHaveProperty('disabled', false));
      apply(dialog);
      await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: actorIds[1] }));
    } finally {
      offsetHeight.mockRestore();
    }
  });

  it('keeps the confirmed audit label while the selected ID lookup is pending and after it settles', async ({ onTestFinished }) => {
    const viewport = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'row' ? 32 : 420;
    });
    onTestFinished(() => { viewport.mockRestore(); });
    const items = duplicateActors(['user', 'user']).map((row, index) => ({
      ...row, actorDisambiguation: index ? 'minseo.second' : 'minseo.first',
    }));
    const selected = items[1]!;
    const read = holdActorRead();
    const f = renderAudit('/admin/audit', items, { readExactActor: () => read.promise });
    await screen.findByText(/^2건 ·/);
    await applyOne('actor', '김민서 · minseo.second');
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: selected.actor }));
    expect(chip('actor')?.textContent).toBe('행위자 김민서 · minseo.second');
    await act(async () => { read.resolve([selected]); });
    expect(chip('actor')?.textContent).toBe('행위자 김민서 · minseo.second');
    expect(await screen.findByRole('gridcell', { name: '김민서' })).toBeTruthy();
  });

  it('rejects the confirmed collision label when the viewer changes during the exact read', async () => {
    const items = duplicateActors(['user', 'user']).map((row, index) => ({
      ...row, actorDisambiguation: index ? 'minseo.second' : 'minseo.first',
    }));
    const selected = items[1]!;
    const previous = holdActorRead();
    const current = holdActorRead();
    const readExactActor = vi.fn<NonNullable<FixtureOptions['readExactActor']>>()
      .mockReturnValueOnce(previous.promise).mockReturnValue(current.promise);
    const f = renderAudit('/admin/audit', items, { readExactActor });
    await screen.findByText(/^2건 ·/);
    await applyOne('actor', '김민서 · minseo.second');
    await waitFor(() => expect(readExactActor).toHaveBeenCalledTimes(1));
    expect(chip('actor')?.textContent).toBe('행위자 김민서 · minseo.second');
    act(() => f.changeViewer('different-admin'));
    await waitFor(() => expect(readExactActor).toHaveBeenCalledTimes(2));
    await act(async () => { previous.resolve([selected]); });
    expect(chip('actor')?.textContent).toBe(`행위자 ${selected.actor}`);
  });

  it('keeps the confirmed person target label while the exact target read is pending and after it settles', async ({ onTestFinished }) => {
    const viewport = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'row' ? 32 : 420;
    });
    onTestFinished(() => { viewport.mockRestore(); });
    const items = actorIds.map((id, index): AuditEvent => ({
      ...EVENT, id, target: {
        type: 'actor', id, scopeId: null, label: '김민서',
        disambiguation: index ? 'minseo.second' : 'minseo.first',
      },
    }));
    const selected = items[1]!;
    const read = holdActorRead();
    const f = renderAudit('/admin/audit?filter=targetType:equals:actor', items, { readExactTarget: () => read.promise });
    await screen.findByText(/^2건 ·/);
    fireEvent.click(screen.getByRole('button', { name: '대상 ID 필터' }));
    const dialog = await screen.findByRole('dialog', { name: '대상 ID' });
    fireEvent.click(within(dialog).getByRole('radio', { name: '김민서 · minseo.second' }));
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ type: 'actor', targetId: selected.target.id }));
    expect(chip('targetId')?.textContent).toBe('대상 ID 김민서 · minseo.second');
    await act(async () => { read.resolve([selected]); });
    expect(await screen.findByRole('gridcell', { name: '김민서' })).toBeTruthy();
    expect(chip('targetId')?.textContent).toBe('대상 ID 김민서 · minseo.second');
  });

  it.each(['actor', 'targetId'] as const)('distinguishes two verified people after an exact %s query and preserves the full target trace', async field => {
    usableAuditGrid();
    const targetId = actorIds[0]!;
    const selected: AuditEvent = { ...EVENT, actor: targetId, actorLabel: 'Kim', actorDisambiguation: 'one',
      target: { type: 'actor', id: targetId, label: 'Kim', disambiguation: 'two', scopeId: null } };
    const f = renderAudit('/admin/audit?filter=targetType:equals:actor', [selected], {
      readExactActor: async () => [selected], readExactTarget: async () => [selected], withDrawer: true,
    });
    await screen.findByText(/^1건 ·/);
    if (field === 'actor') await applyText(field, targetId);
    else {
      fireEvent.click(screen.getByRole('button', { name: '대상 ID 필터' }));
      const dialog = await screen.findByRole('dialog', { name: '대상 ID' });
      fireEvent.change(within(dialog).getByRole('textbox', { name: '정확한 ID' }), { target: { value: targetId } });
      apply(dialog);
    }
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ [field]: targetId, includeLabels: true }));
    expect(await screen.findByRole('gridcell', { name: 'Kim · one' })).toBeTruthy();
    const target = screen.getByRole('gridcell', { name: 'Kim · two' });
    fireEvent.doubleClick(target);
    const drawer = await screen.findByRole('dialog', { name: 'Kim · two' });
    expect(within(drawer).getByText('Kim · two').getAttribute('title')).toBe(targetId);
    expect(within(drawer).getByText('Kim · one')).toBeTruthy();
    expect(within(drawer).getByText(targetId)).toBeTruthy();
  });

  it('keeps both cells consistent for a verified self-event', async () => {
    usableAuditGrid();
    const self: AuditEvent = { ...EVENT, actor: 'opaque-external', actorLabel: 'Kim', actorIsTarget: true, actorDisambiguation: 'one',
      target: { type: 'actor', id: actorIds[0]!, label: 'Kim', disambiguation: 'one', scopeId: null } };
    const other: AuditEvent = { ...EVENT, id: 'other-row', actor: 'different-key', actorLabel: 'Kim', actorDisambiguation: 'two' };
    renderAudit('/admin/audit', [self, other]);
    expect(await screen.findAllByRole('gridcell', { name: 'Kim · one' })).toHaveLength(2);
  });

  it.each([
    ['legacy key echo', {}, '이름 확인 불가'],
    ['verified login', { actorLabelIsLogin: true } as const, 'alice'],
  ] as const)('renders the equal-key %s consistently on a non-self, non-person event', async (_case, provenance, name) => {
    usableAuditGrid();
    const f = renderAudit('/admin/audit', [{ ...EVENT, actor: 'alice', actorLabel: 'alice', ...provenance }], { withDrawer: true });
    const actor = await screen.findByRole('gridcell', { name });
    expect(within(actor).getByText(name).getAttribute('title')).toBe('alice');
    expect(screen.getByRole('link', { name: 'ETCH0101 상세' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^ETCH0101 변경 내용 보기/ }));
    const drawer = await screen.findByRole('dialog', { name: 'ETCH0101' });
    expect(within(drawer).getByText(name, { selector: 'span' })).toBeTruthy();
    expect(within(drawer).getByText('alice', { selector: 'dd' })).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('button', { name: '상세 닫기' }));

    await applyOne('actor', name);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: 'alice', includeLabels: true }));
    expect(chip('actor')?.textContent).toBe(`행위자 ${name}`);
    expect(await screen.findByRole('gridcell', { name })).toBeTruthy();
  });

  it('uses exact input for duplicates with equivalent rendered names and no visible discriminator', async () => {
    renderAudit('/admin/audit', duplicateActors(['user', 'user']).map((row, index) => ({
      ...row, actorLabel: index ? 'Kim Lee' : 'Kim  Lee',
    })));
    await screen.findByText(/^2건 ·/);
    const filter = await openField('actor');
    expect(within(filter).getByRole('textbox', { name: '정확한 ID' })).toBeTruthy();
    expect(within(filter).queryByRole('radio', { name: 'Kim Lee' })).toBeNull();
  });

  it('keeps the exact ID on a pending non-person target chip', async () => {
    const row: AuditEvent = { ...EVENT, target: { type: 'finding', id: actorIds[0]!, label: 'Prior finding', scopeId: null } };
    const read = holdActorRead();
    const f = renderAudit('/admin/audit?filter=targetType:equals:finding', [row], { readExactTarget: () => read.promise });
    await screen.findByText(/^1건 ·/);
    fireEvent.click(screen.getByRole('button', { name: '대상 ID 필터' }));
    const dialog = await screen.findByRole('dialog', { name: '대상 ID' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '정확한 ID' }), { target: { value: row.target.id } });
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)?.targetId).toBe(row.target.id));
    expect(chip('targetId')?.textContent).toBe(`대상 ID ${row.target.id}`);
    await act(async () => { read.resolve([row]); });
    expect(chip('targetId')?.textContent).toBe('대상 ID Prior finding');
  });

  it('keeps the known actor name on the chip and Add Filter preview while the exact-ID read is pending', async () => {
    const items = duplicateActors(['user', 'user']);
    const selected = items[1]!;
    const read = holdActorRead();
    const f = renderAudit('/admin/audit', items, { readExactActor: () => read.promise });
    await screen.findByText(/^2건 ·/);

    await applyText('actor', selected.actor);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: selected.actor }));
    expect(chip('actor')?.textContent).toBe('행위자 김민서');
    fireEvent.click(screen.getByRole('button', { name: '필터 추가' }));
    const picker = screen.getByRole('dialog', { name: '필터 추가' });
    expect(await pick('actor')).toBe(within(picker).getByRole('button', { name: '행위자 김민서' }));

    read.resolve([{ ...selected, actorLabel: '김민서 새 이름' }]);
    await waitFor(() => expect(chip('actor')?.textContent).toBe('행위자 김민서 새 이름'));
    expect(f.calls.at(-1)?.actor).toBe(selected.actor);
  });

  it.each(['viewer', 'Scope'] as const)('drops the prior actor name when the active %s changes', async boundary => {
    const items = duplicateActors(['user', 'user']);
    const selected = items[1]!;
    const oldRead = holdActorRead();
    const newRead = holdActorRead();
    const readExactActor = vi.fn<NonNullable<FixtureOptions['readExactActor']>>()
      .mockReturnValueOnce(oldRead.promise).mockReturnValue(newRead.promise);
    const scopes = ['MEM', 'FDRY'].map(id => ({ id, label: id, grantedRooms: 1, totalRooms: 1 }));
    const f = renderAudit('/admin/audit?scopeId=MEM', items, { readExactActor, scopes });
    await screen.findByText(/^2건 ·/);
    await applyText('actor', selected.actor);
    await waitFor(() => expect(readExactActor).toHaveBeenCalledTimes(1));
    expect(chip('actor')?.textContent).toBe('행위자 김민서');

    act(() => {
      if (boundary === 'viewer') f.changeViewer('admin-b');
      else {
        const next = new URL(window.location.href);
        next.searchParams.set('scopeId', 'FDRY');
        window.history.pushState(window.history.state, '', next);
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      }
    });
    expect(chip('actor')?.textContent).toBe(`행위자 ${selected.actor}`);
    await waitFor(() => expect(readExactActor.mock.calls.length).toBeGreaterThan(1));
    expect(readExactActor.mock.calls[0]?.[1]?.aborted).toBe(true);
    expect(readExactActor.mock.calls.at(-1)?.[0]).toBe(selected.actor);
    await act(async () => { oldRead.resolve(items); });
    expect(chip('actor')?.textContent).toBe(`행위자 ${selected.actor}`);
  });

  it('drops the retained actor name when the active exact read is refused', async () => {
    const items = duplicateActors(['user', 'user']);
    const selected = items[1]!;
    const read = holdActorRead();
    const f = renderAudit('/admin/audit', items, { readExactActor: () => read.promise });
    await screen.findByText(/^2건 ·/);
    await applyText('actor', selected.actor);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: selected.actor }));
    expect(chip('actor')?.textContent).toBe('행위자 김민서');

    await act(async () => { read.resolve(null); });
    expect(chip('actor')?.textContent).toBe(`행위자 ${selected.actor}`);
  });

  it.each(['answer', 'refusal'] as const)('ignores an aborted older actor %s after a newer exact read settles', async settlement => {
    const items = duplicateActors(['user', 'user']);
    const selected = items[1]!;
    const oldRead = holdActorRead();
    const newRead = holdActorRead();
    const pendingRead = holdActorRead();
    const readExactActor = vi.fn<NonNullable<FixtureOptions['readExactActor']>>()
      .mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise).mockReturnValue(pendingRead.promise);
    const f = renderAudit('/admin/audit', items, { readExactActor });
    await screen.findByText(/^2건 ·/);
    await applyText('actor', selected.actor);
    await waitFor(() => expect(readExactActor).toHaveBeenCalledTimes(1));
    expect(chip('actor')?.textContent).toBe('행위자 김민서');

    await applyOne('action', ACTION_KO.update);
    await waitFor(() => expect(readExactActor).toHaveBeenCalledTimes(2));
    expect(f.calls.at(-1)).toMatchObject({ actor: selected.actor, action: 'update' });
    expect(readExactActor.mock.calls[0]?.[1]?.aborted).toBe(true);
    expect(readExactActor.mock.calls[1]?.[1]?.aborted).toBe(false);

    await act(async () => { newRead.resolve([{ ...selected, actorLabel: '새 이름' }]); });
    expect(chip('actor')?.textContent).toBe('행위자 새 이름');

    // While the next read is pending, the chip exposes the retained label without a current-page option.
    fireEvent.click(screen.getByRole('button', { name: '작업 필터 지우기' }));
    await waitFor(() => expect(readExactActor).toHaveBeenCalledTimes(3));
    expect(chip('actor')?.textContent).toBe('행위자 새 이름');
    await act(async () => { oldRead.resolve(settlement === 'answer' ? [selected] : null); });
    expect(chip('actor')?.textContent).toBe('행위자 새 이름');
  });

  const unverifiedActor = 'unverified-id';
  it.each([actorIds[1]!, unverifiedActor])('Keeps raw fallback for unverified exact IDs and clears the exact filter (%s)', async selectedId => {
    const read = holdActorRead();
    const f = renderAudit('/admin/audit', duplicateActors(['user', 'user']), { readExactActor: () => read.promise });
    await screen.findByText(/^2건 ·/);

    await applyText('actor', selectedId);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: selectedId }));
    if (selectedId === unverifiedActor) expect(chip('actor')?.textContent).toBe(`행위자 ${selectedId}`);

    read.resolve([]);
    await screen.findByRole('button', { name: '필터 초기화' });
    expect(chip('actor')?.textContent).toBe(`행위자 ${selectedId}`);
    fireEvent.click(screen.getByRole('button', { name: '행위자 필터 지우기' }));
    await waitFor(() => expect(f.calls.at(-1)?.actor).toBeUndefined());
    expect(url().has('filter')).toBe(false);
    expect(chip('actor')).toBeNull();
  });

  it.each(actorIds)('selects the exact ID for colliding unnamed Audit people (%s)', async selectedId => {
    const f = renderAudit('/admin/audit?filter=targetType:equals:actor', actorIds.map(id => ({
      ...EVENT, id, target: { type: 'actor', id, scopeId: null },
    })));
    await waitFor(() => expect(f.calls[0]).toMatchObject({ type: 'actor' }));
    fireEvent.click(screen.getByRole('button', { name: '대상 ID 필터' }));
    const dialog = await screen.findByRole('dialog', { name: '대상 ID' });
    for (const id of actorIds) {
      expect(await within(dialog).findByRole('radio', { name: `이름 확인 불가 ${id}` })).toBeTruthy();
    }
    fireEvent.click(within(dialog).getByRole('radio', { name: `이름 확인 불가 ${selectedId}` }));
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ type: 'actor', targetId: selectedId }));
    expect(chip('targetId')?.textContent).toContain('이름 확인 불가');
    expect(chip('targetId')?.textContent).not.toContain(selectedId);
  });

  it('looks up a visible target by name after a type has been selected', async () => {
    const f = renderAudit('/admin/audit?filter=targetType:equals:permission_request', [{
      ...EVENT, target: { type: 'permission_request', id: 'request-a', scopeId: null, label: 'Finding 조회' },
    }]);
    await waitFor(() => expect(f.calls[0]).toMatchObject({ type: 'permission_request' }));
    fireEvent.click(screen.getByRole('button', { name: '대상 ID 필터' }));
    const dialog = await screen.findByRole('dialog', { name: '대상 ID' });
    fireEvent.click(await within(dialog).findByRole('radio', { name: 'Finding 조회' }));
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ type: 'permission_request', targetId: 'request-a' }));
  });

  it('distinguishes equal target names by their exact IDs and submits the selected target', async () => {
    const f = renderAudit('/admin/audit?filter=targetType:equals:permission_request', ['request-a', 'request-b'].map(id => ({
      ...EVENT, id, target: { type: 'permission_request', id, scopeId: null, label: 'Finding 조회' },
    })));
    await waitFor(() => expect(f.calls[0]).toMatchObject({ type: 'permission_request' }));
    fireEvent.click(screen.getByRole('button', { name: '대상 ID 필터' }));
    const dialog = await screen.findByRole('dialog', { name: '대상 ID' });
    expect(await within(dialog).findByRole('radio', { name: 'Finding 조회 · request-a' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Finding 조회 · request-b' }));
    apply(dialog);
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ type: 'permission_request', targetId: 'request-b' }));
  });

  it('offers 작업 and 출처 as single-choice (radio) lists', async () => {
    renderAudit('/admin/audit');
    const dialog = await openField('action');
    expect(within(dialog).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(dialog).getAllByRole('radio').map(r => r.closest('li')!.textContent)).toEqual(Object.values(ACTION_KO));
  });

  it('applies a 시각 range from the editor as half-open instants (from inclusive, to exclusive) and keeps one end open', async () => {
    const f = renderAudit('/admin/audit');
    await waitFor(() => expect(f.calls).toHaveLength(1));
    fireEvent.click(line().querySelector('[data-filter-add]')!);
    fireEvent.click(await pick('at'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('시작 (이상)'), { target: { value: '2026-09-26T11:00' } });
    apply(dialog);
    await waitFor(() => expect(f.calls).toHaveLength(2));
    // 11:00 in the viewer zone (Seoul, +09:00) although the process zone is New York.
    expect(f.calls[1]).toMatchObject({ fromAt: '2026-09-26T02:00:00.000Z' });
    expect(f.calls[1].toAt).toBeUndefined();
    const edit = await openField('at');
    fireEvent.change(within(edit).getByLabelText('끝 (미만)'), { target: { value: '2026-09-26T12:00' } });
    apply(edit);
    await waitFor(() => expect(f.calls).toHaveLength(3));
    expect(f.calls[2]).toMatchObject({ fromAt: '2026-09-26T02:00:00.000Z', toAt: '2026-09-26T03:00:00.000Z' });
  });

  it('대상 ID needs 대상 유형: it cannot be added before the type, and removing the type removes it', async () => {
    const f = renderAudit('/admin/audit');
    await waitFor(() => expect(f.calls).toHaveLength(1));
    fireEvent.click(line().querySelector('[data-filter-add]')!);
    expect((await pick('targetId')).getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(line().querySelector('[data-filter-add]')!);
    fireEvent.click(await pick('targetType'));
    const typeDialog = await screen.findByRole('dialog');
    fireEvent.click(within(typeDialog).getByRole('radio', { name: '설비' }));
    apply(typeDialog);
    await waitFor(() => expect(f.calls).toHaveLength(2));
    fireEvent.click(line().querySelector('[data-filter-add]')!);
    fireEvent.click(await pick('targetId'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '정확한 ID' }), { target: { value: 'ETCH0101' } });
    apply(dialog);
    await waitFor(() => expect(f.calls).toHaveLength(3));
    expect(f.calls[2]).toMatchObject({ type: 'equipment', targetId: 'ETCH0101' });
    fireEvent.click(within(chip('targetType')!).getByRole('button', { name: /지우기/ }));
    await waitFor(() => expect(f.calls).toHaveLength(4));
    expect(f.calls[3]).toEqual({ page: 1, pageSize: 25, includeLabels: true });
  });

  it('an old seconds window shows both ends to the second on the chip, under a Seoul viewer and a New York process zone', async () => {
    const f = renderAudit('/admin/audit?filter=at:between:2026-09-24T00:00:05Z~2026-09-24T00:00:10Z');
    await waitFor(() => expect(f.calls).toHaveLength(1));
    await waitFor(() => expect(chip('at')).toBeTruthy());
    expect(chip('at')!.textContent).toContain('26. 9. 24. 오전 9:00:05 ~ 26. 9. 24. 오전 9:00:10');
  });

  it('대상 ID applied without 대상 유형 stays in the editor with the reason and the typed value; nothing is queried or dropped', async () => {
    const f = renderAudit('/admin/audit');
    await waitFor(() => expect(f.calls).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '대상 ID 필터' }));
    const dialog = await screen.findByRole('dialog', { name: '대상 ID' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '정확한 ID' }), { target: { value: 'cycle_time' } });
    expect((await within(dialog).findByRole('alert')).textContent).toBe('대상 ID는 대상 유형과 함께 있어야 합니다.');
    expect((within(dialog).getByRole('button', { name: '적용' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole('textbox', { name: '정확한 ID' }) as HTMLInputElement).value).toBe('cycle_time');
    expect(f.calls).toHaveLength(1);
  });

  // The old single keys left with the alias release (#1217 follow-up): `actor=` etc. are now unregistered extras,
  // ignored exactly like any unknown key — no condition, no warning, no rewrite; the pair stays in the address.
  it.each([
    ['old actor key', 'actor', 'park.seo'],
    ['old window keys', 'fromAt', '2026-09-26T02:00:00.000Z'],
    ['never-registered key', 'zz', '1'],
  ])('%s is ignored like any unknown key', async (_name, key, value) => {
    const f = renderAudit(`/admin/audit?${key}=${value}`);
    await waitFor(() => expect(f.calls).toEqual([{ page: 1, pageSize: 25, includeLabels: true }]));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(url().get(key)).toBe(value);
  });

  it('a one-sided window link is an open range', async () => {
    const f = renderAudit(`/admin/audit?filter=at:between:${FROM}~`);
    await waitFor(() => expect(f.calls).toHaveLength(1));
    expect(f.calls[0]).toMatchObject({ fromAt: FROM, page: 1, pageSize: 25 });
    expect(f.calls[0].toAt).toBeUndefined();
  });

  it('keeps a link with seconds exact: the instant is not rounded to the minute unless the user edits it', async () => {
    const from = '2026-09-26T02:00:00.500Z';
    const f = renderAudit(`/admin/audit?filter=at:between:${from}~`);
    await waitFor(() => expect(f.calls[0]).toMatchObject({ fromAt: from }));
    await applyText('actor', 'x');
    await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ actor: 'x', fromAt: from }));
  });

  it.each([
    ['a calendar-invalid instant bound', new URLSearchParams([['filter', 'at:between:2026-02-30T00:00:00.000Z~']]), '값의 형식이 맞지 않습니다'],
    ['a target id without a type', new URLSearchParams([['filter', 'targetId:equals:EQ1']]), '대상 ID'],
    ['a malformed new-key actor', new URLSearchParams([['filter', 'actor:equals:a b']]), '행위자'],
  ])('%s in the address: a filter warning, no query, nothing repaired', (_name, params, fragment) => {
    const f = renderAudit(`/admin/audit?${params}`);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('필터 값이 올바르지 않습니다');
    expect(alert.textContent).not.toContain('정렬·페이지');
    expect(alert.textContent).toContain(fragment);
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    ['a reversed new-key window', new URLSearchParams([['filter', `at:between:${TO}~${FROM}`]]), '시각'],
    ['a malformed new-key type', new URLSearchParams([['filter', 'targetType:equals:9bogus']]), '대상 유형'],
    ['a malformed new-key actor', new URLSearchParams([['filter', 'actor:equals:a b']]), '행위자'],
    ['a malformed new-key target id', new URLSearchParams([['filter', 'targetType:equals:voc'], ['filter', 'targetId:equals:a?b']]), '대상 ID'],
    ['an unknown new-key action', new URLSearchParams([['filter', 'action:in:purge']]), '작업'],
    ['an unknown new-key source', new URLSearchParams([['filter', 'source:in:cron']]), '출처'],
  ])('%s: a filter warning with the offending field, no port query, and the reset recovers', async (_name, params, fragment) => {
    const f = renderAudit(`/admin/audit?${params}`);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('필터 값이 올바르지 않습니다');
    expect(alert.textContent).toContain(fragment);
    expect(f.calls).toHaveLength(0);
    fireEvent.click(within(alert).getByRole('button', { name: '초기화' }));
    await waitFor(() => expect(f.calls).toHaveLength(1));
    expect(f.calls[0]).toEqual({ page: 1, pageSize: 25, includeLabels: true });
  });

  it('a seconds bound is entered and kept to the second in the viewer zone', async () => {
    const f = renderAudit('/admin/audit');
    const dialog = await openAt(f);
    expect(within(dialog).getByLabelText('시작 (이상)').getAttribute('step')).toBe('1');
    setBound(dialog, '시작 (이상)', '2026-09-26T11:10:35');
    apply(dialog);
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]).toMatchObject({ fromAt: '2026-09-26T02:10:35.000Z' });
    // Reopened, the field shows the seconds; editing only the seconds changes only the seconds.
    const edit = await openField('at');
    expect(fieldValue(within(edit).getByLabelText('시작 (이상)'))).toBe('2026-09-26T11:10:35');
    setBound(edit, '시작 (이상)', '2026-09-26T11:10:36');
    apply(edit);
    await waitFor(() => expect(f.calls).toHaveLength(3));
    expect(f.calls[2]).toMatchObject({ fromAt: '2026-09-26T02:10:36.000Z' });
  });

  it('a row-time round trip: a stored instant shows as the viewer-zone field and returns to the same instant', async () => {
    const from = '2026-09-26T02:10:35.000Z';
    const f = renderAudit(`/admin/audit?filter=at:between:${from}~`);
    await waitFor(() => expect(f.calls).toHaveLength(1));
    const dialog = await openField('at');
    const input = within(dialog).getByLabelText('시작 (이상)');
    expect(fieldValue(input)).toBe('2026-09-26T11:10:35');
    setBound(dialog, '끝 (미만)', '2026-09-26T12:00:00');
    apply(dialog);
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]).toMatchObject({ fromAt: from, toAt: '2026-09-26T03:00:00.000Z' });
  });

  it('a changed viewer zone re-reads the same instants as that zone\'s wall clock', async () => {
    viewerTz.value = 'America/New_York';
    const from = '2026-09-26T02:10:35.000Z';
    const f = renderAudit(`/admin/audit?filter=at:between:${from}~`);
    await waitFor(() => expect(f.calls).toHaveLength(1));
    const dialog = await openField('at');
    expect(fieldValue(within(dialog).getByLabelText('시작 (이상)'))).toBe('2026-09-25T22:10:35');
  });

  it.each([
    ['a spring gap', '2026-03-08T02:30:00', /없는 시각/],
    ['an autumn fold', '2026-11-01T01:30:00', /두 번 있는 시각/],
  ])('New York %s is refused inline in the editor, never moved', async (_name, text, message) => {
    viewerTz.value = 'America/New_York';
    const f = renderAudit('/admin/audit');
    const dialog = await openAt(f);
    setBound(dialog, '시작 (이상)', text);
    expect(within(dialog).getByRole('alert').textContent).toMatch(message);
    expect((within(dialog).getByRole('button', { name: '적용' }) as HTMLButtonElement).disabled).toBe(true);
    setBound(dialog, '시작 (이상)', '2026-03-08T03:30:00');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    apply(dialog);
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]).toMatchObject({ fromAt: '2026-03-08T07:30:00.000Z' });
  });

  it('the editor blocks a reversed or equal window and a malformed token with a reason, Apply disabled', async () => {
    const f = renderAudit('/admin/audit');
    const dialog = await openAt(f);
    setBound(dialog, '시작 (이상)', '2026-09-26T12:00:00');
    setBound(dialog, '끝 (미만)', '2026-09-26T11:00:00');
    expect(within(dialog).getByRole('alert').textContent).toContain('시작은 끝보다 앞이어야 합니다');
    expect((within(dialog).getByRole('button', { name: '적용' }) as HTMLButtonElement).disabled).toBe(true);
    setBound(dialog, '끝 (미만)', '2026-09-26T12:00:00');
    expect((within(dialog).getByRole('button', { name: '적용' }) as HTMLButtonElement).disabled).toBe(true);
    setBound(dialog, '끝 (미만)', '2026-09-26T12:00:01');
    expect((within(dialog).getByRole('button', { name: '적용' }) as HTMLButtonElement).disabled).toBe(false);
    expect(f.calls).toHaveLength(1);
  });

  it('the editor blocks a malformed token with a reason, Apply disabled', async () => {
    const f = renderAudit('/admin/audit');
    await waitFor(() => expect(f.calls).toHaveLength(1));
    const actor = await openField('actor');
    fireEvent.change(within(actor).getByRole('textbox', { name: '정확한 ID' }), { target: { value: 'a b' } });
    expect(within(actor).getByRole('alert').textContent).toContain('80자');
    expect((within(actor).getByRole('button', { name: '적용' }) as HTMLButtonElement).disabled).toBe(true);
    expect(f.calls).toHaveLength(1);
  });

  it('filter warning reset (recoverKeys) clears the filter key only and keeps the sort', () => {
    renderAudit('/admin/audit?filter=targetType:equals:9bogus&filter=actor:equals:ok&sort=actor:desc');
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '초기화' }));
    expect(url().has('filter')).toBe(false);
    expect(url().get('sort')).toBe('actor:desc');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('sort only: the sort/page title, the reset drops sort and keeps the conditions', async () => {
    renderAudit('/admin/audit?filter=actor:equals:park&sort=bogus');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('정렬·페이지 값이 올바르지 않습니다');
    fireEvent.click(within(alert).getByRole('button', { name: '초기화' }));
    expect(url().has('sort')).toBe(false);
    await waitFor(() => expect(chip('actor')).toBeTruthy());
  });

  it('a bad filter and a bad sort together: the combined title, one reset clears both', () => {
    renderAudit('/admin/audit?filter=targetType:equals:9bogus&sort=bogus');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('정렬·페이지·필터 값이 올바르지 않습니다');
    fireEvent.click(within(alert).getByRole('button', { name: '초기화' }));
    expect(url().has('type')).toBe(false);
    expect(url().has('sort')).toBe(false);
  });

  it('a well-formed unknown type is queried as written', async () => {
    const f = renderAudit('/admin/audit?filter=targetType:equals:Future.Type:v2&filter=targetId:equals:abc');
    await waitFor(() => expect(f.calls[0]).toMatchObject({ type: 'Future.Type:v2', targetId: 'abc' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a malformed type alerts and never issues an All query', () => {
    const f = renderAudit('/admin/audit?filter=targetType:equals:bad type');
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(f.calls).toHaveLength(0);
  });

  // #302 C-07: 출처·대상 유형은 표시 라벨로, URL과 adapter 인자는 원문 값으로 유지한다.
  it('shows source and target type as display labels while URL and adapter keep the raw values', async () => {
    // jsdom zero layout empties the virtual range; the #160-block fixed metrics let the row render.
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    try {
      const f = renderAudit('/admin/audit?filter=targetType:equals:equipment&filter=source:in:user', [EVENT]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      // Rows arrive after the table mounts (loading state); wait for them before reading cells synchronously.
      await within(table).findByText('ETCH0101');
      expect(within(table).getByText('ETCH0101')).toBeTruthy();
      // Source and target-type cells render the labels, not the wire values.
      expect(within(table).getByText('사용자')).toBeTruthy();
      expect(within(table).getByText('설비')).toBeTruthy();
      // The column header joins the page language.
      expect(within(table).getByRole('columnheader', { name: '대상 ID' })).toBeTruthy();
      expect(within(table).queryByText('equipment')).toBeNull();
      // The adapter call keeps the raw filter values; the hidden filter key leaves the address.
      expect(f.calls[0]).toMatchObject({ type: 'equipment', source: 'user' });
      await waitFor(() => expect(new URLSearchParams(window.location.search).has('filter')).toBe(false));
    } finally {
      if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
      if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
    }
  });

  function withRowLayout() {
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    return () => {
      if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
      if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
    };
  }

  // #399 UX-1: 삭제한 주석 문구가 reason에 남으므로 감사 표에서 읽을 수 있어야 한다(길면 말줄임, 전문은 title).
  it('shows display labels and contextual verbs with source values folded', async () => {
    const restore = withRowLayout();
    try {
      renderAudit('/admin/audit', [{
        ...EVENT, action: 'create', actorLabel: '김민서',
        target: { type: 'permission_request', id: 'request-a', scopeId: null, label: 'Finding 조회' },
        changes: { capability: [null, 'finding.read'] },
      }]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      expect(await within(table).findByText('김민서')).toBeTruthy();
      expect(within(table).getByText('Finding 조회')).toBeTruthy();
      expect(within(table).getByText('제출')).toBeTruthy();
      expect(within(table).getByText('2026-09-26 11:10')).toBeTruthy();
      const disclosure = within(table).getByRole('button', { name: '원본' });
      expect(disclosure.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText(/finding\.read/)).toBeNull();
      fireEvent.click(disclosure);
      const original = await screen.findByRole('dialog', { name: '원본' });
      expect(original.textContent).toContain('finding.read');
      expect(original.textContent).toContain('request-a');
    } finally { restore(); }
  });

  it('shows the recorded reason in its own column and a muted dash when empty', async () => {
    const restore = withRowLayout();
    try {
      const reason = '삭제된 주석 문구가 아주 길어서 셀 폭을 넘는 경우에도 전문을 title로 읽을 수 있어야 한다';
      renderAudit('/admin/audit', [{ ...EVENT, reason }, { ...EVENT, id: 'a2', changes: undefined, target: { ...EVENT.target, id: 'ETCH0102', label: 'ETCH0102' } }]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      // Rows arrive after the table mounts (loading state); wait for them before reading cells synchronously.
      await within(table).findByText('ETCH0101');
      const headers = within(table).getAllByRole('columnheader');
      const index = headers.findIndex(h => h.textContent?.includes('사유'));
      expect(index).toBeGreaterThan(-1);
      expect(headers.at(-1)?.textContent).toContain('동작');
      const cellOf = (id: string) => within(within(table).getByText(id).closest('[role="row"]') as HTMLElement).getAllByRole('gridcell')[index];
      const reasonText = within(cellOf('ETCH0101')).getByText(reason);
      expect(reasonText.classList.contains('truncate')).toBe(true);
      expect(reasonText.hasAttribute('title')).toBe(false);
      const emptyCell = cellOf('ETCH0102');
      expect(emptyCell.textContent).toBe('—');
      expect(emptyCell.classList.contains('text-text-muted')).toBe(true);
      expect(emptyCell.classList.contains('not-italic')).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: '컬럼' }));
      expect(await screen.findByRole('checkbox', { name: /사유/ })).toBeTruthy();
    } finally { restore(); }
  });

  // #1690: scopes remain available when the source values are opened.
  it('names the first changed field and keeps token scopes in source values', async () => {
    const restore = withRowLayout();
    try {
      const token = (id: string, changes: AuditEvent['changes']): AuditEvent => ({ ...EVENT, id, target: { type: 'api_token', id: `tok-${id}`, scopeId: null, label: `Token ${id}` }, changes });
      renderAudit('/admin/audit', [
        token('t1', { scopes: [null, 'workspace.read, voc.read'] }),
        token('t2', { scopes: ['workspace.read', null] }),
        token('t3', undefined),
        { ...EVENT, id: 'e1', target: { ...EVENT.target, id: 'ETCH0103', label: 'ETCH0103' }, changes: { scopes: [null, 'x'], status: ['a', 'b'] } },
      ]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      await within(table).findByText('Token t1');
      const index = within(table).getAllByRole('columnheader').findIndex(h => h.textContent?.includes('변경 필드'));
      expect(index).toBeGreaterThan(-1);
      const cellOf = (id: string) => within(within(table).getByText(id).closest('[role="row"]') as HTMLElement).getAllByRole('gridcell')[index]!.textContent;
      expect(cellOf('Token t1')).toBe('권한');
      expect(cellOf('Token t2')).toBe('권한');
      expect(cellOf('Token t3')).toBe('—');
      expect(cellOf('ETCH0103')).toBe('권한 외 1');
      expect(screen.queryByText(/voc\.read/)).toBeNull();
      const row = within(table).getByText('Token t1').closest('[role="row"]') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: '원본' }));
      expect((await screen.findByRole('dialog', { name: '원본' })).textContent).toContain('workspace.read, voc.read');
    } finally { restore(); }
  });

  it('shows shortId with full title for unnamed targets in 대상 ID and row action while keeping named targets and filter choices (#4035 item 12)', async () => {
    const restore = withRowLayout();
    const [idA, idB, idNamed] = ['14730000-0000-4000-8000-000000000001', '24730000-0000-4000-8000-000000000002', '34730000-0000-4000-8000-000000000003'];
    try {
      const f = renderAudit('/admin/audit?filter=targetType:equals:equipment', [
        { ...EVENT, id: 'u1', target: { type: 'equipment', id: idA, scopeId: 'MEM' } },
        { ...EVENT, id: 'u2', target: { type: 'equipment', id: idB, scopeId: 'MEM' } },
        { ...EVENT, id: 'n1', target: { type: 'equipment', id: idNamed, scopeId: 'MEM', label: 'ETCH0101' } },
      ]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      expect((await within(table).findByText('14730000…')).getAttribute('title')).toBe(idA);
      expect(within(table).getByText('24730000…').getAttribute('title')).toBe(idB);
      expect(within(table).getAllByText('설비')).toHaveLength(3);
      for (const name of ['14730000… 상세', '24730000… 상세', 'ETCH0101 상세']) expect(within(table).getByRole('link', { name })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '대상 ID 필터' }));
      const dialog = await screen.findByRole('dialog', { name: '대상 ID' });
      fireEvent.click(await within(dialog).findByRole('radio', { name: 'ETCH0101' }));
      apply(dialog);
      await waitFor(() => expect(f.calls.at(-1)).toMatchObject({ type: 'equipment', targetId: idNamed }));
    } finally { restore(); }
  });

  it('shows full IDs for unnamed UUID targets sharing the first eight characters while keeping distinct prefixes short (#4035 C6)', async () => {
    const restore = withRowLayout();
    const [idA, idB, idUnique] = [
      '14730000-0000-4000-8000-000000000001',
      '14730000-0000-4000-8000-000000000002',
      '24730000-0000-4000-8000-000000000009',
    ];
    try {
      renderAudit('/admin/audit', [
        { ...EVENT, id: 'c1', target: { type: 'equipment', id: idA, scopeId: 'MEM' } },
        { ...EVENT, id: 'c2', target: { type: 'equipment', id: idB, scopeId: 'MEM' } },
        { ...EVENT, id: 'c3', target: { type: 'equipment', id: idUnique, scopeId: 'MEM' } },
      ]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      expect((await within(table).findByText(idA)).getAttribute('title')).toBe(idA);
      expect(within(table).getByText(idB).getAttribute('title')).toBe(idB);
      expect(within(table).getByText('24730000…').getAttribute('title')).toBe(idUnique);
      expect(within(table).queryByText('14730000…0001')).toBeNull();
      expect(within(table).queryByText('14730000…0002')).toBeNull();
      expect(within(table).getByRole('link', { name: `${idA} 상세` }).getAttribute('href')).toContain(idA);
      expect(within(table).getByRole('link', { name: `${idB} 상세` }).getAttribute('href')).toContain(idB);
      expect(within(table).getByRole('link', { name: '24730000… 상세' }).getAttribute('href')).toContain(idUnique);
    } finally { restore(); }
  });

  it('falls back to full UUID when colliding unnamed targets share both first eight and last four characters, and keeps duplicate rows of one ID short (#4035 C6)', async () => {
    const restore = withRowLayout();
    const [idMidA, idMidB, idSame] = [
      '14730000-1111-4000-8000-000000000001',
      '14730000-2222-4000-8000-000000000001',
      '94730000-0000-4000-8000-000000000009',
    ];
    try {
      renderAudit('/admin/audit', [
        { ...EVENT, id: 'm1', target: { type: 'equipment', id: idMidA, scopeId: 'MEM' } },
        { ...EVENT, id: 'm2', target: { type: 'equipment', id: idMidB, scopeId: 'MEM' } },
        { ...EVENT, id: 's1', target: { type: 'equipment', id: idSame, scopeId: 'MEM' } },
        { ...EVENT, id: 's2', target: { type: 'equipment', id: idSame, scopeId: 'MEM' } },
      ]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      expect((await within(table).findByText(idMidA)).getAttribute('title')).toBe(idMidA);
      expect(within(table).getByText(idMidB).getAttribute('title')).toBe(idMidB);
      expect(within(table).getAllByText('94730000…')).toHaveLength(2);
      expect(within(table).getByRole('link', { name: `${idMidA} 상세` }).getAttribute('href')).toContain(idMidA);
      expect(within(table).getByRole('link', { name: `${idMidB} 상세` }).getAttribute('href')).toContain(idMidB);
    } finally { restore(); }
  });

  it('resolves unnamed target label collisions across mixed UUID and opaque IDs on the whole page (#4035 C6)', async () => {
    const restore = withRowLayout();
    const [uuidA, uuidB, opaqueSuffixed, uuidSingle, opaquePrefix, opaqueSingleSuffixed] = [
      '14730000-0000-4000-8000-000000000001',
      '14730000-0000-4000-8000-000000000002',
      '14730000…0001',
      '24730000-0000-4000-8000-000000000009',
      '24730000…',
      '24730000…0009',
    ];
    try {
      renderAudit('/admin/audit', [
        { ...EVENT, id: 'x1', target: { type: 'equipment', id: uuidA, scopeId: 'MEM' } },
        { ...EVENT, id: 'x2', target: { type: 'equipment', id: uuidB, scopeId: 'MEM' } },
        { ...EVENT, id: 'x3', target: { type: 'equipment', id: opaqueSuffixed, scopeId: 'MEM' } },
        { ...EVENT, id: 'x4', target: { type: 'equipment', id: uuidSingle, scopeId: 'MEM' } },
        { ...EVENT, id: 'x5', target: { type: 'equipment', id: opaquePrefix, scopeId: 'MEM' } },
        { ...EVENT, id: 'x6', target: { type: 'equipment', id: opaqueSingleSuffixed, scopeId: 'MEM' } },
      ]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      const expected: Array<[string, string]> = [
        [uuidA, uuidA],
        [uuidB, uuidB],
        [opaqueSuffixed, opaqueSuffixed],
        [uuidSingle, uuidSingle],
        [opaquePrefix, opaquePrefix],
        [opaqueSingleSuffixed, opaqueSingleSuffixed],
      ];
      await waitFor(() => expect(within(table).getAllByRole('link')).toHaveLength(expected.length));
      const cellTexts = expected.map(([id]) => within(table).getByTitle(id).textContent ?? '');
      const links = within(table).getAllByRole('link');
      const linkNames = links.map(link => link.getAttribute('aria-label') ?? link.textContent ?? '');
      expect(new Set(cellTexts).size).toBe(expected.length);
      expect(new Set(linkNames).size).toBe(expected.length);
      expect(cellTexts).toEqual(expected.map(([, display]) => display));
      expect(linkNames).toEqual(expected.map(([, display]) => `${display} 상세`));
      for (const [id, display] of expected) {
        expect(within(table).getByRole('link', { name: `${display} 상세` }).getAttribute('href')).toContain(encodeURIComponent(id));
      }
    } finally { restore(); }
  });

  it('normalizes whitespace when checking unnamed target collisions so padded opaque IDs and UUIDs keep distinct cell text, accessible link names and destinations (#4035 C6)', async () => {
    const restore = withRowLayout();
    const [
      uuidSharedA,
      uuidSharedB,
      uuidSharedC,
      opaquePaddedSuffix,
      uuidPaddedPrefixA,
      opaquePaddedPrefixA,
      uuidPaddedPrefixB,
      opaquePaddedPrefixB,
      uuidRepeated,
    ] = [
      '14730000-1111-4000-8000-000000000001',
      '14730000-2222-4000-8000-000000000001',
      '14730000-3333-4000-8000-000000000002',
      '14730000…0002 ',
      '34730000-0000-4000-8000-000000000003',
      '34730000… ',
      '44730000-0000-4000-8000-000000000004',
      ' 44730000…\t',
      '54730000-0000-4000-8000-000000000005',
    ];
    try {
      renderAudit('/admin/audit', [
        { ...EVENT, id: 'p1', target: { type: 'equipment', id: uuidSharedA, scopeId: 'MEM' } },
        { ...EVENT, id: 'p2', target: { type: 'equipment', id: uuidSharedB, scopeId: 'MEM' } },
        { ...EVENT, id: 'p3', target: { type: 'equipment', id: uuidSharedC, scopeId: 'MEM' } },
        { ...EVENT, id: 'p4', target: { type: 'equipment', id: opaquePaddedSuffix, scopeId: 'MEM' } },
        { ...EVENT, id: 'p5', target: { type: 'equipment', id: uuidPaddedPrefixA, scopeId: 'MEM' } },
        { ...EVENT, id: 'p6', target: { type: 'equipment', id: opaquePaddedPrefixA, scopeId: 'MEM' } },
        { ...EVENT, id: 'p7', target: { type: 'equipment', id: uuidPaddedPrefixB, scopeId: 'MEM' } },
        { ...EVENT, id: 'p8', target: { type: 'equipment', id: opaquePaddedPrefixB, scopeId: 'MEM' } },
        { ...EVENT, id: 'p9', target: { type: 'equipment', id: uuidRepeated, scopeId: 'MEM' } },
        { ...EVENT, id: 'p10', target: { type: 'equipment', id: uuidRepeated, scopeId: 'MEM' } },
      ]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      const distinctExpected: Array<{ id: string; rawText: string; accessibleLabel: string }> = [
        { id: uuidSharedA, rawText: uuidSharedA, accessibleLabel: uuidSharedA },
        { id: uuidSharedB, rawText: uuidSharedB, accessibleLabel: uuidSharedB },
        { id: uuidSharedC, rawText: uuidSharedC, accessibleLabel: uuidSharedC },
        { id: opaquePaddedSuffix, rawText: opaquePaddedSuffix, accessibleLabel: '14730000…0002' },
        { id: uuidPaddedPrefixA, rawText: uuidPaddedPrefixA, accessibleLabel: uuidPaddedPrefixA },
        { id: opaquePaddedPrefixA, rawText: opaquePaddedPrefixA, accessibleLabel: '34730000…' },
        { id: uuidPaddedPrefixB, rawText: uuidPaddedPrefixB, accessibleLabel: uuidPaddedPrefixB },
        { id: opaquePaddedPrefixB, rawText: opaquePaddedPrefixB, accessibleLabel: '44730000…' },
      ];
      await waitFor(() => expect(within(table).getAllByRole('link')).toHaveLength(distinctExpected.length + 2));

      const normalizedCellTexts = distinctExpected.map(({ id, rawText }) => {
        const cell = within(table).getByTitle(id, { normalizer: value => value });
        expect(cell.textContent).toBe(rawText);
        return (cell.textContent ?? '').trim().replace(/\s+/g, ' ');
      });
      expect(new Set(normalizedCellTexts).size).toBe(distinctExpected.length);
      expect(normalizedCellTexts).toEqual(distinctExpected.map(entry => entry.accessibleLabel));

      const destinationPaths = distinctExpected.map(({ accessibleLabel }) => {
        const link = within(table).getByRole('link', { name: `${accessibleLabel} 상세` });
        return new URL(link.getAttribute('href') ?? '', 'http://localhost').pathname;
      });
      expect(new Set(destinationPaths).size).toBe(distinctExpected.length);
      expect(destinationPaths).toEqual(distinctExpected.map(({ id }) => `/operations/equipment-detail/${encodeURIComponent(id)}`));

      const repeatedCells = within(table).getAllByTitle(uuidRepeated, { normalizer: value => value });
      expect(repeatedCells).toHaveLength(2);
      expect(repeatedCells.map(cell => cell.textContent)).toEqual(['54730000…', '54730000…']);
      const repeatedLinks = within(table).getAllByRole('link', { name: '54730000… 상세' });
      expect(repeatedLinks).toHaveLength(2);
      for (const link of repeatedLinks) {
        expect(new URL(link.getAttribute('href') ?? '', 'http://localhost').pathname).toBe(`/operations/equipment-detail/${uuidRepeated}`);
      }
    } finally { restore(); }
  });

  // W-302 FIX1: 알 수 없는 대상 유형은 공통 라벨로 보인다. `constructor`·`toString`·`__proto__` 같은 상속 키도
  // 빈 셀이 되지 않는다(원래 Object.prototype의 속성을 찾아 label이 undefined였다).
  it('labels an unknown target type even if it matches an inherited key', async () => {
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    try {
      renderAudit('/admin/audit', [{ ...EVENT, id: 'a2', target: { type: 'constructor', id: 'X-1', scopeId: null } }]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      // Rows arrive after the table mounts (loading state); wait for them before reading cells synchronously.
      expect(await within(table).findAllByText('알 수 없는 유형')).toHaveLength(1);
      expect(within(table).getByText('X-1').getAttribute('title')).toBe('X-1');

    } finally {
      if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
      if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
    }
  });

  // W-302 FIX1: 알 수 없는 대상 유형은 공통 라벨로 보인다. `constructor`·`toString`·`__proto__` 같은 상속 키도
  // 빈 셀이 되지 않는다(원래 Object.prototype의 속성을 찾아 label이 undefined였다).
  it('labels an unknown target type even if it matches an inherited key', async () => {
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    try {
      renderAudit('/admin/audit', [{ ...EVENT, id: 'a2', target: { type: 'constructor', id: 'X-1', scopeId: null } }]);
      const table = await screen.findByRole('grid', { name: '변경 감사 목록' });
      // Rows arrive after the table mounts (loading state); wait for them before reading cells synchronously.
      expect(await within(table).findAllByText('알 수 없는 유형')).toHaveLength(1);
      expect(within(table).getByText('X-1').getAttribute('title')).toBe('X-1');

    } finally {
      if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
      if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
    }
  });

  it('#1159 UX-4 states the sort and room rule without calling the events synthetic, ko and en', async () => {
    // 1217c: the description sits in the ⓘ tooltip of the table toolbar, opened by focus.
    renderAudit('/admin/audit');
    fireEvent.focus(await screen.findByRole('button', { name: '설명' }));
    expect((await screen.findByRole('tooltip')).textContent).toBe('기본 정렬은 최신순이며 room 필터를 적용하지 않습니다.');
    expect(document.body.textContent).not.toMatch(/합성/);
    cleanup();
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    renderAudit('/admin/audit');
    fireEvent.focus(await screen.findByRole('button', { name: 'Description' }));
    expect((await screen.findByRole('tooltip')).textContent).toBe('Default sort is newest first; no room filter is applied.');
    expect(document.body.textContent).not.toMatch(/Synthetic/i);
  });
});

describe('AuditTrail out-of-range page (#314)', () => {
  it('replaces page with the last page, keeps the sort, and does not push history', async () => {
    const items = Array.from({ length: 26 }, (_, i) => ({ ...EVENT, id: `a${i}` }));
    const start = window.history.length;
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    const f = renderAudit('/admin/audit?sort=actor:desc&page=9', items);
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('page')).toBe('2'));
    expect(new URLSearchParams(window.location.search).get('sort')).toBe('actor:desc');
    expect(window.history.length).toBe(start);
    expect(push).not.toHaveBeenCalled();
    expect(replace.mock.calls.some(call => String(call[2]).includes('page=2'))).toBe(true);
    // The URL is replaced before the table refetches page 2, so wait for the fetch too (CI flake, slice 14).
    await waitFor(() => expect(f.calls.map(call => call.page)).toEqual([9, 2]));
    expect(f.calls.every(call => call.sort?.field === 'actor' && call.sort.desc === true)).toBe(true);
  });
});

const equipmentAxes = [
  { id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false },
  { id: 'team', label: { ko: '분임조', en: 'Team' }, membershipHistory: false },
  { id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false },
  { id: 'model', label: { ko: 'Model', en: 'Model' }, membershipHistory: false, dependsOn: 'maker' },
];
