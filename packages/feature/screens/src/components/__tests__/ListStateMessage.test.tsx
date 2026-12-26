import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ListStateMessage } from '../ListStateMessage';

describe('ListStateMessage', () => {
  it('renders an empty message and invokes its action', () => {
    const onClick = vi.fn();
    render(
      <ListStateMessage
        variant="empty"
        title="Task가 없습니다."
        body="등록된 Task가 여기에 표시됩니다."
        action={{ label: '새로고침', onClick }}
      />,
    );

    expect(screen.getByText('Task가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('등록된 Task가 여기에 표시됩니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '새로고침' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId('list-state-message')).toHaveAttribute('data-variant', 'empty');
  });

  it('renders a filtered message and invokes its action', () => {
    const onClick = vi.fn();
    render(
      <ListStateMessage
        variant="filtered"
        title="현재 조건에 맞는 설문이 없습니다"
        body="상태: Draft"
        action={{ label: '필터 초기화', onClick }}
      />,
    );

    expect(screen.getByText('현재 조건에 맞는 설문이 없습니다')).toBeInTheDocument();
    expect(screen.getByText('상태: Draft')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '필터 초기화' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId('list-state-message')).toHaveAttribute('data-variant', 'filtered');
  });

  it('renders an error message and invokes its action', () => {
    const onClick = vi.fn();
    render(
      <ListStateMessage
        variant="error"
        title="Finding 목록을 불러오지 못했습니다"
        body="잠시 후 다시 시도하세요."
        action={{ label: '다시 시도', onClick }}
      />,
    );

    expect(screen.getByText('Finding 목록을 불러오지 못했습니다')).toBeInTheDocument();
    expect(screen.getByText('잠시 후 다시 시도하세요.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId('list-state-message')).toHaveAttribute('data-variant', 'error');
  });

  it('draws the start-aligned list empty result as the same tinted state card as a table (components.md §13, #3764 C-03)', () => {
    const { rerender } = render(<ListStateMessage variant="empty" title="비어 있음" />);
    expect(screen.getByText('비어 있음').parentElement).toHaveClass('items-center', 'py-12');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    rerender(<ListStateMessage variant="empty" title="비어 있음" body="먼저 그룹을 만드세요." align="start" />);
    const card = screen.getByRole('status');
    expect(card).toHaveClass('items-start', 'rounded-md', 'bg-surface-sunken', 'p-4');
    const title = screen.getByText('비어 있음');
    expect(title).toHaveClass('font-semibold');
    expect(title.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(card).toContainElement(screen.getByText('먼저 그룹을 만드세요.'));
    expect(screen.getByTestId('list-state-message')).toContainElement(card);
  });

  it('moves focus to focusTarget before invoking onClick when the action button is pressed (#4819)', () => {
    const inputRef = createRef<HTMLInputElement>();
    const order: string[] = [];
    render(
      <div>
        <input ref={inputRef} aria-label="검색" onFocus={() => order.push('focus')} />
        <ListStateMessage
          variant="filtered"
          title="조건에 맞는 항목이 없습니다"
          action={{
            label: '필터 초기화',
            focusTarget: inputRef,
            onClick: () => order.push('click'),
          }}
        />
      </div>,
    );

    const resetButton = screen.getByRole('button', { name: '필터 초기화' });
    resetButton.focus();
    fireEvent.click(resetButton);

    expect(order).toEqual(['focus', 'click']);
    expect(document.activeElement).toBe(inputRef.current);
  });
});
