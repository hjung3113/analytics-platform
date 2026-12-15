import { apiClient } from '../../../../lib/api/client';
import { type WorkspaceActor, useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import { testPersonId, unavailablePerson } from '../../../../test/person-states';
// MentionPickerButton.test.tsx — TDD RED
// Tests:
//   1. Combobox lists workspace actors (by display_name)
//   2. onSelect inserts a mention node via the callback
//
// C5.4 of slice3 #21.
// Spec: PLAN-21-SUBCHUNKS.md C5.4 — Combobox click only (NOT inline @-autocomplete)

import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

vi.mock('../../../../lib/api/client', () => ({ apiClient: vi.fn() }));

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

describe('mention popup keyboard and query states', () => {
  const readActors = vi.mocked(useWorkspaceActors);
  const defaultReadActors = readActors.getMockImplementation();
  if (!defaultReadActors) throw new Error('Expected the default actor lookup fixture');
  const actors: WorkspaceActor[] = ['Alex Kim', 'Sam Lee', 'Casey Kim'].map((display_name, index) => ({
    id: `actor-${index}`, display_name, email: '', role_level: 'user', actor_type: 'internal_member',
  }));

  afterEach(() => {
    readActors.mockImplementation(defaultReadActors);
  });

  type LookupFields = Pick<ReturnType<typeof useWorkspaceActors>, 'actors' | 'isLoading' | 'isFetching' | 'isError'>;
  function setLookup(result: Partial<LookupFields>) {
    readActors.mockReturnValue(result as ReturnType<typeof useWorkspaceActors>);
  }

  function mount(props: Partial<React.ComponentProps<typeof MentionPickerButton>> = {}) {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { rerender } = render(<MentionPickerButton onSelect={onSelect} {...props} />, { wrapper: makeWrapper() });
    const trigger = screen.getByRole('button', { name: '@멘션' });
    return { user, onSelect, trigger, refresh: () => rerender(<MentionPickerButton onSelect={onSelect} {...props} />) };
  }

  const search = () => screen.getByRole('textbox', { name: '멤버 검색' });
  const list = () => screen.getByRole('listbox', { name: '멤버' });
  const option = (name: string) => screen.getByRole('option', { name });

  function expectActive(name: string) {
    const row = option(name);
    expect(row.id).not.toBe('');
    expect(search()).toHaveAttribute('aria-activedescendant', row.id);
    expect(row).toHaveClass('popup-search-option-active', 'forced-active-outline');
    expect(row).toHaveAttribute('aria-selected', 'false');
  }

  it.each([['ArrowDown', '홍길동'], ['ArrowUp', '김철수']])(
    'opens with the first or last actor for the trigger arrow %s',
    async (key, name) => {
      const { user, trigger, onSelect } = mount();
      await user.tab();
      expect(trigger).toHaveFocus();
      await user.keyboard(`{${key}}`);
      expect(search()).toHaveFocus();
      expect(search()).toHaveAttribute('aria-controls', list().id);
      expectActive(name);
      expect(onSelect).not.toHaveBeenCalled();
    },
  );

  it.each(['click', 'Enter', 'Space'])('ordinary trigger activation opens without a candidate (%s)', async (action) => {
    const { user, trigger, onSelect } = mount();
    if (action === 'click') {
      await user.click(trigger);
    } else {
      await user.tab();
      expect(trigger).toHaveFocus();
      await user.keyboard(action === 'Enter' ? '{Enter}' : '[Space]');
    }
    expect(search()).toHaveFocus();
    expect(search()).not.toHaveAttribute('aria-activedescendant');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('unavailable trigger stays closed', async () => {
    const { user, trigger, onSelect } = mount({ disabled: true });
    await user.click(trigger);
    await user.tab();
    expect(trigger).toBeDisabled();
    expect(trigger).not.toHaveFocus();
    await user.keyboard('{ArrowDown}{ArrowUp}{Enter}[Space]');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('moves through matching actors and clears stale activation', async () => {
    setLookup({ actors });
    const { user, trigger, refresh, onSelect } = mount();
    await user.click(trigger);
    await user.keyboard('{ArrowDown}');
    expectActive('Alex Kim');
    await user.keyboard('Kim');
    expect(search()).not.toHaveAttribute('aria-activedescendant');
    expect(screen.queryByRole('option', { name: 'Sam Lee' })).not.toBeInTheDocument();
    const scroll = vi.fn();
    option('Casey Kim').scrollIntoView = scroll;
    await user.keyboard('{ArrowUp}');
    expectActive('Casey Kim');
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    await user.keyboard('{ArrowDown}');
    expectActive('Alex Kim');
    setLookup({ actors: [...actors].reverse(), isFetching: true });
    refresh();
    expectActive('Alex Kim');
    setLookup({ actors: actors.slice(1) });
    refresh();
    expect(search()).not.toHaveAttribute('aria-activedescendant');
    setLookup({ actors });
    refresh();
    expect(search()).not.toHaveAttribute('aria-activedescendant');
    await user.keyboard('{Enter}');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('Enter without an active actor does not insert', async () => {
    const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      <form onSubmit={submit}>
        <MentionPickerButton onSelect={onSelect} />
        <button type="submit">Submit draft</button>
      </form>,
      { wrapper: makeWrapper() },
    );
    await user.click(screen.getByRole('button', { name: '@멘션' }));
    await user.keyboard('{Enter}missing{ArrowDown}{Enter}');
    expect(screen.getByText('결과 없음')).toBeVisible();
    expect(search()).toHaveFocus();
    expect(search()).not.toHaveAttribute('aria-activedescendant');
    expect(onSelect).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    await user.clear(search());
    expect(option('홍길동')).toBeVisible();
  });

  it.each(['native', 'legacy', 'after composition'])('composing Enter cannot insert a mention (%s)', async (kind) => {
    const { user, trigger, onSelect } = mount();
    await user.click(trigger);
    await user.keyboard('{ArrowDown}');
    if (kind === 'after composition') {
      fireEvent.compositionStart(search());
      fireEvent.compositionEnd(search());
      fireEvent.keyDown(search(), { key: 'Enter' });
    } else {
      fireEvent.keyDown(search(), { key: 'Enter', isComposing: kind === 'native', keyCode: kind === 'legacy' ? 229 : 13 });
    }
    expect(onSelect).not.toHaveBeenCalled();
    expect(search()).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({ id: 'actor-uuid-1', display_name: '홍길동' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('Escape restores normal trigger focus and clears search for a standalone picker', async () => {
    const { user, trigger, onSelect } = mount();
    await user.click(trigger);
    await user.keyboard('김{Escape}');
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(search()).toHaveValue('');
  });

  it.each(['outside click', 'Tab', 'Shift+Tab'])('%s dismisses without moving focus from its destination', async (action) => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <>
        <button type="button">Previous control</button>
        <MentionPickerButton onSelect={onSelect} />
        <button type="button">Next control</button>
      </>,
      { wrapper: makeWrapper() },
    );
    const next = screen.getByRole('button', { name: 'Next control' });
    await user.click(screen.getByRole('button', { name: '@멘션' }));
    if (action === 'outside click') await user.click(next);
    else await user.tab({ shift: action === 'Shift+Tab' });
    const destination = action === 'Shift+Tab' ? screen.getByRole('button', { name: 'Previous control' }) : next;
    expect(destination).toHaveFocus();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('pending actors are announced separately from empty results', async () => {
    setLookup({ actors: undefined, isLoading: true, isFetching: true });
    const { user, trigger, onSelect } = mount();
    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard('{Enter}{ArrowDown}{Enter}');
    expect(screen.getByRole('status')).toHaveTextContent('불러오는 중…');
    expect(list()).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('결과 없음')).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('waits for connection, resumes loading, then shows the completed empty response', async () => {
    const { useWorkspaceActors: useRealLookup } =
      await vi.importActual<typeof import('../../../../lib/cross-system/useWorkspaceActors')>(
        '../../../../lib/cross-system/useWorkspaceActors',
      );
    let completeResponse!: () => void;
    const response = new Promise<Awaited<ReturnType<typeof apiClient>>>((resolve) => {
      completeResponse = () => resolve({ status: 200, data: { actors: [] }, etag: undefined, requestId: undefined });
    });
    const read = vi.mocked(apiClient).mockReturnValueOnce(response);
    const wasOnline = onlineManager.isOnline();
    onlineManager.setOnline(false);
    try {
      readActors.mockImplementation(useRealLookup);
      const { user, trigger, onSelect } = mount();
      await user.click(trigger);
      await user.keyboard('{ArrowDown}{Enter}');

      expect(read).not.toHaveBeenCalled();
      expect(screen.getByRole('status')).toHaveTextContent('연결을 기다리는 중…');
      expect(list()).toHaveAttribute('aria-busy', 'true');
      expect(screen.queryByText('결과 없음')).not.toBeInTheDocument();
      expect(screen.queryByRole('option')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(onSelect).not.toHaveBeenCalled();

      onlineManager.setOnline(true);
      expect(await screen.findByText('불러오는 중…')).toBeVisible();
      expect(list()).toHaveAttribute('aria-busy', 'true');
      expect(read).toHaveBeenCalledTimes(1);

      await act(async () => {
        completeResponse();
      });
      expect(await screen.findByText('결과 없음')).toBeVisible();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(list()).not.toHaveAttribute('aria-busy');
    } finally {
      onlineManager.setOnline(wasOnline);
      read.mockReset();
    }
  });

  it('keeps focus in a new opening while the previous Escape close is pending', async () => {
    const restore = vi.fn();
    const { user, trigger } = mount({ onRestoreEditorFocus: restore });
    await user.click(trigger);

    fireEvent.keyDown(search(), { key: 'Escape' });
    fireEvent.click(trigger);
    const reopenedSearch = search();
    expect(reopenedSearch).toHaveFocus();
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });

    expect(reopenedSearch).toHaveFocus();
    expect(restore).not.toHaveBeenCalled();
    fireEvent.keyDown(reopenedSearch, { key: 'Escape' });
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('failed actor lookup is announced separately from no results', async () => {
    setLookup({ actors: undefined, isError: true });
    const { user, trigger, refresh, onSelect } = mount();
    await user.click(trigger);
    await user.keyboard('{ArrowUp}{Enter}');
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.queryByText('결과 없음')).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
    setLookup({ actors: [] });
    refresh();
    expect(screen.getByText('결과 없음')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['refreshing', 'refetch failed'])('refreshed or cached actors remain selectable (%s)', async (state) => {
    setLookup({ actors, isFetching: state === 'refreshing', isError: state === 'refetch failed' });
    const { user, trigger, onSelect } = mount();
    await user.click(trigger);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(option('Alex Kim'));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({ id: 'actor-0', display_name: 'Alex Kim' });
    await user.click(trigger);
    await user.keyboard('{ArrowUp}{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith({ id: 'actor-2', display_name: 'Casey Kim' });
  });
});
