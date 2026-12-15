import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Combobox, type ComboboxProps } from '../combobox.js';
import { MultiCombobox, type MultiComboboxProps } from '../multi-combobox.js';
import {
  SEARCH_POPUP_MULTI_COPY,
  SEARCH_POPUP_SAMPLE_OPTIONS,
  searchPopupSharedMeanings,
  searchPopupStates,
  type SearchPopupRenderedId,
  type SearchPopupSample,
  type SearchPopupSurface,
} from '../searchPopup.design.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function assertNever(value: never): never {
  throw new Error(`Unhandled search.popup state: ${String(value)}`);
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

function reach(sample: SearchPopupSample, surface: SearchPopupSurface, beforeQuery?: (input: HTMLElement) => void) {
  const multi = surface === 'multi-combobox';
  const input = () => screen.getByRole(multi ? 'combobox' : 'textbox');
  const trigger = () => multi ? screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }) : screen.getByRole('combobox');
  for (const step of sample.steps ?? []) {
    switch (step.kind) {
      case 'focus-trigger':
        trigger().focus();
        break;
      case 'open':
        fireEvent.click(trigger());
        break;
      case 'open-selected':
        fireEvent.click(screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.selectedSummaryLabel(sample.multi?.values?.length ?? 0) }));
        break;
      case 'query':
        beforeQuery?.(input());
        fireEvent.change(input(), { target: { value: step.value } });
        break;
      case 'arrow-down':
        fireEvent.keyDown(input(), { key: 'ArrowDown' });
        break;
      case 'composing-enter': {
        const { variant } = step;
        switch (variant) {
          case 'native':
            fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
            break;
          case 'legacy':
            fireEvent.keyDown(input(), { key: 'Enter', keyCode: 229 });
            break;
          case 'after-composition':
            fireEvent.compositionStart(input());
            fireEvent.compositionEnd(input());
            fireEvent.keyDown(input(), { key: 'Enter' });
            break;
          default:
            assertNever(variant);
        }
        break;
      }
      default:
        assertNever(step);
    }
  }
}

function forEachOpenSurface(
  sample: SearchPopupSample,
  check: (input: HTMLElement, change: ReturnType<typeof vi.fn>, multi: boolean) => void,
  beforeQuery?: (input: HTMLElement) => void,
) {
  const other = sample.surface === 'combobox' ? 'multi-combobox' : 'combobox';
  for (const surface of [sample.surface, other] as const) {
    if (surface === 'combobox') {
      const combo = renderCombobox({ ...sample.combobox, onLoadMore: sample.combobox?.hasMore ? vi.fn() : undefined });
      reach(sample, surface, beforeQuery);
      check(screen.getByRole('textbox'), combo.onChange, false);
      combo.unmount();
    } else {
      const multi = renderMulti({ ...sample.multi, onLoadMore: sample.multi?.hasMore ? vi.fn() : undefined });
      reach(sample, surface, beforeQuery);
      check(screen.getByRole('combobox'), multi.onValuesChange, true);
      multi.unmount();
    }
  }
}

describe('search.popup state definitions (#4132)', () => {
  it.each([
    ['combobox', 'ArrowUp'],
    ['combobox', 'ArrowDown'],
    ['multi-combobox', 'ArrowUp'],
    ['multi-combobox', 'ArrowDown'],
  ] as const)('closed arrow leaves no active option when none eligible (%s, %s)', (surface, key) => {
    const options = [{ value: 'disabled', label: 'Disabled option', disabled: true }];
    const multi = surface === 'multi-combobox';
    if (multi) renderMulti({ options });
    else renderCombobox({ options });

    const trigger = multi ? screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }) : screen.getByRole('combobox');
    fireEvent.keyDown(trigger, { key });
    const input = screen.getByRole(multi ? 'combobox' : 'textbox');
    expect(screen.getByRole('option')).toHaveAttribute('aria-disabled', 'true');
    expect(input).toHaveFocus();
    expect(input).not.toHaveAttribute('aria-activedescendant');
  });

  it.each([
    ['Enter', '{Enter}'],
    ['Space', ' '],
  ])('native %s opens both filter popups idle', async (_key, keystroke) => {
    const user = userEvent.setup();
    const combo = renderCombobox();
    screen.getByRole('combobox').focus();
    await user.keyboard(keystroke);
    const comboInput = screen.getByRole('textbox');
    expect(comboInput).toHaveFocus();
    expect(comboInput).not.toHaveAttribute('aria-activedescendant');
    combo.unmount();

    renderMulti();
    screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }).focus();
    await user.keyboard(keystroke);
    const multiInput = screen.getByRole('combobox');
    expect(multiInput).toHaveFocus();
    expect(multiInput).not.toHaveAttribute('aria-activedescendant');
  });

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
      const id = state as SearchPopupRenderedId;
      const { sample } = design;

      switch (id) {
        case 'density-default':
        case 'density-compact': {
          const compact = id === 'density-compact';
          const combo = renderCombobox(sample.combobox);
          expect(screen.getByRole('combobox')).toHaveClass(compact ? 'h-8' : 'h-10');
          combo.unmount();
          renderMulti(sample.multi);
          const trigger = screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label });
          expect(trigger.closest('.border-border-control')).toHaveClass(compact ? 'min-h-8' : 'min-h-10');
          if (compact) expect(screen.getByRole('button', { name: /선택 해제/ })).toHaveClass('h-5');
          break;
        }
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
          renderMulti({ ...sample.multi, clearAction: sample.clearLabel ? { label: sample.clearLabel, onClear: vi.fn() } : undefined });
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
          reach(sample, 'combobox');
          fireEvent.click(comboTrigger);
          fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
          await waitFor(() => expect(comboTrigger).toHaveFocus());
          cleanup();
          renderMulti(sample.multi);
          const multiTrigger = screen.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label });
          expect(multiTrigger).toHaveClass('focus-visible:ring-focus-ring');
          reach(sample, 'multi-combobox');
          fireEvent.click(multiTrigger);
          fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
          await waitFor(() => expect(multiTrigger).toHaveFocus());
          break;
        }
        case 'open-idle': {
          renderCombobox(sample.combobox);
          reach(sample, 'combobox');
          const comboInput = screen.getByRole('textbox');
          expect(comboInput).toHaveFocus();
          expect(comboInput).toHaveClass('popup-search-field', 'rounded-md');
          expect(comboInput).not.toHaveAttribute('aria-activedescendant');
          expect(screen.getByRole('listbox')).toHaveClass('popup-search-inset');
          cleanup();
          renderMulti(sample.multi);
          reach(sample, 'multi-combobox');
          const multiInput = screen.getByRole('combobox');
          expect(multiInput).toHaveFocus();
          expect(multiInput).toHaveClass('popup-search-field', 'rounded-md');
          expect(multiInput).not.toHaveAttribute('aria-activedescendant');
          break;
        }
        case 'open-filtering': {
          forEachOpenSurface(sample, (input, onChange) => {
            expect(input).toHaveFocus();
            expect(screen.getAllByRole('option')).toHaveLength(1);
            expect(screen.getByRole('option', { name: /SYN-C/ })).toBeInTheDocument();
            expect(input).not.toHaveAttribute('aria-activedescendant');
            expect(onChange).not.toHaveBeenCalled();
          }, input => expect(input).toHaveAttribute('aria-activedescendant'));
          break;
        }
        case 'option-active': {
          forEachOpenSurface(sample, input => {
            const first = screen.getByRole('option', { name: /SYN-A/ });
            expect(input).toHaveFocus();
            expect(input).toHaveAttribute('aria-activedescendant', first.id);
            expect(first).toHaveClass('popup-search-option-active', 'forced-active-outline');
          });
          break;
        }
        case 'option-selected':
        case 'option-selected+active': {
          forEachOpenSurface(sample, input => {
            const first = screen.getByRole('option', { name: /SYN-A/ });
            expect(first).toHaveAttribute('aria-selected', 'true');
            expect(first).toHaveClass('font-medium');
            expect(first.querySelector('svg')).toHaveClass('opacity-100');
            if (id === 'option-selected+active') {
              expect(input).toHaveAttribute('aria-activedescendant', first.id);
              expect(first).toHaveClass('popup-search-option-active', 'forced-active-outline');
            } else {
              expect(input).not.toHaveAttribute('aria-activedescendant');
              expect(first).not.toHaveClass('popup-search-option-active');
            }
          });
          break;
        }
        case 'option-disabled': {
          forEachOpenSurface(sample, (input, onChange) => {
            const disabledOption = screen.getByRole('option', { name: /SYN-B/ });
            expect(disabledOption).toHaveAttribute('aria-disabled', 'true');
            expect(disabledOption).toHaveClass('opacity-50', 'cursor-not-allowed');
            fireEvent.click(disabledOption);
            expect(onChange).not.toHaveBeenCalled();
            fireEvent.keyDown(input, { key: 'ArrowDown' });
            fireEvent.keyDown(input, { key: 'ArrowDown' });
            expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: /SYN-C/ }).id);
          });
          break;
        }
        case 'open-empty': {
          renderCombobox(sample.combobox);
          reach(sample, 'combobox');
          const comboEmpty = screen.getByText('일치하는 항목이 없습니다');
          expect(comboEmpty).toHaveClass('text-text-muted');
          cleanup();
          renderMulti(sample.multi);
          reach(sample, 'multi-combobox');
          expect(screen.getByText('일치하는 항목이 없습니다')).toHaveClass('text-text-secondary');
          break;
        }
        case 'open-loading': {
          renderCombobox(sample.combobox);
          reach(sample, 'combobox');
          expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'true');
          expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
          cleanup();
          renderMulti(sample.multi);
          reach(sample, 'multi-combobox');
          expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'true');
          expect(screen.getByRole('status')).toHaveTextContent('불러오는 중…');
          break;
        }
        case 'open-loading+results':
        case 'open-loading+has-more': {
          forEachOpenSurface(sample, (_input, _onChange, multi) => {
            expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'true');
            expect(screen.getByRole('option', { name: /SYN-A/ })).toBeInTheDocument();
            if (multi) expect(screen.getByRole('status')).toHaveTextContent('불러오는 중…');
            if (id === 'open-loading+has-more') {
              expect(screen.getByRole('button', { name: multi ? '더 보기' : '불러오는 중…' })).toBeDisabled();
            } else if (!multi) {
              expect(screen.queryByText('불러오는 중…')).toBeNull();
            }
          });
          break;
        }
        case 'open-has-more': {
          const onLoadMore = vi.fn();
          renderCombobox({ ...sample.combobox, onLoadMore });
          reach(sample, 'combobox');
          const comboMore = screen.getByRole('button', { name: '더 보기' });
          expect(comboMore).toHaveClass('text-accent-primary', 'border-border-subtle');
          fireEvent.click(comboMore);
          expect(onLoadMore).toHaveBeenCalledOnce();
          cleanup();
          const onMultiLoadMore = vi.fn();
          renderMulti({ ...sample.multi, onLoadMore: onMultiLoadMore });
          reach(sample, 'multi-combobox');
          const multiInput = screen.getByRole('combobox');
          fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
          expect(onMultiLoadMore).toHaveBeenCalledOnce();
          expect(multiInput).toHaveFocus();
          break;
        }
        case 'open-error': {
          const onRetry = vi.fn();
          renderMulti({ ...sample.multi, onRetry });
          reach(sample, 'multi-combobox');
          const alert = screen.getByRole('alert');
          expect(alert).toHaveTextContent('목록을 불러오지 못했습니다.');
          expect(alert).toHaveClass('text-text-danger-label');
          fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
          expect(onRetry).toHaveBeenCalledOnce();
          break;
        }
        case 'open-selected-view': {
          renderMulti(sample.multi);
          reach(sample, 'multi-combobox');
          const region = screen.getByRole('region', { name: '선택 3건' });
          expect(region).toHaveClass('focus-visible:ring-focus-ring');
          expect(within(region).getByRole('button', { name: '모두 해제' })).toBeInTheDocument();
          break;
        }
        case 'open-max-selected': {
          const { onValuesChange } = renderMulti(sample.multi);
          reach(sample, 'multi-combobox');
          expect(screen.getByRole('note')).toHaveTextContent('최대 2건까지 고를 수 있습니다.');
          const unselected = screen.getByRole('option', { name: /SYN-D/ });
          expect.soft(unselected).toHaveAttribute('aria-disabled', 'true');
          expect.soft(unselected).toHaveAccessibleDescription('최대 2건까지 고를 수 있습니다.');
          fireEvent.click(unselected);
          expect(onValuesChange).not.toHaveBeenCalled();
          break;
        }
        case 'open-ime-composing': {
          forEachOpenSurface(sample, (input, onChange) => {
            expect(onChange).not.toHaveBeenCalled();
            expect(input).toHaveFocus();
            fireEvent.keyDown(input, { key: 'Enter' });
            expect(onChange).toHaveBeenCalledOnce();
          });
          break;
        }
        default:
          assertNever(id);
      }
    });
  }
});
