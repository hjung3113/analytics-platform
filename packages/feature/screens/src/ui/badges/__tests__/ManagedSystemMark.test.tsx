import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ManagedSystemMark } from '../ManagedSystemMark.js';
import { managedSystemMarkColor } from '../managed-system-mark.js';

describe('ManagedSystemMark', () => {
  it.each([
    ['tableau', 'text-white'],
    ['power-bi', 'text-entity-icon-foreground-dark'],
    ['looker', 'text-entity-icon-foreground-dark'],
    ['metabase', 'text-entity-icon-foreground-dark'],
    ['example', 'text-white'],
  ])('uses readable initials on the %s identity fill', (slug, textClass) => {
    const color = managedSystemMarkColor(slug);
    render(<ManagedSystemMark label="Example" color={color} size={22} />);
    const mark = screen.getByText('Example');
    expect(mark).toHaveClass('bg-(--managed-system-mark-color)', textClass);
    expect(mark.style.getPropertyValue('--managed-system-mark-color')).toBe(color);
  });
  it('keeps font classes nondecreasing from size 18 through 22 to 28', () => {
    render(<>{([18, 22, 28] as const).map(size => (
      <ManagedSystemMark key={size} label={`mark-${size}`} color="rgb(var(--managed-system-power-bi) / 1)" size={size} />
    ))}</>);
    // All three use the same 11px token, so 18 <= 22 <= 28 holds without changing size 28.
    for (const size of [18, 22, 28]) {
      expect(screen.getByText(`mark-${size}`)).toHaveClass('text-tiny');
      expect(screen.getByText(`mark-${size}`)).not.toHaveClass('text-caption');
    }
  });

  it('renders the supplied initials decoratively at the requested size', () => {
    render(
      <ManagedSystemMark label="PB" color="rgb(var(--managed-system-power-bi) / 1)" size={22} />,
    );

    expect(screen.getByText('PB')).toHaveAttribute('aria-hidden', 'true');
  });
});
