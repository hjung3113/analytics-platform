// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { groupId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectSoftwarePicker } from '../ProjectSoftwarePicker';

const firstModel = '00000003-0000-4000-8000-000000000008';
const secondModel = '00000003-0000-4000-8000-000000000009';
const firstVersion = '00000004-0000-4000-8000-00000000000f';
const secondVersion = '00000004-0000-4000-8000-000000000010';
const space = testSpace();
const menu = testMenu();
const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('asks the user to shorten an over-length query and searches when it reaches the catalog limit', async () => {
  vi.useFakeTimers();
  const session = testSession(['platform:view']);
  const menuQuery = vi.fn(async ({ params }: { params: unknown }) => {
    const { q } = params as { q: string };
    const refused = q.length > 200;
    return { outcome: refused ? 'error' as const : 'ok' as const, data: refused ? null : { total: 0, rows: [] },
      assessments: [], trust: null, correlationId: 'test' };
  });
  const adapter = testAdapter({ session: () => session, menuQuery });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
    <ProjectSoftwarePicker modelId={firstModel} id="software" label="SW 버전" value={null} onChange={vi.fn()} disabled={false} error={undefined} />
  </PlatformProvider></I18nProvider>);

  fireEvent.click(screen.getByRole('combobox', { name: 'SW 버전' }));
  const input = screen.getByRole('textbox', { name: 'SW 버전' });
  const atLimit = 'a'.repeat(200);
  fireEvent.change(input, { target: { value: atLimit + 'b' } });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('검색어를 200자 이하로 줄여 주세요.');
  expect(menuQuery).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: ` ${atLimit} ` } });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(menuQuery).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ params: expect.objectContaining({ q: atLimit }) }), expect.anything());
  expect(screen.getByRole('status')).toHaveTextContent('검색 결과가 없습니다.');
});

it.each(['field', 'model'] as const)('keeps completed results scoped to the model after a %s change', async change => {
  vi.useFakeTimers();
  const session = testSession(['platform:view']);
  const menuQuery = vi.fn(async ({ params }: { params: unknown }) => {
    const [{ value: [modelId] }] = (params as { filters: [{ value: [string] }] }).filters;
    const first = modelId === firstModel;
    return { outcome: 'ok' as const, data: { total: 1, rows: [{ id: first ? firstVersion : secondVersion, modelId, name: first ? 'Alpha' : 'Beta', versionLabel: 'v2.0' }] },
      assessments: [], trust: null, correlationId: 'test' };
  });
  const adapter = testAdapter({ session: () => session, menuQuery });
  const tree = (modelId: string, error?: string) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
    <ProjectSoftwarePicker modelId={modelId} id="software" label="SW 버전" value={null} onChange={vi.fn()} disabled={false} error={error} />
  </PlatformProvider></I18nProvider>;
  const view = render(tree(firstModel));
  fireEvent.click(screen.getByRole('combobox', { name: 'SW 버전' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'SW 버전' }), { target: { value: 'v2' } });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(screen.getByRole('option', { name: 'Alpha (v2.0)' })).toBeVisible();

  if (change === 'field') {
    view.rerender(tree(firstModel, '필드를 확인해 주세요.'));
    const visibleOption = screen.queryByRole('option', { name: 'Alpha (v2.0)' });
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(menuQuery).toHaveBeenCalledTimes(1);
    expect(visibleOption).toBeVisible();
  } else {
    view.rerender(tree(secondModel));
    expect(screen.queryByRole('option', { name: 'Alpha (v2.0)' })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole('option', { name: 'Beta (v2.0)' })).toBeVisible();
  }
});

it('returns an empty label when the catalog has neither a name nor a version', async () => {
  vi.useFakeTimers();
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session, menuQuery: async () => ({
    outcome: 'ok', data: { total: 1, rows: [{ id: firstVersion, modelId: firstModel, name: '', versionLabel: '' }] },
    assessments: [], trust: null, correlationId: 'test',
  }) });
  const onChange = vi.fn();
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
    <ProjectSoftwarePicker modelId={firstModel} id="software" label="SW 버전" value={null} onChange={onChange} disabled={false} error={undefined} />
  </PlatformProvider></I18nProvider>);

  fireEvent.click(screen.getByRole('combobox', { name: 'SW 버전' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'SW 버전' }), { target: { value: 'v2' } });
  await act(() => vi.advanceTimersByTimeAsync(250));
  fireEvent.click(screen.getByRole('option', { name: '이름 확인 불가' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: firstVersion, label: '', detail: undefined });
});
