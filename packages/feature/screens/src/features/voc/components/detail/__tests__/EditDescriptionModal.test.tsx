// EditDescriptionModal.test.tsx — TDD RED
// Tests:
//   1. Modal prefills title + description from voc props
//   2. AttachmentDropzone is visible and disabled (aria-disabled)
//   3. Dirty form + close attempt shows DirtyConfirmation
//   4. validation.failed renders per-field error
//   5. (DescriptionSection) 수정 button shown only when gate passes — lives in DescriptionSection.test
//
// C6.2 of slice3 #21.

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Mocks ───────────────────────────────────────────────────────────────────

// RichEditor: render a textarea so form tests can interact
vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichEditor: ({
      value,
      onChange,
      surface,
      placeholder,
    }: {
      value?: unknown;
      onChange?: (doc: unknown) => void;
      surface?: string;
      placeholder?: string;
    }) => (
      <textarea
        data-testid={`rich-editor-${surface ?? 'default'}`}
        placeholder={placeholder}
        defaultValue={value ? JSON.stringify(value) : ''}
        onChange={(e) =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: e.target.value }] }],
          })
        }
      />
    ),
  };
});

// useVocEditDescriptionMutation mock
vi.mock('../../../hooks/useVocEditDescriptionMutation', () => ({
  useVocEditDescriptionMutation: vi.fn(),
}));

import { useVocEditDescriptionMutation } from '../../../hooks/useVocEditDescriptionMutation';
import { EditDescriptionModal } from '../EditDescriptionModal';
import { makeQueryWrapper } from '../../../../../test/query-wrapper';

// ── Fixture ─────────────────────────────────────────────────────────────────

const VOC = {
  id: 'voc-uuid-1111',
  title: '기존 제목',
  updated_at: '2026-05-01T00:00:00Z',
  description_rich_content: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '기존 내용' }] }],
  },
};

const DEFAULT_MUTATION = {
  mutate: vi.fn(),
  isPending: false,
  isError: false,
  isIdle: true,
  isSuccess: false,
  isPaused: false,
  status: 'idle' as const,
  submittedAt: 0,
  variables: undefined,
  data: undefined,
  error: null,
  reset: vi.fn(),
  context: undefined,
  failureCount: 0,
  failureReason: null,
  mutateAsync: vi.fn(),
};

// ── Tests ────────────────────────────────────────────────────────────────────

function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('expected a value, got none');
  return value;
}

describe('<EditDescriptionModal>', () => {
  beforeEach(() => {
    vi.mocked(useVocEditDescriptionMutation).mockReturnValue(
      DEFAULT_MUTATION as unknown as ReturnType<typeof useVocEditDescriptionMutation>,
    );
  });

  // Test 1: Modal prefills title + description from voc props
  it('prefills title and description from voc on open', async () => {
    render(<EditDescriptionModal voc={VOC} open={true} onClose={vi.fn()} />, {
      wrapper: makeQueryWrapper(),
    });

    // FieldLabel renders a <label for="edit-title"> with extra children (* and tip icon).
    // Use getByRole with name regex to match the accessible label.
    const titleInput = screen.getByRole('textbox', { name: /제목/ });
    expect(titleInput).toHaveValue('기존 제목');

    // RichEditor is rendered with the voc description surface
    expect(screen.getByTestId('rich-editor-voc-description')).toBeInTheDocument();
  });

  // Test 2 (C6): AttachmentDropzone is rendered in active upload mode.
  it('renders AttachmentDropzone (active upload mode after C6)', async () => {
    render(<EditDescriptionModal voc={VOC} open={true} onClose={vi.fn()} />, {
      wrapper: makeQueryWrapper(),
    });

    expect(screen.getByTestId('edit-attachment-dropzone')).toBeInTheDocument();
    // C6 dropzone shows prototype copy
    expect(screen.getByText('파일을 드래그하거나 클릭해서 추가')).toBeInTheDocument();
  });

  // Test 3: Dirty form + close attempt shows DirtyConfirmation
  it('shows DirtyConfirmation when modal is closed with dirty form', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<EditDescriptionModal voc={VOC} open={true} onClose={onClose} />, {
      wrapper: makeQueryWrapper(),
    });

    // Dirty the title field using userEvent (fires realistic keyboard events that
    // properly trigger react-hook-form's onChange handler and isDirty tracking)
    const titleInput = screen.getByRole('textbox', { name: /제목/ });
    await user.clear(titleInput);
    await user.type(titleInput, '변경된 제목');

    // Click the secondary cancel/close control.
    const cancelButton = screen.getByRole('button', { name: '취소' });
    await user.click(cancelButton);

    // DirtyConfirmation uses DirtyConfirmation (AlertDialog from @radix-ui/react-dialog)
    // which renders with role="dialog". Query by the title text.
    await waitFor(() => {
      // The DirtyConfirmation title text is the default:
      expect(screen.getByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    });

    // onClose should NOT have been called yet
    expect(onClose).not.toHaveBeenCalled();
  });

  // #5131: the form's title rule is the create rule (one shared schema): spaces only is refused before any request.
  it('refuses a whitespace-only title before it saves', async () => {
    const mutate = vi.fn();
    vi.mocked(useVocEditDescriptionMutation).mockReturnValue({
      ...DEFAULT_MUTATION,
      mutate,
    } as unknown as ReturnType<typeof useVocEditDescriptionMutation>);
    const user = userEvent.setup();
    render(<EditDescriptionModal voc={VOC} open={true} onClose={vi.fn()} />, {
      wrapper: makeQueryWrapper(),
    });
    const titleInput = screen.getByRole('textbox', { name: /제목/ });
    await user.clear(titleInput);
    await user.type(titleInput, '   ');

    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    expect(titleInput).toHaveAttribute('aria-invalid', 'true');
    expect(titleInput.nextElementSibling?.getAttribute('role')).toBe('alert');
    expect(mutate).not.toHaveBeenCalled();
  });

  // #5131: the stored title is not part of the edit until the reporter changes it.
  // The same VOC is read again while the dialog is open (another session saved a new title).
  it.each([
    ['an untouched title of spaces', '   ', undefined],
    ['an untouched padded title', ' 옛 제목 ', undefined],
    ['an untouched title', '옛 제목', undefined],
    ['a title the reporter changed', '옛 제목', '옛 제목 고침'],
  ])('after a newer read, sends %s only when it was changed', async (_kind, title, sent) => {
    const mutate = vi.fn();
    vi.mocked(useVocEditDescriptionMutation).mockReturnValue({
      ...DEFAULT_MUTATION,
      mutate,
    } as unknown as ReturnType<typeof useVocEditDescriptionMutation>);
    const user = userEvent.setup();
    const { rerender } = render(
      <EditDescriptionModal voc={{ ...VOC, title }} open={true} onClose={vi.fn()} />,
      { wrapper: makeQueryWrapper() },
    );
    if (sent) await user.type(screen.getByRole('textbox', { name: /제목/ }), ' 고침');
    await user.type(screen.getByTestId('rich-editor-voc-description'), ' 덧붙임');
    rerender(
      <EditDescriptionModal
        voc={{ ...VOC, title: '남이 바꾼 제목', updated_at: '2026-05-02T00:00:00Z' }}
        open={true}
        onClose={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    expect(mutate).toHaveBeenCalledTimes(1);
    const body: unknown = mutate.mock.calls[0]?.[0].body;
    // The save is checked against the record the form was filled from, so it cannot overwrite the newer one.
    expect(mutate.mock.calls[0]?.[0].ifMatch).toBe(VOC.updated_at);
    if (sent) expect(body).toHaveProperty('title', sent);
    else expect(body).not.toHaveProperty('title');
  });

  it.each([
    ['a title of spaces', '   '],
    ['a padded title', '  실제 제목  '],
  ])('saves an edit of the description alone without sending %s', async (_kind, title) => {
    const mutate = vi.fn();
    vi.mocked(useVocEditDescriptionMutation).mockReturnValue({
      ...DEFAULT_MUTATION,
      mutate,
    } as unknown as ReturnType<typeof useVocEditDescriptionMutation>);
    const user = userEvent.setup();
    render(<EditDescriptionModal voc={{ ...VOC, title }} open={true} onClose={vi.fn()} />, {
      wrapper: makeQueryWrapper(),
    });
    const titleInput = screen.getByRole('textbox', { name: /제목/ });
    expect(titleInput).toHaveValue(title);
    await user.type(screen.getByTestId('rich-editor-voc-description'), ' 덧붙임');
    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    expect(mutate).toHaveBeenCalledTimes(1);
    const body: unknown = mutate.mock.calls[0]?.[0].body;
    expect(body).toHaveProperty('description_rich_content');
    expect(body).not.toHaveProperty('title');
    expect(titleInput).toHaveAttribute('aria-invalid', 'false');
  });

  // Test 3b: [REV-1 #8] stale_write: invalidates query + shows refresh toast (keeps modal open)
  // On conflict.stale_write the modal must invalidate ['voc', id] so the next render
  // re-opens with fresh data + new If-Match baseline. A specific toast message is shown.
  it('[#8] stale_write: invalidates voc query and shows refresh toast', async () => {
    const qc = new (await import('@tanstack/react-query')).QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    const { QueryClientProvider: QCP } = await import('@tanstack/react-query');
    const onClose = vi.fn();

    const staleWriteError = new (await import('../../../../../lib/api')).ApiError(409, {
      code: 'conflict.stale_write',
      message: '수정 충돌이 발생했습니다.',
    });

    let capturedOnError: ((err: unknown) => void) | undefined;
    const mutateMock = vi.fn((_vars: unknown, opts?: { onError?: (err: unknown) => void }) => {
      capturedOnError = opts?.onError;
    });

    vi.mocked(useVocEditDescriptionMutation).mockReturnValue({
      ...DEFAULT_MUTATION,
      mutate: mutateMock,
    } as unknown as ReturnType<typeof useVocEditDescriptionMutation>);

    const user = userEvent.setup();
    render(
      <QCP client={qc}>
        <EditDescriptionModal voc={VOC} open={true} onClose={onClose} />
      </QCP>,
    );

    // Submit the form (no dirty needed — just submit as-is)
    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    // Trigger stale_write error via captured onError
    expect(capturedOnError).toBeDefined();
    present(capturedOnError)(staleWriteError);

    // Modal must stay open (onClose not called)
    expect(onClose).not.toHaveBeenCalled();

    // ['voc', id] must be invalidated
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['voc', VOC.id] }),
    );
  });

  // Test 4: validation.failed renders per-field error
  // The useEffect in EditDescriptionModal watches mutation.error and calls
  // form.setError when a validation.failed error is present. This test verifies
  // that the per-field message is visible after the effect fires.
  it('renders per-field error when mutation returns validation.failed', async () => {
    const { ApiError } = await import('../../../../../lib/api');
    const validationError = new ApiError(422, {
      code: 'validation.failed',
      message: '입력값이 올바르지 않습니다.',
      detail: {
        fields: [{ path: ['title'], code: 'too_short', message: '제목을 입력해 주세요.' }],
      },
    });

    vi.mocked(useVocEditDescriptionMutation).mockReturnValue({
      ...DEFAULT_MUTATION,
      isError: true,
      isIdle: false,
      status: 'error' as const,
      error: validationError,
    } as unknown as ReturnType<typeof useVocEditDescriptionMutation>);

    render(<EditDescriptionModal voc={VOC} open={true} onClose={vi.fn()} />, {
      wrapper: makeQueryWrapper(),
    });

    // The useEffect should fire on mount and call form.setError.
    // waitFor ensures the effect has run and the DOM has updated.
    await waitFor(() => {
      expect(screen.getByText('제목을 입력해 주세요.')).toBeInTheDocument();
    });
  });
});
