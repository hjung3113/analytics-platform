import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusBadgeFrame } from '../StatusBadgeFrame';

// Carried over from the removed domain badge tests (ADR-0050): the frame owns token and tint forwarding.
describe('StatusBadgeFrame token and tint', () => {
  it('puts the caller token on data-token and builds the 12% tint style from it with a tone', () => {
    const { container } = render(<StatusBadgeFrame appearance="compact" tone="danger" token="--example-token">x</StatusBadgeFrame>);
    const frame = container.querySelector('[data-token="--example-token"]') as HTMLElement;
    expect(frame).not.toBeNull();
    expect(frame.style.getPropertyValue('--status-badge-tint')).toBe('rgb(var(--example-token) / 0.12)');
    expect(frame.className).toContain('bg-(--status-badge-tint)');
  });

  it('uses the caller text class over the tone text class', () => {
    const { container } = render(
      <StatusBadgeFrame appearance="compact" tone="danger" token="--example-token" textClassName="text-example-label">x</StatusBadgeFrame>,
    );
    const frame = container.querySelector('[data-token]') as HTMLElement;
    expect(frame).toHaveClass('text-example-label');
    expect(frame).not.toHaveClass('text-text-danger-label');
  });

  it('keeps the caller style and merges the tint into it', () => {
    const { container } = render(
      <StatusBadgeFrame appearance="compact" tone="success" token="--example-token" style={{ minWidth: '3px' }}>x</StatusBadgeFrame>,
    );
    const frame = container.querySelector('[data-token]') as HTMLElement;
    expect(frame.style.minWidth).toBe('3px');
    expect(frame.style.getPropertyValue('--status-badge-tint')).toBe('rgb(var(--example-token) / 0.12)');
  });

  it('without a token it forwards only the caller style and sets no data-token', () => {
    const { container } = render(
      <StatusBadgeFrame appearance="compact" tone="success" style={{ minWidth: '3px' }}>x</StatusBadgeFrame>,
    );
    const frame = container.firstElementChild as HTMLElement;
    expect(frame.hasAttribute('data-token')).toBe(false);
    expect(frame.style.getPropertyValue('--status-badge-tint')).toBe('');
    expect(frame.style.minWidth).toBe('3px');
  });
});

describe('StatusBadgeFrame defaults without opt-in', () => {
  it('sets no data-token on a task badge without a token or dot', () => {
    const { getByText } = render(<StatusBadgeFrame appearance="task" tone="success">x</StatusBadgeFrame>);
    expect(getByText('x').hasAttribute('data-token')).toBe(false);
  });

  it('keeps the caller tint class next to a built-in dot', () => {
    const { getByText } = render(<StatusBadgeFrame appearance="compact" tone="success" tintClassName="bg-surface-card" dot>x</StatusBadgeFrame>);
    const frame = getByText('x');
    expect(frame).toHaveClass('bg-surface-card');
    expect(frame.style.getPropertyValue('--status-badge-tint')).toBe('');
    expect(frame.hasAttribute('data-token')).toBe(false);
    expect(frame.firstChild instanceof HTMLElement && frame.firstChild.classList.contains('bg-accent-success')).toBe(true);
  });
});

describe('StatusBadgeFrame leading dot', () => {
  it.each([
    { tone: 'internal-todo', token: '--status-internal-todo', dotClass: 'bg-status-internal-todo' },
    { tone: 'internal-doing', token: '--status-internal-doing', dotClass: 'bg-status-internal-doing' },
    { tone: 'internal-done', token: '--status-internal-done', dotClass: 'bg-status-internal-done' },
    { tone: 'danger', token: '--text-danger', dotClass: 'bg-accent-danger' },
    { tone: 'muted', token: '--text-muted', dotClass: 'bg-accent-neutral' },
    { tone: 'success', token: '--text-success', dotClass: 'bg-accent-success' },
    { tone: 'warning', token: '--text-warning', dotClass: 'bg-accent-warn' },
  ] as const)('renders a decorative $tone dot before the compact label', ({ tone, token, dotClass }) => {
    const { getByText } = render(<StatusBadgeFrame appearance="compact" tone={tone} dot>x</StatusBadgeFrame>);
    const frame = getByText('x');
    expect({
      token: frame.dataset.token,
      tint: frame.style.getPropertyValue('--status-badge-tint'),
      compact: frame.classList.contains('h-5'),
      dot: frame.firstChild instanceof HTMLElement && frame.firstChild.classList.contains(dotClass),
      ariaHidden: frame.firstElementChild?.getAttribute('aria-hidden'),
    }).toEqual({
      token,
      tint: `rgb(var(${token}) / 0.12)`,
      compact: true,
      dot: true,
      ariaHidden: 'true',
    });
  });

  it.each([
    { name: 'dot is omitted', dot: undefined, tone: 'muted' },
    { name: 'tone is omitted', dot: true, tone: undefined },
    { name: 'a custom indicator is supplied', dot: true, tone: 'muted', indicator: <span>Custom</span> },
  ] as const)('renders only the supplied indicator when $name', ({ dot, tone, ...rest }) => {
    const indicator = 'indicator' in rest ? rest.indicator : undefined;
    const { getByText } = render(
      <StatusBadgeFrame
        appearance="compact"
        {...(dot === undefined ? {} : { dot })}
        {...(tone === undefined ? {} : { tone })}
        indicator={indicator}
      >
        x
      </StatusBadgeFrame>,
    );
    const frame = getByText('x');
    expect(Array.from(frame.children, (child) => child.textContent)).toEqual(indicator ? ['Custom'] : []);
  });
});
