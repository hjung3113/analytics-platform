import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider } from '@ap/kernel';
import { Profiler, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { EntityPicker, type EntityOption, type EntityPickerProps } from '../../index';

const release = { id: 'opaque-release', label: '제어 SW', detail: 'v3.2' };
const uuid = 'abcdef12-3456-4000-8000-000000000002';

function mount(props: Partial<EntityPickerProps> = {}) {
  function Harness() {
    const [value, setValue] = useState<EntityOption | null>(props.value ?? null);
    return <EntityPicker label="SW 버전" search={async () => [release]} {...props} value={value}
      onChange={next => { setValue(next); props.onChange?.(next); }} />;
  }
  render(<I18nProvider><Harness /></I18nProvider>);
}
const field = () => screen.getByRole('combobox', { name: 'SW 버전' });
const searchField = () => screen.getByRole('textbox', { name: 'SW 버전' });

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('searches by name and uses the same single line after keyboard selection', async () => {
  const user = userEvent.setup();
  const search = vi.fn<EntityPickerProps['search']>().mockResolvedValue([release]);
  const onChange = vi.fn();
  mount({ search, onChange });
  await user.click(field());
  await user.type(searchField(), '제어');
  const option = await screen.findByRole('option', { name: '제어 SW (v3.2)' });
  expect(option).toHaveTextContent('제어 SW (v3.2)');
  expect(option.querySelector('.truncate')).toHaveTextContent('제어 SW (v3.2)');
  expect(search.mock.calls.map(([query]) => query)).toEqual(['제어']);
  await user.keyboard('{ArrowDown}{Enter}');
  expect(onChange).toHaveBeenCalledExactlyOnceWith(release);
  expect(field()).toHaveTextContent('제어 SW (v3.2)');
  expect(field()).toHaveAccessibleDescription('제어 SW (v3.2)');
  expect(field()).toHaveFocus();
});

it.each(['button', 'Backspace'] as const)('clears the optional value via %s', async gesture => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  mount({ value: release, onChange });
  if (gesture === 'button') await user.click(screen.getByRole('button', { name: '제어 SW 선택 해제' }));
  else { await user.click(field()); await user.keyboard('{Backspace}{Escape}'); }
  expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
  expect(field()).not.toHaveTextContent('제어 SW');
  expect(field()).toHaveFocus();
});

it.each([
  [{ id: uuid, label: ` ${uuid.toUpperCase()} `, detail: ' v3.2 ' }, '이름 확인 불가 (v3.2)'],
  [{ id: 'opaque-release', label: ' 제어 SW ', detail: ' opaque-release ' }, '제어 SW'],
] as const)('suppresses raw ids in the option, selection and accessible labels', (entity, label) => {
  mount({ value: entity, initialOptions: [entity] });
  fireEvent.click(field());
  const option = screen.getByRole('option', { name: label });
  expect(field()).toHaveAccessibleDescription(label);
  expect(option).toHaveTextContent(label);
  const id = new RegExp(entity.id, 'i');
  expect(document.body.textContent).not.toMatch(id);
  for (const element of [field(), searchField(), option, screen.getByRole('button', { name: /선택 해제/ })]) {
    expect(element).not.toHaveAccessibleName(id);
    expect(element).not.toHaveAccessibleDescription(id);
  }
});

it('removes an embedded full id from the label and detail on every display surface', () => {
  const entity = { id: uuid, label: `제어SW (${uuid.toUpperCase()})`, detail: ` v3.2 [${uuid}] ` };
  mount({ value: entity, initialOptions: [entity] });
  fireEvent.click(field());
  const option = screen.getByRole('option', { name: '제어SW (v3.2)' });
  expect(field()).toHaveAccessibleDescription('제어SW (v3.2)');
  expect(screen.getByRole('button', { name: '제어SW 선택 해제' })).toBeVisible();
  expect(option).toHaveTextContent('제어SW (v3.2)');
  expect(document.body.textContent?.toLowerCase()).not.toContain(uuid);
});

it.each([
  [{ id: 'ab', label: ' 김abc ', detail: 'labtech' }, '김abc (labtech)'],
  [{ id: '1', label: '장비 101', detail: 'v1.1' }, '장비 101 (v1.1)'],
  [{ id: '1', label: '제어 SW', detail: 'v2.3-1' }, '제어 SW (v2.3-1)'],
  [{ id: 'ab', label: '김abc ab', detail: ' [ ab ] ' }, '김abc ab ([ ab ])'],
  [{ id: 'ab', label: '김abc', detail: ' ab ' }, '김abc'],
  [{ id: uuid, label: '사용자 abcdef12', detail: '설비기술팀' }, '이름 확인 불가 (설비기술팀)'],
  [{ id: uuid, label: 'User abcdef12' }, '이름 확인 불가'],
  [{ id: uuid, label: '사용자  abcdef12' }, '사용자 abcdef12'],
  [{ id: uuid, label: `ReleaseX${uuid}` }, `ReleaseX${uuid}`],
  [{ id: uuid, label: `Release ${uuid.toUpperCase()}`, detail: ` [ ${uuid} ] ` }, 'Release'],
] as const)('applies the display ID rule to the option and selected value (%j)', (entity, label) => {
  mount({ value: entity, initialOptions: [entity] });
  fireEvent.click(field());
  expect(screen.getByRole('option', { name: label })).toHaveTextContent(label);
  expect(field()).toHaveAccessibleDescription(label);
});

it.each(['query', 'provider'] as const)('hides completed options on the first commit after a %s change', async change => {
  vi.useFakeTimers();
  const next = { id: 'next-release', label: '새 후보' };
  const first = vi.fn<EntityPickerProps['search']>().mockResolvedValueOnce([release]).mockResolvedValue([next]);
  const second = vi.fn<EntityPickerProps['search']>().mockResolvedValue([next]);
  const commits: (string | null)[][] = [];
  const picker = (search: EntityPickerProps['search']) => <I18nProvider>
    <Profiler id="picker" onRender={() => commits.push(screen.queryAllByRole('option').map(option => option.textContent))}>
      <EntityPicker label="SW 버전" value={null} onChange={vi.fn()} search={search} />
    </Profiler>
  </I18nProvider>;
  const view = render(picker(first));
  fireEvent.click(field());
  fireEvent.change(searchField(), { target: { value: '제어' } });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(screen.getByRole('option', { name: '제어 SW (v3.2)' })).toBeVisible();

  commits.length = 0;
  if (change === 'query') fireEvent.change(searchField(), { target: { value: '새' } });
  else view.rerender(picker(second));
  expect(commits[0]).toEqual([]);
  expect(screen.queryByRole('option')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(screen.getByRole('option', { name: '새 후보' })).toBeVisible();
});

it('debounces, aborts the previous query and shows loading, failure and empty in one live region', async () => {
  vi.useFakeTimers();
  let resolveStale: (rows: readonly EntityOption[]) => void = () => {};
  const search = vi.fn<EntityPickerProps['search']>()
    .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }))
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce([]);
  mount({ search });
  fireEvent.click(field());
  const status = screen.getByRole('status');
  fireEvent.change(searchField(), { target: { value: '이' } });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(search).not.toHaveBeenCalled();
  expect(status).toHaveTextContent('검색 중');
  await act(() => vi.advanceTimersByTimeAsync(150));
  const signal = search.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  fireEvent.change(searchField(), { target: { value: '이전' } });
  expect(signal?.aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(status).toHaveTextContent('검색하지 못했습니다.');
  await act(async () => resolveStale([release]));
  expect(screen.queryByRole('option')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(searchField()).toHaveFocus();
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(screen.getByRole('status')).toBe(status);
  expect(status).toHaveTextContent('검색 결과가 없습니다.');
});

it('associates the field error and required state with the named control', () => {
  mount({ required: true, error: 'SW 버전을 선택해 주세요.' });
  expect(field()).toHaveAttribute('aria-required', 'true');
  expect(field()).toHaveAttribute('aria-invalid', 'true');
  expect(field()).toHaveAccessibleDescription('SW 버전을 선택해 주세요.');
});
