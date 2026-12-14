/// <reference types="@testing-library/jest-dom" />
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { UserAvatar } from '../UserAvatar.js';

describe('UserAvatar', () => {
  it('shows uppercase first char of display_name as initial', () => {
    const { container } = render(
      <UserAvatar user={{ display_name: 'alice' }} />,
    );
    expect(container.textContent).toBe('A');
  });

  it('shows uppercase initial for a Latin name', () => {
    const { container } = render(
      <UserAvatar user={{ display_name: 'Bob Smith' }} />,
    );
    expect(container.textContent).toBe('B');
  });

  it('renders first Hangul syllable as-is (no transformation)', () => {
    const { container } = render(
      <UserAvatar user={{ display_name: '김철수' }} />,
    );
    // '김'.toUpperCase() === '김' — unchanged
    expect(container.textContent).toBe('김');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['blank', { display_name: '' }],
    ['whitespace-only', { display_name: '   ' }],
    ['bare UUID', { display_name: '99999999-9999-4999-8999-999999999999' }],
  ] as const)('draws empty dashed circle with accessible «이름 확인 불가» name when user is %s', (_kind, user) => {
    const { container } = render(<UserAvatar user={user} />);
    const circle = screen.getByRole('img', { name: '이름 확인 불가' });
    expect(circle).toHaveClass('border-dashed');
    expect(container.textContent).toBe('');
  });

  it('supports localized unavailableLabel and decorative mode on empty circle', () => {
    const { rerender, container } = render(<UserAvatar user={null} unavailableLabel="Name unavailable" />);
    expect(screen.getByRole('img', { name: 'Name unavailable' })).toHaveClass('border-dashed');

    rerender(<UserAvatar user={null} decorative />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.querySelector('.border-dashed')).toHaveAttribute('aria-hidden', 'true');
  });

  it('draws empty dashed circle with «…» accessible name while pending', () => {
    const { container } = render(<UserAvatar user={null} pending />);
    expect(screen.getByRole('img', { name: '…' })).toHaveClass('border-dashed');
    expect(container.textContent).toBe('');
  });
});
