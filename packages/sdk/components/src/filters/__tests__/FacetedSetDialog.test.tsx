import { useState } from 'react';
import { act, waitFor, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { FacetedSetDialog } from '../FacetedSetDialog';
import type { FacetedSetItem, FacetedSetValue } from '../facetedSet';
import { itemAt } from '../../itemAt';

const facets = [{ id: 'color', label: 'Color' }, { id: 'size', label: 'Size' }];
const items = [
  { id: 'one', facets: { color: 'red', size: 'S' } },
  { id: 'two', facets: { color: 'blue', size: 'L' } },
];
Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, writable: true, value() {} });
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-faceted-results') ? 360 : 36; });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1100);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1_080_000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (this: HTMLElement, options: ScrollToOptions | number, y?: number) {
    const top = typeof options === 'object' ? options.top ?? 0 : y ?? 0;
    if (this.scrollTop === top) return;
    this.scrollTop = top; this.dispatchEvent(new Event('scroll'));
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it('opens absent facets with all values checked and applies universe minus the unchecked value without Search', () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={apply} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Color 2개' }));
  const color = within(screen.getByRole('group', { name: 'Color' }));
  expect(color.getByRole('checkbox', { name: '전체' })).toBeChecked();
  expect(color.getByRole('checkbox', { name: 'red' })).toBeChecked();
  expect(color.getByRole('checkbox', { name: 'blue' })).toBeChecked();
  fireEvent.click(color.getByRole('checkbox', { name: 'red' }));
  expect(color.getByRole('checkbox', { name: '전체' })).toHaveAttribute('aria-checked', 'mixed');
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 1' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['blue'] }, fixed: null });
});
it('keeps only one value when the separately focusable name is activated', async () => {
  const apply = vi.fn(); const user = userEvent.setup();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={apply} /></I18nProvider>);
  await user.click(screen.getByRole('button', { name: 'Color 2개' }));
  const red = screen.getByRole('checkbox', { name: 'red' });
  red.focus();
  await user.tab();
  const name = screen.getByRole('button', { name: 'red만 선택' });
  expect(name).toHaveTextContent(/^red$/);
  expect(name).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(red).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'blue' })).not.toBeChecked();
  await user.click(screen.getByRole('button', { name: '조건 적용 · 1' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['red'] }, fixed: null });
});
it('uses the whole indexed universe and retained picks even when cross-counts are zero', () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: { color: ['red', 'blue', 'gone'], size: ['S'] }, fixed: null }} onApply={apply} /></I18nProvider>);
  expect(screen.getByRole('checkbox', { name: 'blue' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'blue' }).parentElement).toHaveTextContent('blue0');
  expect(screen.getByRole('checkbox', { name: 'gone' })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: 'red' }));
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 0' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['blue', 'gone'], size: ['S'] }, fixed: null });
});
it('normalizes opening all-arrays for save and apply without changing the caller value', async () => {
  const apply = vi.fn(); const save = vi.fn().mockResolvedValue(undefined);
  const value = { rule: { color: ['blue', 'red', 'red'] }, fixed: null };
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={value} onApply={apply}
    save={{ shareOptions: [{ value: 'private', label: 'Private' }], defaultShare: 'private', onSave: save }} /></I18nProvider>);
  expect(screen.getByRole('button', { name: '조회' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(screen.getByRole('textbox', { name: '이름' }), { target: { value: 'All' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '저장' })));
  expect(save).toHaveBeenCalledExactlyOnceWith({ name: 'All', share: 'private', value: { rule: {}, fixed: null } });
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 2' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: {}, fixed: null });
  expect(value).toEqual({ rule: { color: ['blue', 'red', 'red'] }, fixed: null });
});
it('can clear and restore all for a facet named __proto__', () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={[{ id: '__proto__', label: 'Prototype' }]} items={[{ id: 'one', facets: { ['__proto__']: 'x' } }]} value={{ rule: {}, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Prototype 1개' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '전체' }));
  expect(screen.getByRole('checkbox', { name: 'x' })).not.toBeChecked();
  expect(screen.getByRole('button', { name: '조건 적용 · 0' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: '전체' }));
  expect(screen.getByRole('checkbox', { name: 'x' })).toBeChecked();
  expect(screen.getByRole('button', { name: '조건 적용 · 1' })).toBeEnabled();
});
it.each(['header', 'last value'])('normalizes all picks back to an absent key through %s', method => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: { color: ['red'] }, fixed: null }} onApply={apply} /></I18nProvider>);
  const color = within(screen.getByRole('group', { name: 'Color' }));
  fireEvent.click(color.getByRole('checkbox', { name: method === 'header' ? '전체' : 'blue' }));
  expect(screen.getByRole('button', { name: 'Color 2개' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 2' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: {}, fixed: null });
});
it.each(['header', 'last value'])('blocks apply and save for none selected through %s', method => {
  const apply = vi.fn(); const save = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: { color: ['red'] }, fixed: null }} onApply={apply}
    save={{ shareOptions: [{ value: 'private', label: 'Private' }], defaultShare: 'private', onSave: save }} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(screen.getByRole('textbox', { name: '이름' }), { target: { value: 'None' } });
  const color = within(screen.getByRole('group', { name: 'Color' }));
  if (method === 'header') {
    fireEvent.click(color.getByRole('checkbox', { name: '전체' }));
    fireEvent.click(color.getByRole('checkbox', { name: '전체' }));
  } else fireEvent.click(color.getByRole('checkbox', { name: 'red' }));
  expect(screen.getByRole('button', { name: 'Color 0개' })).toBeVisible();
  expect(color.getByRole('checkbox', { name: '전체' })).not.toBeChecked();
  expect(screen.getByText('축마다 값을 하나 이상 고르세요')).toBeVisible();
  expect(screen.getByRole('button', { name: '조건 적용 · 0' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 0' }));
  fireEvent.submit(screen.getByRole('button', { name: '저장' }).closest('form')!);
  expect(apply).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '조회' }));
  expect(screen.getByText('결과 0')).toBeVisible();
});
it('keeps queried results and ID suggestions until Search while counts and apply stay live', () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={apply} /></I18nProvider>);
  expect(screen.getByRole('button', { name: '조회' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Color 2개' }));
  fireEvent.click(screen.getByRole('button', { name: 'red만 선택' }));
  fireEvent.click(screen.getByRole('button', { name: 'Size 2개' }));
  expect(screen.getByRole('checkbox', { name: 'L' }).parentElement).toHaveTextContent('L0');
  expect(screen.getByText('결과 2')).toBeVisible();
  expect(screen.getByText('조건 · 지금 1')).toBeVisible();
  expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '3');
  expect(screen.getByRole('table')).toHaveAttribute('data-stale', 'true');
  expect(screen.getByText('조건이 바뀌었습니다 — 조회를 누르세요')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: '값 또는 항목 ID 검색' }), { target: { value: 'Size' } });
  expect(screen.getByRole('button', { name: 'Size · L (0)' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Size · S (1)' })).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: '값 또는 항목 ID 검색' }), { target: { value: 'two' } });
  expect(screen.getByRole('button', { name: '항목 · two' })).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: 'two 선택' }));
  expect(screen.getByText('고정 1')).toBeVisible();
  expect(screen.queryByText('조건 밖 1')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '조회' }));
  expect(screen.getByText('결과 1')).toBeVisible();
  expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '2');
  expect(screen.getByRole('table')).toHaveAttribute('data-stale', 'false');
  expect(screen.queryByText('조건이 바뀌었습니다 — 조회를 누르세요')).toBeNull();
  expect(screen.getByRole('button', { name: '조회' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: '항목 · two' })).toBeNull();
  expect(screen.getByRole('checkbox', { name: '조건 밖 two 선택' })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '고정 1 적용' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['red'] }, fixed: ['two'] });
});
it('clears the stale state when the draft returns to the queried rule without Search', () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: { color: ['red'] }, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'blue만 선택' }));
  expect(screen.getByRole('button', { name: '조회' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'red만 선택' }));
  expect(screen.getByRole('button', { name: '조회' })).toBeDisabled();
  expect(screen.queryByText('조건이 바뀌었습니다 — 조회를 누르세요')).toBeNull();
  expect(screen.getByText('결과 1')).toBeVisible();
  expect(screen.getByRole('table')).toHaveAttribute('data-stale', 'false');
});
it('ignores fixed IDs and supports rule-only apply and save without a selection column', async () => {
  const apply = vi.fn(); const save = vi.fn().mockResolvedValue(undefined);
  render(<I18nProvider><FacetedSetDialog open allowFixed={false} onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: { color: ['red'] }, fixed: ['two', 'missing'] }} onApply={apply}
    save={{ shareOptions: [{ value: 'private', label: 'Private' }], defaultShare: 'private', onSave: save }} /></I18nProvider>);
  const table = within(screen.getByRole('table'));
  expect(table.queryByRole('checkbox')).toBeNull();
  expect(table.queryByRole('columnheader', { name: '선택' })).toBeNull();
  expect(screen.getByRole('table')).toHaveAttribute('aria-colcount', '3');
  expect(screen.queryByText(/조건 밖/)).toBeNull();
  expect(screen.queryByText(/고정/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(screen.getByRole('textbox', { name: '이름' }), { target: { value: 'Rule only' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '저장' })));
  expect(save).toHaveBeenCalledExactlyOnceWith({ name: 'Rule only', share: 'private', value: { rule: { color: ['red'] }, fixed: null } });
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 1' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['red'] }, fixed: null });
});
it('expands a facet, picks a value and applies the draft once', () => {
  const onApply = vi.fn(); const onOpenChange = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={onOpenChange} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={onApply} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Color 2개' }));
  expect(screen.getByRole('button', { name: 'Color 2개' })).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('checkbox', { name: 'blue' }));
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 1' }));
  expect(onApply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['red'] }, fixed: null });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('checks and unchecks rows without losing the rule, and preserves outside fixed IDs', () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
  fireEvent.click(screen.getByRole('checkbox', { name: 'one 선택' }));
  expect(screen.getByRole('button', { name: '고정 1 적용' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Color 2개' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'red' }));
  expect(screen.queryByText('조건 밖 1')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '조회' }));
  expect(screen.getByText('조건 밖 1')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: '조건 밖 one 선택' })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: '조건 밖 one 선택' }));
  expect(screen.getByText('조건 · 지금 1')).toBeVisible();
  expect(screen.getByRole('button', { name: '조건 적용 · 1' })).toBeEnabled();
});

it('typing alone leaves the draft unchanged; picking a suggestion adds and expands a value', () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={apply} /></I18nProvider>);
  fireEvent.change(screen.getByRole('textbox', { name: '값 또는 항목 ID 검색' }), { target: { value: 'red' } });
  expect(screen.getByRole('button', { name: '조건 적용 · 2' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Color · red (1)' }));
  expect(screen.getByRole('checkbox', { name: 'red' })).toBeChecked();
  expect(screen.getByRole('button', { name: 'Color red' })).toHaveAttribute('aria-expanded', 'true');
  expect(apply).not.toHaveBeenCalled();
});

it('cross-narrows counts, leaves zero values visible and allows zero-result apply', () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: { color: ['red'], size: ['L'] }, fixed: null }} onApply={apply} /></I18nProvider>);
  expect(screen.getByRole('checkbox', { name: 'red' }).parentElement).toHaveTextContent('red0');
  expect(screen.getByRole('checkbox', { name: 'blue' }).parentElement).toHaveTextContent('blue1');
  expect(screen.getByText('조건에 맞는 항목이 없습니다.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 0' }));
  expect(apply).toHaveBeenCalledWith({ rule: { color: ['red'], size: ['L'] }, fixed: null });
});

it('shows explicit zero-member facet values', () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose"
    facets={[{ id: 'customGroup', label: 'Custom groups', values: ['g1', 'g2', 'empty'] }]}
    items={[{ id: 'one', facets: { customGroup: ['g1'] } }]}
    value={{ rule: { customGroup: ['g1'] }, fixed: null }} onApply={vi.fn()}
  /></I18nProvider>);
  expect(screen.getByRole('checkbox', { name: 'empty' })).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'empty' }).parentElement).toHaveTextContent('empty0');
});

it('lets an optional footer slot select a just-saved facet value without applying it', () => {
  const apply = vi.fn();
  let savedValue: { rule: Readonly<Record<string, readonly string[]>>; fixed: readonly string[] | null } | undefined;
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose"
    facets={[{ id: 'customGroup', label: 'Custom groups', values: ['g1', 'g-new'] }]}
    items={[{ id: 'one', facets: { customGroup: ['g1'] } }, { id: 'two', facets: { customGroup: ['g-new'] } }]}
    value={{ rule: {}, fixed: null }} onApply={apply}
    saveSlot={({ value, onSaved }) => <button type="button" onClick={() => { savedValue = value; onSaved({ facetId: 'customGroup', value: 'g-new' }); }}>Save as group</button>}
  /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Save as group' }));
  expect(savedValue).toEqual({ rule: {}, fixed: null });
  expect(screen.getByRole('checkbox', { name: 'g-new' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'g1' })).not.toBeChecked();
  expect(apply).not.toHaveBeenCalled();
});

it.each(['loading', 'error'] as const)('does not present counts or allow apply while %s', status => {
  const retry = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={[]} value={{ rule: {}, fixed: null }} status={status} onRetry={retry} onApply={vi.fn()} /></I18nProvider>);
  expect(screen.getByRole('button', { name: '적용' })).toBeDisabled();
  expect(screen.queryByText(/조건 · 지금/)).toBeNull();
  expect(screen.queryByRole('table')).toBeNull();
  if (status === 'error') { fireEvent.click(screen.getByRole('button', { name: '다시 시도' })); expect(retry).toHaveBeenCalledOnce(); }
  else expect(screen.getByRole('status', { name: '불러오는 중' })).toBeVisible();
});

it.each(['Escape', '취소'])('discards changes on %s and resets to the initial value on reopening', async action => {
  const apply = vi.fn();
  function Controlled() {
    const [open, setOpen] = useState(false);
    return <><button onClick={() => setOpen(true)}>Open</button><FacetedSetDialog open={open} onOpenChange={setOpen} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={apply} /></>;
  }
  render(<I18nProvider><Controlled /></I18nProvider>);
  const opener = screen.getByRole('button', { name: 'Open' });
  opener.focus(); fireEvent.click(opener);
  fireEvent.click(screen.getByRole('checkbox', { name: 'one 선택' }));
  if (action === 'Escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  else fireEvent.click(itemAt(screen.getAllByRole('button', { name: '취소' }), 0));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(opener).toHaveFocus();
  fireEvent.click(opener);
  expect(screen.getByRole('button', { name: '조건 적용 · 2' })).toBeEnabled();
  expect(apply).not.toHaveBeenCalled();
});

it('clears both picks and fixed IDs', () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: { color: ['red'] }, fixed: ['two'] }} onApply={apply} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: '모두 지우기' }));
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 2' }));
  expect(apply).toHaveBeenCalledWith({ rule: {}, fixed: null });
});

it('renders a nonempty virtual window for 30,000 items, counts correctly and reveals an ID without checking it', async () => {
  const large = Array.from({ length: 30_000 }, (_, i) => ({ id: `item-${i}`, facets: { color: i % 2 ? 'blue' : 'red', size: i % 3 ? 'S' : 'L' } }));
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={large} value={{ rule: { color: ['red'] }, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
  expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '15001');
  const rowCount = screen.getAllByRole('row').length;
  expect(rowCount).toBeGreaterThan(1); expect(rowCount).toBeLessThan(100);
  fireEvent.click(screen.getByRole('button', { name: 'Size 2개' }));
  expect(screen.getByRole('checkbox', { name: 'L' }).parentElement).toHaveTextContent('L5000');
  fireEvent.change(screen.getByRole('textbox', { name: '값 또는 항목 ID 검색' }), { target: { value: 'item-29998' } });
  fireEvent.click(screen.getByRole('button', { name: '항목 · item-29998' }));
  await waitFor(() => expect(screen.getByRole('row', { name: 'item-29998' })).toHaveFocus());
  expect(screen.getByRole('checkbox', { name: 'item-29998 선택' })).not.toBeChecked();
  expect(screen.getByRole('button', { name: '조건 적용 · 15000' })).toBeEnabled();
});

it('applies fixed IDs including missing and outside-rule IDs without replacing them', () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: { color: ['red'] }, fixed: ['two', 'missing'] }} onApply={apply} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: '고정 2 적용' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['red'] }, fixed: ['two', 'missing'] });
});

it('returns from fixed to rule when the last checked result is unchecked', () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
  fireEvent.click(screen.getByRole('checkbox', { name: 'one 선택' }));
  expect(screen.getByText('고정 1')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: 'one 선택' }));
  expect(screen.getByText('조건 · 지금 2')).toBeVisible();
});

it('accepts arbitrary facet IDs including names from Object.prototype', () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={[{ id: 'constructor', label: 'Constructor' }]} items={[{ id: 'one', facets: { constructor: 'x' } }]} value={{ rule: {}, fixed: null }} onApply={apply} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Constructor 1개' }));
  fireEvent.click(screen.getByRole('button', { name: 'x만 선택' }));
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 1' }));
  expect(apply).toHaveBeenCalledWith({ rule: {}, fixed: null });
});
it.each([{ picks: ['red'], header: 'red', count: 1 }, { picks: ['red', 'blue'], header: '2개', count: 2 }])('shows $header in a facet header without the item count formatter', ({ picks, header: text, count }) => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={() => {}} title="Choose" facets={facets} items={items} value={{ rule: { color: picks }, fixed: null }} onApply={() => {}} formatCount={(n) => `${n} items`} /></I18nProvider>);
  const header = screen.getByRole('button', { name: /^Color/ });
  expect(header).toHaveTextContent(new RegExp(`Color\\s*${text}$`));
  expect(header).not.toHaveTextContent('items');
  expect(screen.getByRole('button', { name: `조건 적용 · ${count} items` })).toBeEnabled();
});

it('shows the caller note and the error reason only when given', () => {
  const { rerender } = render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
  expect(screen.queryByText('Counts use current membership')).toBeNull();
  rerender(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={vi.fn()} note="Counts use current membership" /></I18nProvider>);
  expect(screen.getByText('Counts use current membership')).toBeVisible();
  rerender(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={[]} value={{ rule: {}, fixed: null }} onApply={vi.fn()} status="error" errorDetail="port missing" /></I18nProvider>);
  expect(screen.getByRole('alert')).toHaveTextContent('port missing');
});

it('keeps the right-aligned count column after the facet name', async () => {
  const user = userEvent.setup();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
  await user.click(screen.getByRole('button', { name: 'Color 2개' }));
  const row = screen.getByRole('checkbox', { name: 'red' }).parentElement!;
  const count = row.querySelector('.tabular-nums')!;
  const action = screen.getByRole('button', { name: 'red만 선택' });
  expect(action.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(count).toHaveClass('w-16', 'shrink-0', 'text-right');
});

it.each([
  ['custom query group', { id: 'group', label: 'Group', defaultSelection: 'none', values: ['A', 'B'] }, { group: ['B'] }, { group: ['A'] }],
  ['sole custom query group', { id: 'group', label: 'Group', defaultSelection: 'none', values: ['A'], preservePicks: ['A'] }, {}, { group: ['A'] }],
  ['single value', { id: 'group', label: 'Group', values: ['A'] }, { group: [] }, {}],
] as const)('selects the value by name for a %s facet', (_, facet, rule, expected) => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={[facet]}
    initialFacet="group" items={[{ id: 'one', facets: { group: 'A' } }]}
    value={{ rule, fixed: null }} onApply={apply} /></I18nProvider>);
  const name = screen.getByRole('button', { name: 'A만 선택' });
  fireEvent.click(within(name).getByText('A'));
  expect(screen.getByRole('checkbox', { name: 'A' })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '조건 적용 · 1' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: expected, fixed: null });
});

it('keeps result rows as fixed selections when a facet is narrowed by name', async () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items}
    initialFacet="color" applyMode="direct" value={{ rule: {}, fixed: null }} onApply={apply} /></I18nProvider>);
  const name = screen.getByRole('button', { name: 'red만 선택' });
  fireEvent.click(within(name).getByText('red'));
  await waitFor(() => expect(screen.getByRole('button', { name: '조건 적용 · 1' })).toBeEnabled());
  fireEvent.click(within(screen.getByRole('table')).getByRole('checkbox', { name: 'one 선택' }));
  fireEvent.click(screen.getByRole('button', { name: '고정 1 적용' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['red'] }, fixed: ['one'] });
});

it('saves the named draft without applying, shows pending/error, keeps input and retries', async () => {
  let reject!: (reason: Error) => void;
  const save = vi.fn().mockImplementationOnce(() => new Promise<void>((_resolve, fail) => { reject = fail; })).mockResolvedValueOnce(undefined);
  const apply = vi.fn(); const close = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={close} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: ['one'] }} onApply={apply}
    save={{ shareOptions: [{ value: 'private', label: 'Private' }, { value: 'team', label: 'Team' }], defaultShare: 'private', author: 'Caller', onSave: save }} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(screen.getByRole('textbox', { name: '이름' }), { target: { value: 'My set' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Team' }));
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(screen.getByRole('button', { name: '저장 중…' })).toBeDisabled();
  expect(save).toHaveBeenCalledExactlyOnceWith({ name: 'My set', share: 'team', value: { rule: {}, fixed: ['one'] } });
  await act(async () => reject(new Error('transport')));
  expect(screen.getByRole('alert')).toHaveTextContent('저장하지 못했습니다');
  expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue('My set');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '저장' })));
  expect(screen.getByText('저장했습니다. 적용하려면 적용 버튼을 누르세요.')).toBeVisible();
  expect(apply).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
});

it('gives saveSlot precedence over the legacy save form', () => {
  const save = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={vi.fn()}
    save={{ shareOptions: [{ value: 'private', label: 'Private' }], defaultShare: 'private', onSave: save }}
    saveSlot={() => <button>Caller save</button>} /></I18nProvider>);
  expect(screen.getByRole('button', { name: 'Caller save' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '그룹으로 저장' })).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it('keeps the results table visible and waits for the latest rule count before applying', async () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items}
    value={{ rule: {}, fixed: null }} onApply={apply} applyMode="direct" initialFacet="color" /></I18nProvider>);
  expect(screen.queryByRole('button', { name: '조회' })).toBeNull();
  expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '3');
  fireEvent.click(within(screen.getByRole('group', { name: 'Color' })).getByRole('button', { name: 'red만 선택' }));
  const busy = screen.getByRole('button', { name: '적용' });
  expect(busy).toBeDisabled();
  expect(busy).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByRole('table')).toBeInTheDocument();
  const ready = await screen.findByRole('button', { name: '조건 적용 · 1' });
  expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '2');
  fireEvent.click(ready);
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: { color: ['red'] }, fixed: null });
});

it('announces the new result count only after direct-mode recompute', async () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items}
    value={{ rule: {}, fixed: null }} onApply={vi.fn()} applyMode="direct" initialFacet="color" /></I18nProvider>);
  const status = screen.getByRole('status');
  expect(status).toHaveTextContent('결과 2');

  fireEvent.click(within(screen.getByRole('group', { name: 'Color' })).getByRole('button', { name: 'red만 선택' }));
  expect(status).toHaveTextContent('결과를 계산 중입니다.');
  const countPlaceholder = within(status).getByText('결과 2');
  expect(countPlaceholder).toHaveAttribute('aria-hidden', 'true');
  expect(countPlaceholder).toHaveClass('invisible');

  const updatedCount = await within(status).findByText('결과 1');
  expect(updatedCount).not.toHaveAttribute('aria-hidden');
  expect(updatedCount).not.toHaveClass('invisible');
});

it('reports an unknown table row count while keeping the previous rows visible during direct-mode recompute', async () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items}
    value={{ rule: {}, fixed: null }} onApply={vi.fn()} applyMode="direct" initialFacet="color" /></I18nProvider>);
  const table = screen.getByRole('table');
  expect(table).toHaveAttribute('aria-rowcount', '3');

  fireEvent.click(within(screen.getByRole('group', { name: 'Color' })).getByRole('button', { name: 'red만 선택' }));
  expect(table).toHaveAttribute('aria-rowcount', '-1');
  expect(table).toHaveAttribute('data-stale', 'true');
  expect(within(table).getByRole('row', { name: 'two' })).toBeVisible();

  await waitFor(() => expect(table).toHaveAttribute('aria-rowcount', '2'));
});

it('defers the empty state during direct-mode recompute from zero to one result', async () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items}
    value={{ rule: { color: ['red'], size: ['L'] }, fixed: null }} onApply={vi.fn()} applyMode="direct" /></I18nProvider>);
  const table = within(screen.getByRole('table'));
  expect(table.getByText('조건에 맞는 항목이 없습니다.')).toBeVisible();

  fireEvent.click(within(screen.getByRole('group', { name: 'Color' })).getByRole('button', { name: 'blue만 선택' }));
  expect(table.queryByText('조건에 맞는 항목이 없습니다.')).toBeNull();

  expect(await table.findByRole('row', { name: 'two' })).toBeVisible();
  expect(table.queryByText('조건에 맞는 항목이 없습니다.')).toBeNull();
});

it('defers outside-rule labels during direct-mode recompute and preserves fixed IDs', async () => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items}
    value={{ rule: { color: ['red'] }, fixed: ['one', 'two'] }} onApply={apply} applyMode="direct" /></I18nProvider>);
  expect(screen.getByText('조건 밖 1')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: '조건 밖 two 선택' })).toBeChecked();

  fireEvent.click(within(screen.getByRole('group', { name: 'Color' })).getByRole('checkbox', { name: 'blue' }));
  expect(screen.queryByText('조건 밖 1')).toBeNull();
  expect(screen.queryByRole('checkbox', { name: '조건 밖 two 선택' })).toBeNull();
  expect(screen.getByRole('checkbox', { name: 'one 선택' })).toBeChecked();

  expect(await screen.findByRole('checkbox', { name: 'two 선택' })).toBeChecked();
  expect(screen.queryByText('조건 밖 1')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '고정 2 적용' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: {}, fixed: ['one', 'two'] });
});

it('defers disappearing ID suggestions and their count line during direct-mode recompute', async () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items}
    value={{ rule: {}, fixed: null }} onApply={vi.fn()} applyMode="direct" initialFacet="color" /></I18nProvider>);
  const search = screen.getByRole('textbox', { name: '값 또는 항목 ID 검색' });
  fireEvent.change(search, { target: { value: 'two' } });
  const countLine = /항목 ID는 현재 결과에서 검색/;
  expect(screen.getByText('제안 1 · 항목 ID는 현재 결과에서 검색')).toBeVisible();
  expect(screen.getByRole('button', { name: '항목 · two' })).toBeVisible();

  fireEvent.click(within(screen.getByRole('group', { name: 'Color' })).getByRole('button', { name: 'red만 선택' }));
  expect(screen.queryByRole('button', { name: '항목 · two' })).toBeNull();
  expect(screen.queryByText(countLine)).toBeNull();
  expect(screen.getByRole('row', { name: 'two' })).toBeVisible();

  fireEvent.change(search, { target: { value: 'Size' } });
  expect(screen.getByRole('button', { name: 'Size · L (0)' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Size · S (1)' })).toBeVisible();
  expect(screen.queryByText(countLine)).toBeNull();

  fireEvent.change(search, { target: { value: 'two' } });
  expect(await screen.findByText('제안 0 · 항목 ID는 현재 결과에서 검색')).toBeVisible();
  expect(screen.queryByRole('button', { name: '항목 · two' })).toBeNull();
});

it('keeps the accessible name truthful while reserving the last settled label width during direct-mode recompute', async () => {
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items}
    value={{ rule: {}, fixed: null }} onApply={vi.fn()} applyMode="direct" initialFacet="color" /></I18nProvider>);
  expect(screen.getByRole('button', { name: '조건 적용 · 2' })).toBeEnabled();

  fireEvent.click(within(screen.getByRole('group', { name: 'Color' })).getByRole('button', { name: 'red만 선택' }));
  const busy = screen.getByRole('button', { name: '적용' });
  expect(busy).toHaveAttribute('aria-busy', 'true');
  expect(busy).toBeDisabled();

  // The last settled label reserves width in the same grid cell without entering the accessible name.
  const sizer = within(busy).getByText('조건 적용 · 2');
  expect(sizer).toHaveAttribute('aria-hidden', 'true');
  expect(sizer).toHaveClass('col-start-1', 'row-start-1');
  expect(within(busy).getByText('적용')).toHaveClass('col-start-1', 'row-start-1');

  await screen.findByRole('button', { name: '조건 적용 · 1' });
});

it('in direct mode Escape closes an open facet before closing the dialog', async () => {
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={onOpenChange} title="Choose" facets={facets} items={items}
    value={{ rule: {}, fixed: null }} onApply={vi.fn()} applyMode="direct" initialFacet="color" /></I18nProvider>);
  expect(screen.getAllByRole('button', { name: '취소' })).toHaveLength(1);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('group', { name: 'Color' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Color 2개' })).toHaveFocus();
  expect(onOpenChange).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});

it('shows the first narrowed value plus the remaining count and the count of an unrestricted facet', () => {
  const extra = { id: 'three', facets: { color: 'green', size: 'XL' } };
  const groups = { id: 'customGroup', label: 'Custom groups', values: ['g1', 'g2'], defaultSelection: 'none' } as const;
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={[...facets, groups]} items={[...items, extra]} value={{ rule: { color: ['red', 'blue'] }, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
  expect(screen.getByRole('button', { name: 'Color red 외 1' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Size 3개' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Custom groups 2개' }));
  const group = screen.getByRole('checkbox', { name: 'g1' });
  expect(group).not.toBeChecked();
  fireEvent.click(group);
  expect(screen.getByRole('button', { name: 'Custom groups g1' })).toBeVisible();
  fireEvent.click(group);
  expect(screen.getByRole('button', { name: 'Custom groups 0개' })).toBeVisible();
});

// #2181: the suggestion counts follow the screen language through formatNumber, never the browser locale.
it('prints the suggestion counts in the screen language, not the browser locale', () => {
  const locales: unknown[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(Intl.NumberFormat.prototype, 'format')!;
  Object.defineProperty(Intl.NumberFormat.prototype, 'format', { ...descriptor, get(this: Intl.NumberFormat) { locales.push(this.resolvedOptions().locale); return descriptor.get!.call(this); } });
  const toLocaleString = Number.prototype.toLocaleString;
  vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(function (this: number, ...args: Parameters<number['toLocaleString']>) { locales.push(args[0]); return toLocaleString.apply(this, args); });
  try {
    render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose" facets={facets} items={items} value={{ rule: {}, fixed: null }} onApply={vi.fn()} /></I18nProvider>);
    fireEvent.change(screen.getByRole('textbox', { name: '값 또는 항목 ID 검색' }), { target: { value: 'red' } });
    expect(screen.getByText(/^제안 1 · /)).toBeVisible();
    expect(locales.length).toBeGreaterThan(0);
    expect(new Set(locales)).toEqual(new Set(['ko-KR']));
  } finally {
    Object.defineProperty(Intl.NumberFormat.prototype, 'format', descriptor);
  }
});

const reopenCases: readonly {
  label: string;
  fixture: readonly FacetedSetItem[];
  expectedRule: FacetedSetValue['rule'];
  expectedCount: number;
  expectedHiddenRow: string | null;
}[] = [
  {
    label: 'unclassified items exist',
    fixture: [
      { id: 'E1', facets: { line: 'L1' } },
      { id: 'E2', facets: { line: 'L2' } },
      { id: 'E3', facets: {} },
    ],
    expectedRule: { line: ['L1', 'L2'] },
    expectedCount: 2,
    expectedHiddenRow: 'E3',
  },
  {
    label: 'all items are covered',
    fixture: [
      { id: 'E1', facets: { line: 'L1' } },
      { id: 'E2', facets: { line: 'L2' } },
    ],
    expectedRule: {},
    expectedCount: 2,
    expectedHiddenRow: null,
  },
];

it.each(reopenCases)('applies a reopened multi-value rule exhausting known values without edits when $label', ({ fixture, expectedRule, expectedCount, expectedHiddenRow }) => {
  const apply = vi.fn();
  render(<I18nProvider><FacetedSetDialog open onOpenChange={vi.fn()} title="Choose"
    facets={[{ id: 'line', label: 'Line' }]} items={fixture}
    value={{ rule: { line: ['L1', 'L2'] }, fixed: null }} onApply={apply} /></I18nProvider>);
  const table = within(screen.getByRole('table'));
  expect(table.getByRole('row', { name: 'E1' })).toBeVisible();
  expect(table.getByRole('row', { name: 'E2' })).toBeVisible();
  if (expectedHiddenRow) expect(table.queryByRole('row', { name: expectedHiddenRow })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: `조건 적용 · ${expectedCount}` }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ rule: expectedRule, fixed: null });
});
