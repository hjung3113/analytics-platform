import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider } from '@ap/kernel';
import { Profiler, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { EntityPicker, type EntityOption, type EntityPickerProps } from '../../index';

const release = { id: 'opaque-release', label: '제어 SW', detail: 'v3.2' };
const uuid = 'abcdef12-3456-4000-8000-000000000002';
const otherUuid = '11111111-2222-4333-8444-555555555555';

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

it.each([undefined, 'outside', 'inside'] as const)('keeps a separate keyboard clear action with placement %s', async clearPlacement => {
  const user = userEvent.setup();
  const onChange = vi.fn(() => document.activeElement);
  mount({ value: release, onChange, clearPlacement });
  const trigger = field();
  const clear = screen.getByRole('button', { name: '제어 SW 선택 해제' });
  expect(trigger).toHaveClass('w-full');
  if (clearPlacement === 'inside') {
    expect(trigger.parentElement).toBe(clear.parentElement);
    expect(trigger.parentElement).toHaveClass('relative');
    expect(clear).toHaveClass('absolute', 'end-1');
    expect(trigger).toHaveClass('grid', 'grid-cols-[minmax(0,1fr)_auto_calc(var(--spacing)*8)]');
  } else {
    expect(trigger.closest('.flex.items-center.gap-2')?.lastElementChild).toContainElement(clear);
    expect(clear).not.toHaveClass('absolute');
    expect(trigger).toHaveClass('flex');
  }

  trigger.focus();
  await user.tab();
  expect(clear).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
  if (clearPlacement !== 'inside') expect(onChange).toHaveReturnedWith(trigger);
  expect(trigger).toHaveFocus();
  expect(clear).not.toBeInTheDocument();
  expect(trigger).toHaveClass('w-full');
  expect(trigger).toHaveClass('flex');
});

it.each([[undefined, '항목 선택'], ['SW 버전 선택', 'SW 버전 선택']])('shows the empty-state text of the box (placeholder=%s)', (placeholder, shown) => {
  mount({ placeholder });
  expect(field()).toHaveTextContent(shown);
});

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

it('keeps the trigger in the FormField action row across selection and clear', async () => {
  const user = userEvent.setup();
  mount({ initialOptions: [release] });
  const trigger = field();
  const row = trigger.closest('.flex.items-center.gap-2');
  expect(row).toBeVisible();
  expect(row?.lastElementChild).toHaveClass('empty:hidden');
  expect(row?.lastElementChild).toBeEmptyDOMElement();

  await user.click(trigger);
  await user.click(screen.getByRole('option', { name: '제어 SW (v3.2)' }));
  const clear = screen.getByRole('button', { name: '제어 SW 선택 해제' });
  expect(row?.firstElementChild).toContainElement(trigger);
  expect(row?.lastElementChild).toContainElement(clear);
  expect(field()).toBe(trigger);

  await user.click(clear);
  expect(field()).toBe(trigger);
  expect(trigger).toHaveFocus();
  expect(row?.lastElementChild).toBeEmptyDOMElement();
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

it.each([
  [{ id: '1', label: ' 장비 101 ', detail: ' v1.1 ' }, '장비 101 (v1.1)', '장비 101'],
  [{ id: '1', label: '제어 SW', detail: 'v2.3-1' }, '제어 SW (v2.3-1)', '제어 SW'],
  [{ id: 'abc', label: '김abc' }, '김abc', '김abc'],
  [{ id: 'OPAQUE-42', label: 'SW [OPAQUE-42]' }, 'SW [OPAQUE-42]', 'SW [OPAQUE-42]'],
  [{ id: uuid, label: `설비기술팀 (${uuid})` }, `설비기술팀 (${uuid})`, `설비기술팀 (${uuid})`],
] as const)('preserves the supplied name and detail verbatim after trimming (%j)', (entity, line, name) => {
  mount({ value: entity, initialOptions: [entity] });
  fireEvent.click(field());
  expect(screen.getByRole('option', { name: line }).textContent).toBe(line);
  expect(field()).toHaveAccessibleDescription(line);
  expect(screen.getByRole('button', { name: `${name} 선택 해제` })).toBeVisible();
});

it.each([
  [{ id: 'release-1', label: otherUuid, detail: 'v3.2' }, `${otherUuid} (v3.2)`, otherUuid],
  [{ id: 'release-2', label: '제어 SW', detail: otherUuid }, `제어 SW (${otherUuid})`, '제어 SW'],
  [{ id: 'release-3', label: ` ${otherUuid} `, detail: ` ${uuid} ` }, `${otherUuid} (${uuid})`, otherUuid],
] as const)('keeps supplied UUID-shaped label and detail when distinct from the option id (%j)', (entity, line, name) => {
  mount({ value: entity, initialOptions: [entity] });
  fireEvent.click(field());
  expect(screen.getByRole('option', { name: line }).textContent).toBe(line);
  expect(field()).toHaveAccessibleDescription(line);
  expect(screen.getByRole('button', { name: `${name} 선택 해제` })).toBeVisible();
});

it.each([
  ['opaque', { id: 'opaque-release', label: 'opaque-release', detail: 'opaque-release' }],
  ['uppercase UUID', { id: uuid, label: uuid.toUpperCase(), detail: uuid.toUpperCase() }],
  ['padded', { id: ' padded-release ', label: ' padded-release', detail: 'padded-release ' }],
] as const)('suppresses a whole-value echo of the %s id in the name and detail', (_case, entity) => {
  mount({ value: entity, initialOptions: [entity] });
  fireEvent.click(field());
  const fallback = '이름 확인 불가';
  expect(screen.getByRole('option', { name: fallback }).textContent).toBe(fallback);
  expect(field()).toHaveAccessibleDescription(fallback);
  expect(screen.getByRole('button', { name: `${fallback} 선택 해제` })).toBeVisible();
});

it('does not render a sentinel id when closed, open, selected or cleared', async () => {
  const user = userEvent.setup();
  const sentinel = 'INTERNAL-RELEASE-ID-42';
  const entity = { id: sentinel, label: '제어 SW', detail: 'v3.2' };
  const line = '제어 SW (v3.2)';
  mount({ initialOptions: [entity] });
  const expectNoId = () => {
    expect(document.body.textContent).not.toContain(sentinel);
    for (const element of document.body.querySelectorAll('*')) {
      for (const { name, value } of element.attributes) {
        if (name === 'title' || name.startsWith('aria-')) expect(value).not.toContain(sentinel);
      }
    }
    expect(field()).not.toHaveAccessibleDescription(new RegExp(sentinel));
  };

  expect(field()).toHaveAttribute('aria-expanded', 'false');
  expectNoId();
  await user.click(field());
  const option = screen.getByRole('option', { name: line });
  expectNoId();
  await user.click(option);
  expect(field()).toHaveAccessibleDescription(line);
  expectNoId();
  await user.click(screen.getByRole('button', { name: '제어 SW 선택 해제' }));
  expect(field()).not.toHaveAccessibleDescription();
  expectNoId();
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
