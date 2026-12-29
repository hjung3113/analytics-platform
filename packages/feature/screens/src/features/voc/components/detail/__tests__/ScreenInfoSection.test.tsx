// #4694 — the screen a VOC was filed from: what is always visible, what folds, and when nothing is drawn.
import type { VocDetailEnvelope } from '@ap/feature-shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ScreenInfoSection } from '../ScreenInfoSection';

type ScreenContext = NonNullable<VocDetailEnvelope['screen_context']>;
type Item = ScreenContext['items'][number];

const TRACE = 'client-sample-0001';
const LONG = 'x'.repeat(64 * 1024);
const conditions = (count: number): Item[] =>
  Array.from({ length: count }, (_, i) => ({ label: `조건 ${i + 1}`, value: `값 ${i + 1}` }));
const context = (over: Partial<ScreenContext> = {}): ScreenContext => ({ screen: '사이클타임', items: [], path: null, ...over });

const show = (screen_context: VocDetailEnvelope['screen_context'], trace_id: string | null = null) =>
  render(<ScreenInfoSection voc={{ screen_context, trace_id }} />);
/** The visible rows as `label=value`, in document order. */
const rows = () =>
  screen.queryAllByRole('term').map((term) => `${term.textContent}=${term.nextElementSibling?.textContent}`);
const more = () => screen.queryByRole('button', { name: '조건 더 보기' });

describe('<ScreenInfoSection>', () => {
  it.each([
    ['null', null],
    ['missing', undefined],
    ['without a screen, items and path', context({ screen: null })],
  ])('draws nothing when the screen info is %s', (_name, value) => {
    const { container } = show(value);
    expect(container.childElementCount).toBe(0);
  });

  it('takes «화면» from `screen`, and leaves an item with that label an ordinary condition', () => {
    show(context({ items: [{ label: '화면', value: '다른 값' }] }));
    expect(screen.getByRole('heading', { name: '화면 정보' })).toBeInTheDocument();
    expect(rows()).toEqual(['화면=사이클타임', '화면=다른 값']);
  });

  it('shows both items of the same label', () => {
    show(context({ items: [{ label: '설비', value: 'SAMPLE-01' }, { label: '설비', value: 'SAMPLE-02' }] }));
    expect(rows()).toEqual(['화면=사이클타임', '설비=SAMPLE-01', '설비=SAMPLE-02']);
  });

  it('says that a value is empty', () => {
    show(context({ items: [{ label: '검색어', value: '' }] }));
    expect(rows()).toEqual(['화면=사이클타임', '검색어=값 없음']);
  });

  it.each([1, 2])('does not fold when only %i would hide', (extra) => {
    show(context({ items: conditions(3 + extra) }));
    expect(rows()).toHaveLength(1 + 3 + extra);
    expect(more()).toBeNull();
  });

  it('folds many conditions with «화면» and the Trace ID visible, also when the Trace ID is last', () => {
    show(context({ items: [...conditions(8), { label: 'Trace ID', value: TRACE }] }), TRACE);
    expect(rows()).toEqual(['화면=사이클타임', '조건 1=값 1', '조건 2=값 2', '조건 3=값 3', `Trace ID=${TRACE}`]);
    expect(more()).toHaveAttribute('aria-expanded', 'false');
  });

  it('finds the Trace ID by the value of the VOC, never by its label', () => {
    show(context({ items: [...conditions(8), { label: 'Trace ID', value: 'client-other-0002' }] }), TRACE);
    expect(rows()).toEqual(['화면=사이클타임', '조건 1=값 1', '조건 2=값 2', '조건 3=값 3']);
  });

  it('opens and closes by keyboard, in the stored order, with the focus on the button', async () => {
    const user = userEvent.setup();
    const items = [...conditions(8), { label: 'Trace ID', value: TRACE }];
    show(context({ items }), TRACE);
    const button = screen.getByRole('button', { name: '조건 더 보기' });
    const list = document.getElementById(button.getAttribute('aria-controls') ?? '');
    expect(list).not.toBeNull();
    await user.tab();
    expect(button).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleName('접기');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(within(list as HTMLElement).getAllByRole('term')).toHaveLength(10);
    expect(rows()).toEqual(['화면=사이클타임', ...items.map(({ label, value }) => `${label}=${value}`)]);

    await user.keyboard(' ');
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleName('조건 더 보기');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(rows()).toHaveLength(5);
  });

  it('starts a long value folded, even alone, and shows all of it once opened', async () => {
    const user = userEvent.setup();
    show(context({ items: [{ label: '필터', value: LONG }, ...conditions(4)] }));
    // The fourth short condition stays: only the long value hides.
    expect(rows()).toEqual(['화면=사이클타임', '조건 1=값 1', '조건 2=값 2', '조건 3=값 3', '조건 4=값 4']);
    await user.click(screen.getByRole('button', { name: '조건 더 보기' }));
    const value = screen.getByText('필터').closest('dt')?.nextElementSibling;
    expect(value?.textContent === LONG).toBe(true);
    expect(value).toHaveClass('min-w-0', 'wrap-anywhere');
  });

  it('keeps a way to the conditions when a long value is all there is', () => {
    show(context({ screen: null, items: [{ label: '필터', value: LONG }] }));
    expect(rows()).toEqual([]);
    expect(more()).toBeInTheDocument();
  });

  it('links to the stored path in a new tab', () => {
    const path = '/mars/cycle-time?from=2026-12-17&q=a%20b';
    show(context({ screen: null, path }));
    const link = screen.getByRole('link', { name: '화면 열기' });
    expect(link).toHaveAttribute('href', path);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(rows()).toEqual([]);
  });

  it('has no link without a path', () => {
    show(context());
    expect(screen.queryByRole('link')).toBeNull();
  });
});
