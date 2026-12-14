import { useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import { testPersonId, unavailablePerson } from '../../../../test/person-states';
// MentionPickerButton.test.tsx — TDD RED
// Tests:
//   1. Combobox lists workspace actors (by display_name)
//   2. onSelect inserts a mention node via the callback
//
// C5.4 of slice3 #21.
// Spec: PLAN-21-SUBCHUNKS.md C5.4 — Combobox click only (NOT inline @-autocomplete)

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Module mocks ─────────────────────────────────────────────────────────────

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: vi.fn(() => ({
    actors: [
      { id: 'actor-uuid-1', display_name: '홍길동', kind: 'user' },
      { id: 'actor-uuid-2', display_name: '김철수', kind: 'user' },
    ],
    isLoading: false,
    isError: false,
  })),
}));

import { MentionPickerButton } from '../MentionPickerButton';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: qc }, children);
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('<MentionPickerButton>', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the Korean label beside the @ icon and keeps its accessible name', () => {
    render(<MentionPickerButton onSelect={vi.fn()} />, { wrapper: makeWrapper() });

    const trigger = screen.getByRole('button', { name: '@멘션' });
    expect(screen.getByText('멘션')).toBeInTheDocument();
    expect(trigger.querySelector('svg')).toBeInTheDocument();
    expect(screen.queryByText('@', { selector: 'span' })).not.toBeInTheDocument();
  });

  it('lists workspace actors in the Combobox dropdown', async () => {
    const onSelect = vi.fn();
    render(<MentionPickerButton onSelect={onSelect} />, { wrapper: makeWrapper() });

    // Click the @Mention trigger button to open the combobox.
    const triggerBtn = screen.getByRole('button', { name: /@/i });
    fireEvent.click(triggerBtn);

    // Both actors should appear in the popover.
    expect(await screen.findByText('홍길동')).toBeInTheDocument();
    expect(await screen.findByText('김철수')).toBeInTheDocument();
  });

  it('calls onSelect with actor id when an actor is chosen', async () => {
    const onSelect = vi.fn();
    render(<MentionPickerButton onSelect={onSelect} />, { wrapper: makeWrapper() });

    // Open the picker.
    const triggerBtn = screen.getByRole('button', { name: /@/i });
    fireEvent.click(triggerBtn);

    // Click the first actor option.
    const option = await screen.findByText('홍길동');
    fireEvent.click(option);

    expect(onSelect).toHaveBeenCalledWith({ id: 'actor-uuid-1', display_name: '홍길동' });
  });

  it('uses the Combobox inset search field and rounded option row styling', async () => {
    render(<MentionPickerButton onSelect={vi.fn()} />, { wrapper: makeWrapper() });

    fireEvent.click(screen.getByRole('button', { name: '@멘션' }));

    const search = await screen.findByRole('textbox', { name: '멤버 검색' });
    expect(search).toHaveClass('popup-search-field', 'rounded-md');
    expect(search.parentElement).toHaveClass('popup-search-inset', 'overflow-hidden');
    expect(screen.getByRole('listbox', { name: '멤버' })).toHaveClass('popup-search-inset', 'overflow-y-auto');
    expect(screen.getAllByRole('option')[0]).toHaveClass('rounded-md', 'px-2', 'py-1.5', 'popup-search-option');
    expect(screen.getAllByRole('option')[0]).not.toHaveClass('ring-2', 'ring-focus-ring');
  });
});

it('keeps mention identity when selecting a fallback label', () => {
  const onSelect = vi.fn();
  const readActors = vi.mocked(useWorkspaceActors);
  const original = readActors.getMockImplementation();
  readActors.mockReturnValue({
    actors: [{ id: testPersonId, display_name: testPersonId, email: '', role_level: 'user', actor_type: 'internal_member' }],
  } as ReturnType<typeof useWorkspaceActors>);
  render(<MentionPickerButton onSelect={onSelect} />, { wrapper: makeWrapper() });
  fireEvent.click(screen.getByRole('button', { name: '@멘션' }));
  const option = screen.queryByRole('option', { name: unavailablePerson });
  if (original) readActors.mockImplementation(original);
  expect(option).not.toBeNull();
  if (option) fireEvent.click(option);
  expect(onSelect).toHaveBeenCalledWith({ id: testPersonId, display_name: unavailablePerson });
});
