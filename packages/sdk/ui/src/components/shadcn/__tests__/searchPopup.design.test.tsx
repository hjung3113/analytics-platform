import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Combobox, type ComboboxProps } from '../combobox.js';
import { MultiCombobox, type MultiComboboxProps } from '../multi-combobox.js';
import {
  SEARCH_POPUP_MULTI_COPY,
  SEARCH_POPUP_SAMPLE_OPTIONS,
  searchPopupSharedMeanings,
  searchPopupStates,
  type SearchPopupCheck,
} from '../searchPopup.design.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function assertNever(value: never): never {
  throw new Error(`Unhandled search.popup state check: ${String(value)}`);
}

function renderCombobox(overrides: Partial<ComboboxProps> = {}) {
  const onChange = vi.fn();
  const view = render(
    <Combobox
      options={[...SEARCH_POPUP_SAMPLE_OPTIONS]}
      value={null}
      onChange={onChange}
      placeholder="항목 선택…"
      searchPlaceholder="항목 검색…"
      listboxLabel="선택 가능 목록"
      emptyText="일치하는 항목이 없습니다"
      {...overrides}
    />,
  );
  return { ...view, onChange };
}

function renderMulti(overrides: Partial<MultiComboboxProps> = {}) {
  const onValuesChange = vi.fn();
  const base = {
    ...SEARCH_POPUP_MULTI_COPY,
    options: SEARCH_POPUP_SAMPLE_OPTIONS,
    values: [] as readonly string[],
    onValuesChange,
    ...overrides,
  };
  const view = render(<MultiCombobox {...(base as MultiComboboxProps)} />);
  return { ...view, onValuesChange };
}

describe('search.popup state definitions (#4132)', () => {
  it('inherits the shared selection, focus and value-preservation meanings', () => {
    expect(searchPopupSharedMeanings.selection.trim().length).toBeGreaterThan(0);
    expect(searchPopupSharedMeanings.focus.trim().length).toBeGreaterThan(0);
    expect(searchPopupSharedMeanings.valuePreservation.trim().length).toBeGreaterThan(0);
  });

  for (const [state, design] of Object.entries(searchPopupStates)) {
    if ('reason' in design) {
      it(`${state} documents why it is not drawn`, () => {
        expect(design.reason.trim().length).toBeGreaterThan(0);
      });
      continue;
    }

    it(state, async () => {
      const check: SearchPopupCheck = design.check;
      const { sample } = design;

      switch (check) {
        case 'closed-empty': {
          renderCombobox(sample.combobox);
          const comboTrigger = screen.getByRole('combobox');
          expect(comboTrigger).toHaveAttribute('aria-expanded', 'false');
          expect(comboTrigger).toHaveClass('h-10', 'border-border-control', 'bg-surface-field', 'text-text-muted');
          cleanup();
          renderMulti(sample.multi);
          const multiTrigger = screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label });
          expect(multiTrigger).toHaveAttribute('aria-expanded', 'false');
          expect(multiTrigger.closest('div[class*="min-h-"]')).toHaveClass('min-h-10', 'border-border-control', 'bg-surface-field');
          break;
        }
        case 'closed-selected': {
          renderCombobox(sample.combobox);
          const trigger = screen.getByRole('combobox');
          expect(trigger).toHaveTextContent('SYN-A · 식각');
          expect(trigger).toHaveClass('text-text-primary');
          expect(trigger).not.toHaveClass('text-text-muted');
          cleanup();
          renderMulti({ ...sample.multi, clearAction: { label: '초기화', onClear: vi.fn() } });
          expect(screen.getByRole('button', { name: 'SYN-A · 식각 선택 해제' })).toBeInTheDocument();
          expect(screen.getByRole('button', { name: '선택 3건' })).toHaveTextContent('+1');
          expect(screen.getByRole('button', { name: '초기화' })).toBeInTheDocument();
          break;
        }
        case 'closed-invalid': {
          renderCombobox(sample.combobox);
          expect(screen.getByRole('combobox')).toHaveAttribute('aria-invalid', 'true');
          expect(screen.getByRole('combobox').className).toContain('aria-invalid:border-accent-danger');
          cleanup();
          renderMulti(sample.multi);
          const multiTrigger = screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label });
          expect(multiTrigger).toHaveAttribute('aria-invalid', 'true');
          expect(multiTrigger.closest('div[class*="has-"]')?.className).toContain('border-accent-danger');
          break;
        }
        case 'closed-disabled': {
          const { onChange } = renderCombobox(sample.combobox);
          const comboTrigger = screen.getByRole('combobox');
          expect(comboTrigger).toBeDisabled();
          expect(comboTrigger.className).toContain('disabled:opacity-50');
          fireEvent.click(comboTrigger);
          expect(screen.queryByRole('listbox')).toBeNull();
          expect(onChange).not.toHaveBeenCalled();
          cleanup();
          renderMulti(sample.multi);
          const multiTrigger = screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label });
          expect(multiTrigger).toBeDisabled();
          fireEvent.click(multiTrigger);
          expect(screen.queryByRole('listbox')).toBeNull();
          break;
        }
        case 'trigger-focus': {
          renderCombobox(sample.combobox);
          const comboTrigger = screen.getByRole('combobox');
          expect(comboTrigger).toHaveClass('focus-visible:ring-focus-ring');
          fireEvent.click(comboTrigger);
          fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
          await waitFor(() => expect(comboTrigger).toHaveFocus());
          cleanup();
          renderMulti(sample.multi);
          const multiTrigger = screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label });
          expect(multiTrigger).toHaveClass('focus-visible:ring-focus-ring');
          fireEvent.click(multiTrigger);
          fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
          await waitFor(() => expect(multiTrigger).toHaveFocus());
          break;
        }
        case 'open-idle': {
          renderCombobox(sample.combobox);
          fireEvent.click(screen.getByRole('combobox'));
          const comboInput = screen.getByRole('textbox');
          expect(comboInput).toHaveFocus();
          expect(comboInput).toHaveClass('popup-search-field', 'rounded-md');
          expect(comboInput).not.toHaveAttribute('aria-activedescendant');
          expect(screen.getByRole('listbox')).toHaveClass('popup-search-inset');
          // Today's closed-trigger ArrowUp behaviour differs between Combobox (first) and MultiCombobox (last).
          fireEvent.keyDown(comboInput, { key: 'Escape' });
          fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowUp' });
          expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-activedescendant');
          cleanup();
          renderMulti(sample.multi);
          const multiTrigger = screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label });
          fireEvent.click(multiTrigger);
          const multiInput = screen.getByRole('combobox');
          expect(multiInput).toHaveFocus();
          expect(multiInput).toHaveClass('popup-search-field', 'rounded-md');
          expect(multiInput).not.toHaveAttribute('aria-activedescendant');
          fireEvent.keyDown(multiInput, { key: 'Escape' });
          fireEvent.keyDown(multiTrigger, { key: 'ArrowUp' });
          expect(screen.getByRole('combobox')).toHaveAttribute(
            'aria-activedescendant',
            screen.getByRole('option', { name: /SYN-D/ }).id,
          );
          break;
        }
        case 'open-filtering': {
          const { onChange } = renderCombobox(sample.combobox);
          fireEvent.click(screen.getByRole('combobox'));
          const input = screen.getByRole('textbox');
          fireEvent.keyDown(input, { key: 'ArrowDown' });
          expect(input).toHaveAttribute('aria-activedescendant');
          fireEvent.change(input, { target: { value: sample.query ?? '세정' } });
          expect(screen.getAllByRole('option')).toHaveLength(1);
          expect(screen.getByRole('option', { name: /SYN-C/ })).toBeInTheDocument();
          expect(input).not.toHaveAttribute('aria-activedescendant');
          expect(onChange).not.toHaveBeenCalled();
          break;
        }
        case 'option-active': {
          renderCombobox(sample.combobox);
          fireEvent.click(screen.getByRole('combobox'));
          const input = screen.getByRole('textbox');
          fireEvent.keyDown(input, { key: 'ArrowDown' });
          const first = screen.getAllByRole('option')[0]!;
          expect(input).toHaveFocus();
          expect(input).toHaveAttribute('aria-activedescendant', first.id);
          expect(first).toHaveClass('popup-search-option-active', 'forced-active-outline');
          break;
        }
        case 'option-selected': {
          renderMulti(sample.multi);
          fireEvent.click(screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }));
          const input = screen.getByRole('combobox');
          fireEvent.keyDown(input, { key: 'ArrowDown' });
          const first = screen.getAllByRole('option')[0]!;
          expect(first).toHaveAttribute('aria-selected', 'true');
          expect(first).toHaveClass('font-medium', 'popup-search-option-active', 'forced-active-outline');
          expect(first.querySelector('svg')).toHaveClass('opacity-100');
          break;
        }
        case 'option-disabled': {
          const { onChange } = renderCombobox(sample.combobox);
          fireEvent.click(screen.getByRole('combobox'));
          const disabledOption = screen.getByRole('option', { name: /SYN-B/ });
          expect(disabledOption).toHaveAttribute('aria-disabled', 'true');
          expect(disabledOption).toHaveClass('opacity-50', 'cursor-not-allowed');
          fireEvent.click(disabledOption);
          expect(onChange).not.toHaveBeenCalled();
          const input = screen.getByRole('textbox');
          fireEvent.keyDown(input, { key: 'ArrowDown' });
          fireEvent.keyDown(input, { key: 'ArrowDown' });
          expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: /SYN-C/ }).id);
          break;
        }
        case 'open-empty': {
          renderCombobox(sample.combobox);
          fireEvent.click(screen.getByRole('combobox'));
          fireEvent.change(screen.getByRole('textbox'), { target: { value: sample.query ?? '없는항목' } });
          const comboEmpty = screen.getByText('일치하는 항목이 없습니다');
          expect(comboEmpty).toHaveClass('text-text-muted');
          cleanup();
          renderMulti(sample.multi);
          fireEvent.click(screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }));
          fireEvent.change(screen.getByRole('combobox'), { target: { value: sample.query ?? '없는항목' } });
          expect(screen.getByText('일치하는 항목이 없습니다')).toHaveClass('text-text-secondary');
          break;
        }
        case 'open-loading': {
          renderCombobox(sample.combobox);
          fireEvent.click(screen.getByRole('combobox'));
          expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'true');
          expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
          cleanup();
          renderMulti(sample.multi);
          fireEvent.click(screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }));
          expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'true');
          expect(screen.getByRole('status')).toHaveTextContent('불러오는 중…');
          break;
        }
        case 'open-has-more': {
          const onLoadMore = vi.fn();
          renderCombobox({ ...sample.combobox, onLoadMore });
          fireEvent.click(screen.getByRole('combobox'));
          const comboMore = screen.getByRole('button', { name: '더 보기' });
          expect(comboMore).toHaveClass('text-accent-primary', 'border-border-subtle');
          fireEvent.click(comboMore);
          expect(onLoadMore).toHaveBeenCalledOnce();
          cleanup();
          const onMultiLoadMore = vi.fn();
          renderMulti({ ...sample.multi, onLoadMore: onMultiLoadMore });
          fireEvent.click(screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }));
          const multiInput = screen.getByRole('combobox');
          fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
          expect(onMultiLoadMore).toHaveBeenCalledOnce();
          expect(multiInput).toHaveFocus();
          break;
        }
        case 'open-error': {
          const onRetry = vi.fn();
          renderMulti({ ...sample.multi, onRetry });
          fireEvent.click(screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }));
          const alert = screen.getByRole('alert');
          expect(alert).toHaveTextContent('목록을 불러오지 못했습니다.');
          expect(alert).toHaveClass('text-text-danger-label');
          fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
          expect(onRetry).toHaveBeenCalledOnce();
          break;
        }
        case 'open-selected-view': {
          renderMulti(sample.multi);
          fireEvent.click(screen.getByRole('button', { name: '선택 3건' }));
          const region = screen.getByRole('region', { name: '선택 3건' });
          expect(region).toHaveClass('focus-visible:ring-focus-ring');
          expect(within(region).getByRole('button', { name: '모두 해제' })).toBeInTheDocument();
          break;
        }
        case 'open-max-selected': {
          const { onValuesChange } = renderMulti(sample.multi);
          fireEvent.click(screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }));
          expect(screen.getByRole('note')).toHaveTextContent('최대 2건까지 고를 수 있습니다.');
          // Today's behaviour: unselected option stays clickable/not aria-disabled, but toggle ignores additions at limit.
          const unselected = screen.getByRole('option', { name: /SYN-D/ });
          expect(unselected).not.toHaveAttribute('aria-disabled', 'true');
          fireEvent.click(unselected);
          expect(onValuesChange).not.toHaveBeenCalled();
          break;
        }
        case 'open-ime-composing': {
          const { onChange } = renderCombobox(sample.combobox);
          fireEvent.click(screen.getByRole('combobox'));
          const input = screen.getByRole('textbox');
          fireEvent.keyDown(input, { key: 'ArrowDown' });
          const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true });
          fireEvent(input, composingEnter);
          expect(onChange).not.toHaveBeenCalled();
          expect(input).toHaveFocus();
          break;
        }
        default:
          assertNever(check);
      }
    });
  }
});
