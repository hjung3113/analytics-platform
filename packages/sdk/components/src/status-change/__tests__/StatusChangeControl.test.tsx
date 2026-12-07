import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider } from '@ap/kernel';
import { FormField, Input } from '@ap/ui';
import { StatusChangeControl, type StatusChangeControlProps, type StatusChangeFields, type StatusChangeResult } from '../../index';

afterEach(cleanup);
beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterAll(() => vi.unstubAllGlobals());

const targets = [
  { id: 'accept', label: 'Accept', tone: 'success', needsReason: true },
  { id: 'return', label: 'Return', tone: 'warning', needsReason: false },
] as const satisfies StatusChangeControlProps['targets'];

function renderControl(overrides: Partial<StatusChangeControlProps> = {}) {
  const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockResolvedValue('ok');
  const props: StatusChangeControlProps = {
    current: { label: 'Pending review', tone: 'neutral' },
    targets,
    onSubmit,
    ...overrides,
  };
  const user = userEvent.setup();
  const view = render(<StatusChangeControl {...props} />, { wrapper: I18nProvider });
  return { user, onSubmit, view, props };
}

function renderNote({ values, setValue, errors, disabled }: StatusChangeFields) {
  return (
    <FormField label="Note" error={errors.note}>
      {(control) => (
        <Input {...control} value={values.note ?? ''} disabled={disabled} onChange={(event) => setValue('note', event.target.value)} />
      )}
    </FormField>
  );
}

function selectTarget(user: ReturnType<typeof userEvent.setup>, name: string) {
  return user.click(screen.getByRole('radio', { name }));
}

async function openTarget(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('button', { name: '상태 변경' }));
  await selectTarget(user, name);
}

function reasonField() {
  return screen.getByRole('textbox', { name: '결정 사유 (한 줄)' });
}

const targetsWithNote = targets.map((target) => ({ ...target, renderFields: renderNote }));

describe('StatusChangeControl', () => {
  it('opens a labelled inline panel with only the declared targets', async () => {
    const { user, onSubmit } = renderControl();
    const trigger = screen.getByRole('button', { name: '상태 변경' });
    expect(screen.getByText('Pending review')).toBeVisible();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByRole('group', { name: '상태 변경' });
    const choices = within(panel).getByRole('radiogroup', { name: '변경할 상태' });
    const radios = within(choices).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios[0]).toHaveAccessibleName('Accept');
    expect(radios[1]).toHaveAccessibleName('Return');
    expect(radios[0]).toHaveFocus();
    expect(within(choices).queryByRole('radio', { checked: true })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    { scenario: 'there are no targets', props: { targets: [] }, reason: undefined },
    { scenario: 'the control is disabled', props: { disabled: true, disabledReason: 'Read-only access' }, reason: 'Read-only access' },
  ])('hides the trigger when $scenario', ({ props, reason }) => {
    renderControl(props);
    expect(screen.queryByRole('button', { name: '상태 변경' })).toBeNull();
    expect(screen.getByText('Pending review')).toBeVisible();
    if (reason) expect(screen.getByText(reason)).toHaveClass('text-xs', 'text-text-muted');
  });

  it('refuses a whitespace-only required reason and focuses the linked field', async () => {
    const { user, onSubmit } = renderControl();
    await openTarget(user, 'Accept');
    const reason = reasonField();
    await user.type(reason, '   ');
    await user.click(screen.getByRole('button', { name: 'Accept' }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(reason).toHaveValue('   ');
    expect(reason).toHaveAccessibleDescription('결정 사유를 입력해 주세요.');
    expect(reason).toHaveFocus();
  });

  it('clears draft values and field errors when changing targets', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockResolvedValueOnce({ fieldErrors: { note: 'Review the note' } })
      .mockResolvedValue('ok');
    const { user } = renderControl({ targets: targetsWithNote, onSubmit });
    await openTarget(user, 'Accept');
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'Old note');
    await user.type(reasonField(), 'Old reason');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Review the note')).toBeVisible();

    await selectTarget(user, 'Return');
    const note = screen.getByRole('textbox', { name: 'Note' });
    expect(note).toHaveValue('');
    expect(note).not.toHaveAccessibleDescription();
    expect(screen.queryByRole('textbox', { name: '결정 사유 (한 줄)' })).toBeNull();
    await user.type(note, 'New note');
    await user.click(screen.getByRole('button', { name: 'Return' }));
    expect(onSubmit).toHaveBeenNthCalledWith(1, 'accept', { note: 'Old note', reason: 'Old reason' });
    expect(onSubmit).toHaveBeenNthCalledWith(2, 'return', { note: 'New note' });
  });

  it('removes the selected form when that target is withdrawn', async () => {
    const { user, onSubmit, view, props } = renderControl({ targets: targetsWithNote });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Old reason');

    view.rerender(<StatusChangeControl {...props} targets={[targets[1]]} />);
    expect(screen.queryByRole('radio', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();

    view.rerender(<StatusChangeControl {...props} />);
    await selectTarget(user, 'Accept');
    expect(reasonField()).toHaveValue('');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('keeps the draft and reports a conflict', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockResolvedValue('conflict');
    const { user } = renderControl({ targets: targetsWithNote, onSubmit });
    await openTarget(user, 'Accept');
    const note = screen.getByRole('textbox', { name: 'Note' });
    const reason = reasonField();
    await user.type(note, 'Keep the note');
    await user.type(reason, 'Keep the reason');
    await user.click(screen.getByRole('button', { name: 'Accept' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('다른 사람이 먼저 상태를 바꿨습니다. 새로 고친 뒤 다시 시도하세요.');
    expect(note).toHaveValue('Keep the note');
    expect(reason).toHaveValue('Keep the reason');
    expect(screen.getByRole('radio', { name: 'Accept' })).toBeChecked();
  });

  it('keeps the draft and links server errors to their respective fields', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockResolvedValue({ fieldErrors: { reason: 'Explain the choice', note: 'Clarify the note' } });
    const { user } = renderControl({ targets: targetsWithNote, onSubmit });
    await openTarget(user, 'Accept');
    const note = screen.getByRole('textbox', { name: 'Note' });
    const reason = reasonField();
    await user.type(note, 'Keep the note');
    await user.type(reason, 'Keep the reason');
    await user.click(screen.getByRole('button', { name: 'Accept' }));

    expect(note).toHaveAccessibleDescription('Clarify the note');
    expect(reason).toHaveAccessibleDescription('Explain the choice');
    expect(note).toHaveValue('Keep the note');
    expect(reason).toHaveValue('Keep the reason');
    expect(note).toHaveFocus();
    await user.type(note, '!');
    expect(note).not.toHaveAccessibleDescription();
    expect(reason).toHaveAccessibleDescription('Explain the choice');
  });

  it('shows a generic error and allows retry with the same values after rejection', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockRejectedValueOnce(new Error('Internal error'))
      .mockResolvedValueOnce('ok');
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Accept');
    const reason = reasonField();
    await user.type(reason, 'Keep the reason');
    const submit = screen.getByRole('button', { name: 'Accept' });
    await user.click(submit);

    expect(await screen.findByRole('alert')).toHaveTextContent('상태를 변경하지 못했습니다. 다시 시도하세요.');
    expect(reason).toHaveValue('Keep the reason');
    await user.click(submit);
    expect(onSubmit).toHaveBeenNthCalledWith(2, 'accept', { reason: 'Keep the reason' });
    expect(screen.queryByRole('group', { name: '상태 변경' })).toBeNull();
  });

  it('locks the controls during submission and returns focus on success', async () => {
    let resolve!: (value: StatusChangeResult) => void;
    const promise = new Promise<StatusChangeResult>((settle) => { resolve = settle; });
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValue(promise);
    const { user } = renderControl({ targets: targetsWithNote, onSubmit });
    const trigger = screen.getByRole('button', { name: '상태 변경' });
    await openTarget(user, 'Accept');
    const reason = reasonField();
    await user.type(reason, 'Chosen reason');
    const submit = screen.getByRole('button', { name: 'Accept' });
    await user.click(submit);

    const panel = screen.getByRole('group', { name: '상태 변경' });
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toBeDisabled();
    expect(trigger).toBeDisabled();
    expect(reason).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Note' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Return' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '취소' })).toBeDisabled();
    fireEvent.keyDown(panel, { key: 'Escape' });
    fireEvent.submit(panel);
    expect(panel).toBeVisible();
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await act(async () => resolve('ok'));
    expect(screen.queryByRole('group', { name: '상태 변경' })).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it.each(['Escape', 'cancel'] as const)('closes via %s without submitting and restores focus', async (method) => {
    const { user, onSubmit } = renderControl();
    const trigger = screen.getByRole('button', { name: '상태 변경' });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Discard this draft');

    if (method === 'Escape') await user.keyboard('{Escape}');
    else await user.click(screen.getByRole('button', { name: '취소' }));

    expect(screen.queryByRole('group', { name: '상태 변경' })).toBeNull();
    expect(trigger).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
    await openTarget(user, 'Accept');
    expect(reasonField()).toHaveValue('');
  });

  it('localizes the reason field, validation and conflict in English with label overrides', async () => {
    localStorage.setItem('platform:lang', 'en');
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockResolvedValue('conflict');
    const { user } = renderControl({ messages: { targetLabel: 'Destination', cancelLabel: 'Back' }, onSubmit });
    await user.click(screen.getByRole('button', { name: 'Change status' }));
    expect(screen.getByRole('radiogroup', { name: 'Destination' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Back' })).toBeVisible();
    await selectTarget(user, 'Accept');

    const reason = screen.getByRole('textbox', { name: 'Reason (one line)' });
    const submit = screen.getByRole('button', { name: 'Accept' });
    expect(screen.getByText('· Required')).toBeVisible();
    await user.click(submit);
    expect(reason).toHaveAccessibleDescription('Enter a reason.');
    await user.type(reason, 'Approve');
    await user.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed the status. Refresh and try again.');
  });
});
