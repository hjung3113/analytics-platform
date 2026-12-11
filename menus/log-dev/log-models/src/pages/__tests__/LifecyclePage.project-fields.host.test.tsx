// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, spaceId, type ApiResponse, type MenuAction } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { PROJECT_MANAGE, type Model } from '../../endpoints';
import { manifests } from '../../index';
import LifecyclePage from '../LifecyclePage';

const modelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const model: Model = {
  id: modelId, code: 'MODEL-A', name: '개발 모델', vendorName: '설비사', vendorId: modelId, processes: [],
  updatedAt: '2026-11-07T00:00:00Z', validation: 'none', pendingRequests: 0, gateDecision: null, project: null,
};
const registry = createRegistry({
  permissions: [PROJECT_MANAGE],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '개발 모델 관리', en: 'Model development' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});

function DetailHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const softwareId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const label = 'SW 버전';
const chosen = '제어 SW (v3.2)';

async function openForm({ fieldErrors = [] }: { fieldErrors?: { path: string[]; code: string }[] } = {}) {
  const restoreGeometry = stubCompactTableGeometry(900);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const actions: MenuAction[] = [];
  const softwareQueries: unknown[] = [];
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'engineer', name: '한지우' } });
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async query => {
      let data: unknown = null;
      if (query.endpoint === 'logLifecycle.models') data = { rows: [model], total: 1 };
      if (query.endpoint === 'logKnowledge.softwareVersions') {
        softwareQueries.push(query.params);
        data = { rows: [{ id: softwareId, modelId, name: '제어 SW', versionLabel: 'v3.2' }], total: 1 };
      }
      return { outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' } as ApiResponse<never>;
    },
    menuAction: async request => {
      actions.push(request);
      return { outcome: fieldErrors.length ? 'invalid' : 'ok', data: {}, fieldErrors, correlationId: 'fixture', version: '1', replayed: false };
    },
  });
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  try {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={createFakeSavedViewStore()}><DetailPanelSlotProvider>
      <LifecyclePage params={{}} /><DetailHost />
    </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '개발 건 만들기' }));
    const date = await screen.findByLabelText('목표일');
    const form = within(date.closest('form')!);
    return { actions, date, form, softwareQueries };
  } finally {
    restoreGeometry();
  }
}

function submitRegistration(form: ReturnType<typeof within>) {
  fireEvent.click(form.getByRole('button', { name: '다음' }));
  fireEvent.click(form.getByRole('button', { name: '로그 없이 등록' }));
  fireEvent.click(form.getByRole('button', { name: '등록' }));
}

it('names what the SW box picks in its empty state', async () => {
  const { form } = await openForm();
  expect(form.getByRole('combobox', { name: label })).toHaveTextContent('SW 버전 선택');
});

it.each([false, true])('submits the SW id only when a choice is kept (clear=%s)', async clear => {
  const { actions, form, softwareQueries } = await openForm();
  const sw = form.getByRole('combobox', { name: label });
  expect(sw).not.toHaveAttribute('aria-required', 'true');
  fireEvent.click(sw);
  fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value: '제어' } });
  fireEvent.click(await screen.findByRole('option', { name: chosen }));
  expect(softwareQueries).toEqual([expect.objectContaining({
    q: '제어', filters: [{ id: 'modelId', op: 'in', value: [modelId] }],
  })]);
  expect(sw).toHaveAccessibleDescription(chosen);
  expect(document.body.textContent).not.toContain(softwareId);
  if (clear) fireEvent.click(form.getByRole('button', { name: '제어 SW 선택 해제' }));
  submitRegistration(form);
  await waitFor(() => expect(actions).toHaveLength(1));
  expect(actions[0]).toMatchObject({ action: 'logLifecycle.projectCreate', input: { modelId, softwareId: clear ? null : softwareId } });
});

it.each([
  ['+1일', '2026-12-01'],
  ['+7일', '2026-12-07'],
  ['+30일', '2026-12-30'],
])('uses the %s quick chip and submits a date-only value', async (chip, expected) => {
  vi.setSystemTime(new Date(2026, 10, 30, 12));
  try {
    const { actions, date, form } = await openForm();
    expect(date).toHaveAttribute('placeholder', 'YYYY-MM-DD');
    const open = form.getByRole('button', { name: '달력 열기' });
    fireEvent.click(open);
    expect(screen.getByRole('table', { name: /2026년 11월/ })).toBeVisible();
    expect(form.getByRole('button', { name: chip })).toBeVisible();
    fireEvent.keyDown(screen.getByRole('button', { name: '2026년 11월 30일' }), { key: 'Escape' });
    expect(open).toHaveFocus();
    fireEvent.click(form.getByRole('button', { name: chip }));
    expect(date).toHaveValue(expected);
    submitRegistration(form);
    await waitFor(() => expect(actions).toHaveLength(1));
    expect(actions[0]?.input).toMatchObject({ targetDate: expected });
  } finally {
    vi.useRealTimers();
  }
});

it('links an invalid date to its message and blocks submission', async () => {
  const { actions, date, form } = await openForm();
  fireEvent.change(date, { target: { value: '2026-02-30' } });
  fireEvent.click(form.getByRole('button', { name: '다음' }));
  expect(date).toHaveAttribute('aria-invalid', 'true');
  expect(date).toHaveAccessibleDescription(/YYYY-MM-DD/);
  expect(date).toHaveFocus();
  expect(actions).toHaveLength(0);
});

it('links a server date error to the field and clears it after a correction', async () => {
  const { actions, date, form } = await openForm({ fieldErrors: [{ path: ['targetDate'], code: 'malformed' }] });
  fireEvent.change(date, { target: { value: '2026-12-01' } });
  submitRegistration(form);
  await waitFor(() => expect(actions).toHaveLength(1));
  expect(date).toHaveAttribute('aria-invalid', 'true');
  expect(date).toHaveAccessibleDescription('형식을 확인해 주세요.');
  expect(date).toHaveFocus();
  fireEvent.change(date, { target: { value: '2026-12-02' } });
  expect(date).not.toHaveAttribute('aria-invalid');
});
