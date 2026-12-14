import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { GroupMember, PeopleSearch } from '@ap/contracts';
import { I18nProvider } from '@ap/kernel';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { PersonPicker, type PersonPickerProps } from '../PersonPicker';

const kim: GroupMember = { userId: 'opaque-user-1', displayName: '김민준', affiliation: '포토공정1팀' };
const namesake: GroupMember = { userId: 'opaque-user-2', displayName: '김민준', affiliation: '설비기술팀' };
const sameDepartment: GroupMember = { ...kim, userId: 'opaque-user-3' };

function mount(props: Partial<PersonPickerProps> = {}) {
  function Harness() {
    const [value, setValue] = useState(props.value ?? null);
    return <PersonPicker label="담당자" search={async () => [kim, namesake]} {...props} value={value}
      onChange={person => { setValue(person); props.onChange?.(person); }} />;
  }
  return render(<I18nProvider><Harness /></I18nProvider>);
}

function field() {
  return screen.getByRole('combobox', { name: '담당자' });
}

async function searchField(user: ReturnType<typeof userEvent.setup>) {
  await user.click(field());
  return screen.getByRole('textbox', { name: '담당자' });
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('forwards the inset clear placement for a selected person', () => {
  mount({ value: kim, clearPlacement: 'inside' });
  const clear = screen.getByRole('button', { name: '김민준 선택 해제' });
  expect(field().parentElement).toBe(clear.parentElement);
  expect(clear).toHaveClass('absolute', 'end-1');
  expect(field()).toHaveClass('grid');
});

it('debounces typing, aborts the in-flight search and ignores its late reply', async () => {
  vi.useFakeTimers();
  let olderResult: (people: readonly GroupMember[]) => void = () => {};
  const search = vi.fn<PeopleSearch>()
    .mockImplementationOnce(() => new Promise(resolve => { olderResult = resolve; }))
    .mockResolvedValueOnce([namesake]);
  mount({ search });
  fireEvent.click(field());
  const input = screen.getByRole('textbox', { name: '담당자' });
  fireEvent.change(input, { target: { value: '김' } });
  await act(() => vi.advanceTimersByTimeAsync(100));
  fireEvent.change(input, { target: { value: '김민' } });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(search).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('검색 중');
  await act(() => vi.advanceTimersByTimeAsync(250));
  const first = search.mock.calls[0];
  expect(first?.[0]).toBe('김민');
  expect(first?.[1].aborted).toBe(false);
  fireEvent.change(input, { target: { value: '김민준' } });
  expect(first?.[1].aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(search.mock.calls.map(([query]) => query)).toEqual(['김민', '김민준']);
  await act(async () => olderResult([kim]));
  expect(screen.getByRole('option', { name: '김민준 (설비기술팀)' })).toBeVisible();
  expect(screen.queryByRole('option', { name: '김민준 (포토공정1팀)' })).toBeNull();
});

it('searches and selects with arrows and Enter, and Escape dismisses the choices', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  mount({ onChange });
  const input = await searchField(user);
  await user.type(input, '김');
  await screen.findByRole('option', { name: '김민준 (설비기술팀)' });
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
  expect(onChange).toHaveBeenCalledExactlyOnceWith(namesake);
  expect(field()).toHaveAccessibleDescription('김민준 (설비기술팀)');
  const next = await searchField(user);
  await user.type(next, '김');
  await screen.findByRole('option', { name: '김민준 (포토공정1팀)' });
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(field()).toHaveFocus();
});

it('clears the selection by Backspace and with its clear button', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  mount({ value: kim, initialOptions: [kim], onChange });
  await user.click(screen.getByRole('button', { name: '김민준 선택 해제' }));
  expect(onChange).toHaveBeenLastCalledWith(null);
  expect(field()).toHaveFocus();
  await searchField(user);
  await user.click(screen.getByRole('option', { name: '김민준 (포토공정1팀)' }));
  expect(onChange).toHaveBeenLastCalledWith(kim);
  await user.keyboard('{Backspace}');
  expect(onChange).toHaveBeenLastCalledWith(null);
  expect(screen.queryByRole('button', { name: '김민준 선택 해제' })).toBeNull();
});

it('labels namesakes with departments and exposes no ids as text or accessible names', async () => {
  const user = userEvent.setup();
  mount({ initialOptions: [kim, namesake, sameDepartment], value: kim });
  const input = await searchField(user);
  expect(input).toHaveAccessibleName('담당자');
  expect(screen.getAllByRole('option', { name: '김민준 (포토공정1팀)' })).toHaveLength(2);
  expect(screen.getByRole('option', { name: '김민준 (설비기술팀)' })).toHaveTextContent('김민준 (설비기술팀)');
  expect(document.body.textContent).not.toMatch(/opaque-user-/);
  for (const element of [field(), input, ...screen.getAllByRole('option'), screen.getByRole('button', { name: '김민준 선택 해제' })]) {
    expect(element).not.toHaveAccessibleName(/opaque-user-/);
    expect(element).not.toHaveAccessibleDescription(/opaque-user-/);
  }
});

it('uses a generic name when the directory returned the id as the display name', () => {
  const member = { ...kim, displayName: kim.userId };
  mount({ initialOptions: [member], value: member });
  fireEvent.click(field());
  expect(screen.getByRole('option', { name: '이름 확인 불가 (포토공정1팀)' })).toBeVisible();
  expect(field()).toHaveAccessibleDescription('이름 확인 불가 (포토공정1팀)');
  expect(screen.getByRole('button', { name: '이름 확인 불가 선택 해제' })).toBeVisible();
  expect(document.body.textContent).not.toContain(kim.userId);
});

const uuid = 'abcdef12-3456-4000-8000-000000000002';
const otherUuid = '11111111-2222-4333-8444-555555555555';

it.each([
  ['padded name ID', ` ${uuid} `, ' 포토공정1팀 ', '이름 확인 불가', '포토공정1팀'],
  ['uppercase UUID name', uuid.toUpperCase(), '포토공정1팀', '이름 확인 불가', '포토공정1팀'],
  ['department ID', '김민준', uuid, '김민준', ''],
  ['padded uppercase department ID', ' 김민준 ', ` ${uuid.toUpperCase()} `, '김민준', ''],
])('normalises the %s in the option and selection', (_case, displayName, affiliation, name, department) => {
  const member = { userId: uuid, displayName, affiliation };
  mount({ initialOptions: [member], value: member });
  fireEvent.click(field());
  const option = department ? `${name} (${department})` : name;
  expect(screen.getByRole('option', { name: option }).textContent).toBe(option);
  expect(field()).toHaveAccessibleDescription(option);
  expect(screen.getByRole('button', { name: `${name} 선택 해제` })).toBeVisible();
  expect(document.body.textContent?.toLowerCase()).not.toContain(uuid);
});

it.each([
  ['bare UUID display name', otherUuid, '포토공정1팀', '이름 확인 불가', '포토공정1팀'],
  ['bare UUID affiliation', '김민준', otherUuid, '김민준', ''],
  ['bare UUID in both fields', otherUuid, otherUuid.toUpperCase(), '이름 확인 불가', ''],
] as const)('rejects a distinct %s for a person option', (_case, displayName, affiliation, name, department) => {
  const member = { userId: uuid, displayName, affiliation };
  mount({ initialOptions: [member], value: member });
  fireEvent.click(field());
  const option = department ? `${name} (${department})` : name;
  expect(screen.getByRole('option', { name: option }).textContent).toBe(option);
  expect(field()).toHaveAccessibleDescription(option);
  expect(screen.getByRole('button', { name: `${name} 선택 해제` })).toBeVisible();
  expect(document.body.textContent?.toLowerCase()).not.toContain(otherUuid);
});

it('treats an opaque id with trailing space as the person\'s id in the option, selection and clear button', () => {
  const member = { userId: 'opa-42 ', displayName: 'opa-42 ', affiliation: ' opa-42' };
  mount({ initialOptions: [member], value: member });
  fireEvent.click(field());
  expect(screen.getByRole('option', { name: '이름 확인 불가' })).toBeVisible();
  expect(field()).toHaveAccessibleDescription('이름 확인 불가');
  expect(screen.getByRole('button', { name: '이름 확인 불가 선택 해제' })).toBeVisible();
  expect(document.body.textContent).not.toContain('opa-42');
});

it('preserves a supplied name containing its UUID verbatim after trimming', () => {
  const name = `설비기술팀 (${uuid})`;
  const member = { userId: uuid, displayName: ` ${name} `, affiliation: '' };
  mount({ initialOptions: [member], value: member });
  fireEvent.click(field());
  expect(screen.getByRole('option', { name }).textContent).toBe(name);
  expect(field()).toHaveAccessibleDescription(name);
  expect(screen.getByRole('button', { name: `${name} 선택 해제` })).toBeVisible();
});

it('shows a search failure, retries and distinguishes an empty reply', async () => {
  const user = userEvent.setup();
  const search = vi.fn<PeopleSearch>().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([]);
  mount({ search });
  await user.type(await searchField(user), '없음');
  expect(await screen.findByText('검색하지 못했습니다.')).toHaveRole('status');
  expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
  await user.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(await screen.findByText('검색 결과가 없습니다.')).toBeVisible();
  expect(search.mock.calls.map(([query]) => query)).toEqual(['없음', '없음']);
});

it('returns focus to search on keyboard retry and selects the new result with arrows and Enter', async () => {
  const user = userEvent.setup();
  const search = vi.fn<PeopleSearch>().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([namesake]);
  const onChange = vi.fn();
  mount({ search, onChange });
  const input = await searchField(user);
  await user.type(input, '김');
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  await user.tab();
  expect(retry).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(input).toHaveFocus();
  await screen.findByRole('option', { name: '김민준 (설비기술팀)' });
  await user.keyboard('{ArrowDown}{Enter}');
  expect(onChange).toHaveBeenCalledExactlyOnceWith(namesake);
});

it('keeps one live region from open through loading, empty, error and retry', async () => {
  vi.useFakeTimers();
  const search = vi.fn<PeopleSearch>().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('unavailable'));
  mount({ search, initialOptions: [kim] });
  fireEvent.click(field());
  const input = screen.getByRole('textbox', { name: '담당자' });
  const status = screen.getByRole('status');
  expect(status).toBeEmptyDOMElement();
  const expectStatus = (message: string) => {
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent(message);
  };
  fireEvent.change(input, { target: { value: '없음' } });
  expectStatus('검색 중');
  await act(() => vi.advanceTimersByTimeAsync(250));
  expectStatus('검색 결과가 없습니다.');
  fireEvent.change(input, { target: { value: '실패' } });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expectStatus('검색하지 못했습니다.');
  expect(screen.queryByRole('alert')).toBeNull();
  const retry = screen.getByRole('button', { name: '다시 시도' });
  expect(status).not.toContainElement(retry);
  fireEvent.click(retry);
  expectStatus('검색 중');
});

it('connects its label, required state and validation error', () => {
  mount({ required: true, error: '담당자를 선택해 주세요.' });
  expect(field()).toHaveAttribute('aria-required', 'true');
  expect(field()).toHaveAttribute('aria-invalid', 'true');
  expect(field()).toHaveAccessibleDescription('담당자를 선택해 주세요.');
});
