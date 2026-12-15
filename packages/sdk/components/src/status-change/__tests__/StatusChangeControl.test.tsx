import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider, useI18n } from '@ap/kernel';
import { FormField, Input } from '@ap/ui';
import { DetailRegions } from '../../drawer/DetailRegions';
import { StatusChangeControl, type StatusChangeControlProps, type StatusChangeFields, type StatusChangeResult, type StatusChangeTarget } from '../../index';

afterEach(cleanup);
beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterAll(() => vi.unstubAllGlobals());

const targets = [
  { id: 'accept', label: 'Accept', tone: 'success', reason: 'required' },
  { id: 'return', label: 'Return', tone: 'warning', reason: 'forbidden' },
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

function pendingResponse() {
  let resolve!: (result: StatusChangeResult) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<StatusChangeResult>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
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

  it('only shows a disabled reason when the control is disabled', () => {
    const { view, props } = renderControl({ targets: [], disabledReason: 'Read-only access' });
    expect(screen.queryByText('Read-only access')).toBeNull();

    view.rerender(<StatusChangeControl {...props} disabled />);
    expect(screen.getByText('Read-only access')).toBeVisible();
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

  it.each([
    { value: '   ', payload: {} },
    { value: ' Keep this reason ', payload: { reason: ' Keep this reason ' } },
  ])('submits optional reason $value with payload $payload', async ({ value, payload }) => {
    const optionalTarget = { ...targets[1], reason: 'optional' } as const;
    const { user, onSubmit } = renderControl({ targets: [optionalTarget] });
    await openTarget(user, 'Return');
    const reason = reasonField();
    expect(reason).not.toBeRequired();
    expect(screen.queryByText('· 필수')).toBeNull();
    await user.type(reason, value);
    await user.click(screen.getByRole('button', { name: 'Return' }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('return', payload);
  });

  it('submits the selected target with Ctrl+Enter from its reason field', async () => {
    const { user, onSubmit } = renderControl();
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Ready');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('accept', { reason: 'Ready' });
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

  it.each([
    { finalTarget: 'Accept', description: 'cannot clear a different selection’s errors' },
    { finalTarget: 'Return', description: 'cannot overwrite the same target after reselection' },
  ])('an older field callback $description', async ({ finalTarget }) => {
    let updateOldNote: StatusChangeFields['setValue'] | undefined;
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockResolvedValueOnce({ fieldErrors: { note: 'Review the current note' } })
      .mockResolvedValueOnce('ok');
    const { user } = renderControl({
      targets: [
        { ...targets[0], renderFields: renderNote },
        {
          ...targets[1],
          renderFields: (api) => (
            <>
              {renderNote(api)}
              <button type="button" onClick={() => { updateOldNote = api.setValue; }}>Save updater</button>
            </>
          ),
        },
      ],
      onSubmit,
    });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Save updater' }));
    await selectTarget(user, 'Accept');
    if (finalTarget === 'Return') await selectTarget(user, 'Return');
    else await user.type(reasonField(), 'Chosen reason');
    const note = screen.getByRole('textbox', { name: 'Note' });
    await user.type(note, 'Current note');
    await user.click(screen.getByRole('button', { name: finalTarget }));
    expect(note).toHaveAccessibleDescription('Review the current note');
    expect(updateOldNote).toBeTypeOf('function');

    act(() => updateOldNote?.('note', 'Late note'));

    if (finalTarget === 'Accept') {
      expect(note).toHaveAccessibleDescription('Review the current note');
    } else {
      expect(note).toHaveValue('Current note');
      await user.click(screen.getByRole('button', { name: 'Return' }));
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'return', { note: 'Current note' });
    }
  });

  it('clears a conflict when the selected target is withdrawn', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockResolvedValue('conflict');
    const { user, view, props } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));
    expect(await screen.findByRole('alert')).toBeVisible();

    view.rerender(<StatusChangeControl {...props} targets={[targets[0]]} />);

    expect(screen.getByRole('radiogroup')).toBeVisible();
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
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

  it.each<Extract<StatusChangeResult, object>>([
    { fieldErrors: {}, targetError: 'Choose a different status' },
  ])('links a server target error to the choice group and focuses the selected radio (%j)', async (result) => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockResolvedValue(result);
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));

    const group = screen.getByRole('radiogroup', { name: '변경할 상태' });
    const selected = within(group).getByRole('radio', { name: 'Return', checked: true });
    expect(group).toHaveAccessibleDescription('Choose a different status');
    expect(group).toHaveAttribute('aria-invalid', 'true');
    expect(selected).toHaveAccessibleDescription('Choose a different status');
    expect(selected).toHaveFocus();

    await selectTarget(user, 'Accept');
    expect(group).not.toHaveAccessibleDescription();
    expect(group).not.toHaveAttribute('aria-invalid');
  });

  it('shows one form error when the server rejects a field without a matching control', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockResolvedValue({ fieldErrors: { note: 'Review the note' } });
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));
    expect(screen.getByRole('alert')).toHaveTextContent('상태를 변경하지 못했습니다. 다시 시도하세요.');
    expect(screen.getByRole('radio', { name: 'Return' })).toBeChecked();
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
    expect(submit).not.toBeDisabled();
    expect(submit).toHaveAttribute('aria-disabled', 'true');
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

  it.each([
    { scenario: 'the last target disappears while waiting for success', update: { targets: [] }, timing: 'before' },
    { scenario: 'the last target disappears with success', update: { targets: [] }, timing: 'with' },
    { scenario: 'the last target disappears after success', update: { targets: [] }, timing: 'after' },
    { scenario: 'the control becomes disabled after success', update: { disabled: true }, timing: 'after' },
  ])('focuses the current status when $scenario', async ({ update, timing }) => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValue(response.promise);
    const { user, view, props } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));

    const refresh = () => view.rerender(
      <StatusChangeControl {...props} current={{ label: 'Returned', tone: 'warning' }} {...update} />,
    );
    if (timing === 'before') refresh();
    await act(async () => {
      if (timing === 'with') refresh();
      response.resolve('ok');
    });
    if (timing === 'after') refresh();

    expect(screen.queryByRole('button', { name: '상태 변경' })).toBeNull();
    expect(screen.queryByRole('group', { name: '상태 변경' })).toBeNull();
    expect(document.activeElement).toHaveTextContent('Returned');
    expect(document.activeElement).toHaveAttribute('tabindex', '-1');
  });

  it('leaves focus outside the control when the user moves there during submission', async () => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValue(response.promise);
    const { user, props } = renderControl({ onSubmit });
    render(<button type="button">Outside action</button>);
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));
    const outside = screen.getByRole('button', { name: 'Outside action' });
    await user.click(outside);
    await act(async () => response.resolve('ok'));

    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('group', { name: '상태 변경' })).toBeNull();
    expect(outside).toHaveFocus();
  });

  it('links a server field error without taking focus back from an outside action', async () => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValue(response.promise);
    const { user } = renderControl({ targets: targetsWithNote, onSubmit });
    render(<button type="button">Outside action</button>);
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));
    const outside = screen.getByRole('button', { name: 'Outside action' });
    await user.click(outside);
    await act(async () => response.resolve({ fieldErrors: { note: 'Review the note' } }));

    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveAccessibleDescription('Review the note');
    expect(outside).toHaveFocus();
  });

  it.each(['conflict', 'rejection'] as const)('restores the submit button for keyboard retry after %s', async (outcome) => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce('ok');
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    const submit = screen.getByRole('button', { name: 'Return' });
    await user.click(submit);
    // Model browsers that drop focus from a newly disabled button.
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute('tabindex');
    expect(document.body).toHaveFocus();

    await act(async () => {
      if (outcome === 'conflict') response.resolve('conflict');
      else response.reject(new Error('Internal error'));
    });
    expect(submit).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenNthCalledWith(2, 'return', {});
  });

  it.each(['Escape', 'cancel'] as const)('closes via %s without submitting and restores focus', async (method) => {
    const { user, onSubmit } = renderControl();
    const trigger = screen.getByRole('button', { name: '상태 변경' });
    await openTarget(user, 'Accept');
    await user.type(reasonField(), 'Discard this draft');

    if (method === 'Escape') await user.keyboard('{Escape}');
    else await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(within(screen.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).getByRole('button', { name: '버리기' }));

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

  it('retranslates an open local reason error and leaves a server message intact', async () => {
    function LanguageSwitch() {
      const { lang, setLang } = useI18n();
      return <button type="button" onClick={() => setLang(lang === 'ko' ? 'en' : 'ko')}>Switch language</button>;
    }
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockResolvedValue({ fieldErrors: { reason: 'Explain the choice' } });
    const user = userEvent.setup();
    render(
      <>
        <LanguageSwitch />
        <StatusChangeControl current={{ label: 'Pending review', tone: 'neutral' }} targets={targets} onSubmit={onSubmit} />
      </>,
      { wrapper: I18nProvider },
    );
    await openTarget(user, 'Accept');
    const submit = screen.getByRole('button', { name: 'Accept' });
    const switchLanguage = screen.getByRole('button', { name: 'Switch language' });
    await user.click(submit);
    expect(reasonField()).toHaveAccessibleDescription('결정 사유를 입력해 주세요.');

    await user.click(switchLanguage);
    const englishReason = screen.getByRole('textbox', { name: 'Reason (one line)' });
    expect(englishReason).toHaveAccessibleDescription('Enter a reason.');

    await user.type(englishReason, 'Approve');
    await user.click(submit);
    expect(englishReason).toHaveAccessibleDescription('Explain the choice');
    await user.click(switchLanguage);
    expect(reasonField()).toHaveAccessibleDescription('Explain the choice');
  });
});

async function holdStatusValidation(testTargets: StatusChangeControlProps['targets'] = targets) {
  const response = pendingResponse();
  const user = userEvent.setup();
  const props: StatusChangeControlProps = {
    current: { label: 'Pending review', tone: 'neutral' },
    targets: testTargets,
    onSubmit: () => response.promise,
  };
  const surface = (held: boolean) => (
    <>
      <div role="dialog" aria-label="Status drawer" tabIndex={-1}>
        <DetailRegions reading={held}>
          <StatusChangeControl {...props} />
        </DetailRegions>
      </div>
      <button type="button">Outside action</button>
    </>
  );
  const view = render(surface(false), { wrapper: I18nProvider });
  const drawer = screen.getByRole('dialog', { name: 'Status drawer' });
  await openTarget(user, 'Accept');
  const reason = reasonField();
  await user.type(reason, 'Retained reason');
  await user.click(screen.getByRole('button', { name: 'Accept' }));
  const setHeld = (held: boolean) => view.rerender(surface(held));
  setHeld(true);
  act(() => drawer.focus());
  await act(async () => response.resolve({ fieldErrors: { reason: 'Review the reason' } }));
  return { drawer, reason, setHeld };
}

describe('StatusChangeControl deferred validation focus', () => {
  it('focuses a linked validation error immediately outside detail regions', async () => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValue(response.promise);
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Accept');
    const reason = reasonField();
    await user.type(reason, 'Visible reason');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await act(async () => response.resolve({ fieldErrors: { reason: 'Review the reason' } }));
    expect(reason).toHaveValue('Visible reason');
    expect(reason).toHaveAccessibleDescription('Review the reason');
    expect(reason).toHaveFocus();
  });

  it('focuses the current invalid reason once when the held form is revealed', async () => {
    const { drawer, reason, setHeld } = await holdStatusValidation();
    expect(drawer).toHaveFocus();
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(reason).not.toBeVisible();

    setHeld(false);
    expect(reasonField()).toBe(reason);
    expect(reason).toHaveValue('Retained reason');
    expect(reason).toHaveAccessibleDescription('Review the reason');
    expect(reason).toHaveFocus();

    setHeld(true);
    act(() => drawer.focus());
    setHeld(false);
    expect(drawer).toHaveFocus();
  });

  it.each(['stays outside', 'leaves the outside control'] as const)('does not reclaim focus on reveal when focus %s', async movement => {
    const { reason, setHeld } = await holdStatusValidation();
    const outside = screen.getByRole('button', { name: 'Outside action' });
    act(() => outside.focus());
    if (movement === 'leaves the outside control') act(() => outside.blur());
    const destination = movement === 'stays outside' ? outside : document.body;
    expect(destination).toHaveFocus();

    setHeld(false);
    expect(reason).toHaveAccessibleDescription('Review the reason');
    expect(destination).toHaveFocus();
  });

  it('does not focus a field belonging to a new selection when revealed', async () => {
    const returnTarget: StatusChangeTarget = {
      ...targets[1],
      renderFields: () => <FormField label="Return note" error="Return needs its own note">
        {control => <Input {...control} />}
      </FormField>,
    };
    const { drawer, reason, setHeld } = await holdStatusValidation([targets[0], returnTarget]);
    // Model a retained selection callback reaching the hidden form before reveal.
    const option = drawer.querySelectorAll<HTMLButtonElement>('button[role="radio"]')[1]!;
    fireEvent.mouseDown(option, { button: 0 });
    fireEvent.click(option);
    expect(reason).not.toBeInTheDocument();
    act(() => drawer.focus());

    setHeld(false);
    expect(screen.getByRole('textbox', { name: 'Return note' })).toHaveAccessibleDescription('Return needs its own note');
    expect(drawer).toHaveFocus();
  });
});

const lateOutcomes = {
  conflict: (response: ReturnType<typeof pendingResponse>) => response.resolve('conflict'),
  'field error': (response: ReturnType<typeof pendingResponse>) => response.resolve({ fieldErrors: { note: 'Review the note' } }),
  'target error': (response: ReturnType<typeof pendingResponse>) => response.resolve({ fieldErrors: {}, targetError: 'Choose another' }),
  rejection: (response: ReturnType<typeof pendingResponse>) => response.reject(new Error('Internal error')),
} as const;

describe('StatusChangeControl request and selection lifecycle', () => {
  it.each(Object.entries(lateOutcomes))(
    'a target withdrawn and restored during submission stays discarded after a late %s',
    async (_label, settle) => {
      let updateOldNote: StatusChangeFields['setValue'] | undefined;
      const response = pendingResponse();
      const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValueOnce(response.promise).mockResolvedValue('ok');
      const withNote = targets.map((target) => ({
        ...target,
        renderFields: (api: StatusChangeFields) => {
          updateOldNote = api.setValue;
          return renderNote(api);
        },
      }));
      const { user, view, props } = renderControl({ targets: withNote, onSubmit });
      const trigger = screen.getByRole('button', { name: '상태 변경' });
      await openTarget(user, 'Accept');
      await user.type(screen.getByRole('textbox', { name: 'Note' }), 'Old note');
      await user.type(reasonField(), 'Old reason');
      const savedUpdater = updateOldNote;
      expect(savedUpdater).toBeDefined();
      await user.click(screen.getByRole('button', { name: 'Accept' }));

      view.rerender(<StatusChangeControl {...props} targets={[withNote[1]!]} />);
      view.rerender(<StatusChangeControl {...props} targets={withNote} />);
      // The request lock outlives the discarded selection.
      expect(trigger).toBeDisabled();
      expect(screen.getByRole('radio', { name: 'Accept' })).toBeDisabled();
      expect(screen.queryByRole('radio', { checked: true })).toBeNull();
      expect(screen.queryByRole('textbox')).toBeNull();

      await act(async () => settle(response));

      expect(trigger).toBeEnabled();
      expect(screen.queryByRole('radio', { checked: true })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-invalid');
      expect(screen.queryByRole('textbox')).toBeNull();

      await selectTarget(user, 'Accept');
      act(() => savedUpdater?.('note', 'Late note'));
      const note = screen.getByRole('textbox', { name: 'Note' });
      expect(note).toHaveValue('');
      expect(note).not.toHaveAccessibleDescription();
      expect(reasonField()).toHaveValue('');
      await user.type(reasonField(), 'New reason');
      await user.click(screen.getByRole('button', { name: 'Accept' }));
      expect(onSubmit).toHaveBeenCalledTimes(2);
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'accept', { reason: 'New reason' });
    },
  );

  it.each([
    { scenario: 'disabled and enabled again', update: { disabled: true } },
    { scenario: 'left without targets and given them back', update: { targets: [] } },
  ])('a control $scenario during submission stays closed after a late conflict', async ({ update }) => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValueOnce(response.promise).mockResolvedValue('ok');
    const { user, view, props } = renderControl({ targets: targetsWithNote, onSubmit });
    await openTarget(user, 'Return');
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'Old note');
    await user.click(screen.getByRole('button', { name: 'Return' }));

    view.rerender(<StatusChangeControl {...props} {...update} />);
    view.rerender(<StatusChangeControl {...props} />);
    const trigger = screen.getByRole('button', { name: '상태 변경' });
    expect(trigger).toBeDisabled();
    expect(screen.queryByRole('group', { name: '상태 변경' })).toBeNull();

    await act(async () => response.resolve('conflict'));
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('group', { name: '상태 변경' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await openTarget(user, 'Return');
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each<Extract<StatusChangeResult, object>>([
    { fieldErrors: { toState: 'Pick an owner' }, targetError: 'Choose a different status' },
    { fieldErrors: { toState: 'Pick an owner' } },
  ])('keeps a menu field error under the key toState on the menu field (%j)', async (result) => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockResolvedValue(result);
    const withOwner = [{
      ...targets[1],
      renderFields: ({ values, setValue, errors, disabled }: StatusChangeFields) => (
        <FormField label="Owner" error={errors.toState}>
          {(control) => <Input {...control} value={values.toState ?? ''} disabled={disabled} onChange={(event) => setValue('toState', event.target.value)} />}
        </FormField>
      ),
    }];
    const { user } = renderControl({ targets: withOwner, onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));

    const group = screen.getByRole('radiogroup', { name: '변경할 상태' });
    const owner = screen.getByRole('textbox', { name: 'Owner' });
    expect(owner).toHaveAccessibleDescription('Pick an owner');
    expect(screen.queryByRole('alert')).toBeNull();
    if (result.targetError) {
      expect(group).toHaveAccessibleDescription('Choose a different status');
      expect(within(group).getByRole('radio', { name: 'Return' })).toHaveFocus();
    } else {
      expect(group).not.toHaveAttribute('aria-invalid');
      expect(group).not.toHaveAccessibleDescription();
      expect(owner).toHaveFocus();
    }
  });

  it('reports a toState field error no menu field shows as one form error', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockResolvedValue({ fieldErrors: { toState: 'Choose a different status' } });
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-invalid');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('상태를 변경하지 못했습니다. 다시 시도하세요.');
  });

  it.each(['cancel', 'trigger'] as const)('an explicit close via the %s button returns focus even from outside the control', async (method) => {
    const { user } = renderControl({ confirmDiscard: false });
    render(<button type="button">Outside action</button>);
    const trigger = screen.getByRole('button', { name: '상태 변경' });
    await openTarget(user, 'Accept');
    const outside = screen.getByRole('button', { name: 'Outside action' });
    outside.focus();
    expect(outside).toHaveFocus();

    // Activation that does not move focus first.
    fireEvent.click(method === 'cancel' ? screen.getByRole('button', { name: '취소' }) : trigger);

    expect(screen.queryByRole('group', { name: '상태 변경' })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('sends one command for two submit events in the same batch', async () => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValue(response.promise);
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    const panel = screen.getByRole('group', { name: '상태 변경' });
    act(() => {
      panel.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      panel.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => response.resolve('ok'));
  });

  it.each(['conflict', 'ok'] as const)('ignores a field callback while the command is in flight (%s)', async (outcome) => {
    let update: StatusChangeFields['setValue'] | undefined;
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValueOnce(response.promise).mockResolvedValue('ok');
    const withNote = [{
      ...targets[1],
      renderFields: (api: StatusChangeFields) => {
        update = api.setValue;
        return renderNote(api);
      },
    }];
    const { user } = renderControl({ targets: withNote, onSubmit });
    await openTarget(user, 'Return');
    const note = screen.getByRole('textbox', { name: 'Note' });
    await user.type(note, 'Sent note');
    await user.click(screen.getByRole('button', { name: 'Return' }));

    act(() => update?.('note', 'Written during the request'));
    expect(note).toHaveValue('Sent note');
    await act(async () => response.resolve(outcome));
    if (outcome === 'ok') {
      await openTarget(user, 'Return');
      expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('');
    } else {
      expect(note).toHaveValue('Sent note');
      await user.click(screen.getByRole('button', { name: 'Return' }));
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'return', { note: 'Sent note' });
    }
  });
});

const genericFailure = '상태를 변경하지 못했습니다. 다시 시도하세요.';
const retainedNote = 'Retain this note';

function submitEvent() {
  return new Event('submit', { bubbles: true, cancelable: true });
}

function dropSubmitFocus() {
  // Simulate the browser dropping focus when the focused submit button is disabled.
  document.body.tabIndex = -1;
  document.body.focus();
  document.body.removeAttribute('tabindex');
}

function expectGenericFailure() {
  const alerts = screen.getAllByRole('alert');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toHaveTextContent(genericFailure);
}

describe('StatusChangeControl synchronous command failures (C10)', () => {
  it.each([
    { retry: 'succeeds', succeeds: true },
    { retry: 'throws again', succeeds: false },
  ])('N7a sends one command in the failed batch when an explicit retry $retry', async ({ succeeds }) => {
    function throwSynchronously(): never {
      throw new Error('Command failed before returning a promise');
    }
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>(throwSynchronously)
      .mockImplementationOnce(throwSynchronously);
    if (succeeds) onSubmit.mockResolvedValueOnce('ok');
    const { user } = renderControl({ targets: targetsWithNote, onSubmit });
    await openTarget(user, 'Return');
    const note = screen.getByRole('textbox', { name: 'Note' });
    await user.type(note, retainedNote);
    const form = screen.getByRole('group', { name: '상태 변경' });

    await act(async () => {
      form.dispatchEvent(submitEvent());
      form.dispatchEvent(submitEvent());
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expectGenericFailure();
    expect(note).toHaveValue(retainedNote);
    expect(screen.getByRole('radio', { name: 'Return' })).toBeChecked();
    expect(screen.getByRole('button', { name: '상태 변경' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Return' }));
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenNthCalledWith(2, 'return', { note: retainedNote });
    if (succeeds) {
      expect(form).not.toBeInTheDocument();
    } else {
      expectGenericFailure();
    }
  });

  it('N7b calls immediately, commits the lock and restores submit focus after a synchronous throw', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockImplementationOnce(() => { throw new Error('Command failed before returning a promise'); })
      .mockResolvedValueOnce('ok');
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    const form = screen.getByRole('group', { name: '상태 변경' });
    const submit = screen.getByRole('button', { name: 'Return' });
    submit.focus();

    act(() => { form.dispatchEvent(submitEvent()); });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(submit).not.toBeDisabled();
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    dropSubmitFocus();
    await act(async () => {});

    expectGenericFailure();
    expect(submit).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenNthCalledWith(2, 'return', {});
    expect(form).not.toBeInTheDocument();
  });
});

describe('StatusChangeControl rejection feedback (C11)', () => {
  it.each<{ rejection: string; result: Extract<StatusChangeResult, object> }>([
    { rejection: 'an empty error map', result: { fieldErrors: {} } },
    { rejection: 'an empty target message', result: { fieldErrors: {}, targetError: '' } },
    { rejection: 'a whitespace-only target message', result: { fieldErrors: {}, targetError: ' \n ' } },
    { rejection: 'a whitespace-only Note message', result: { fieldErrors: { note: '   ' } } },
    { rejection: 'empty Note and target messages', result: { fieldErrors: { note: '' }, targetError: '' } },
    { rejection: 'an undefined Note message from a consumer', result: { fieldErrors: { note: undefined as unknown as string } } },
  ])('N8a shows a form error and allows a focused retry after $rejection', async ({ result }) => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce('ok');
    const { user } = renderControl({ targets: targetsWithNote, onSubmit });
    await openTarget(user, 'Return');
    const note = screen.getByRole('textbox', { name: 'Note' });
    await user.type(note, retainedNote);
    const submit = screen.getByRole('button', { name: 'Return' });
    await user.click(submit);
    dropSubmitFocus();

    await act(async () => response.resolve(result));

    expectGenericFailure();
    const group = screen.getByRole('radiogroup', { name: '변경할 상태' });
    expect(group).not.toHaveAttribute('aria-invalid');
    expect(group).not.toHaveAccessibleDescription();
    expect(within(group).getByRole('radio', { name: 'Return' })).toBeChecked();
    expect(note).toHaveValue(retainedNote);
    expect(note).not.toHaveAttribute('aria-invalid', 'true');
    expect(note).not.toHaveAccessibleDescription();
    expect(submit).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenNthCalledWith(2, 'return', { note: retainedNote });
  });

  it.each([
    { message: 'empty', targetError: '' },
    { message: 'whitespace-only', targetError: '  ' },
  ])('N8b keeps submit focus and shows a form error for an unlinked field when the target message is $message', async ({ targetError }) => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockResolvedValue({ fieldErrors: { note: 'Review the note' }, targetError });
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    const submit = screen.getByRole('button', { name: 'Return' });
    await user.click(submit);

    expectGenericFailure();
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('radio', { name: 'Return' })).not.toHaveAccessibleDescription();
    expect(submit).toHaveFocus();
  });

  it('N8c focuses the field with a visible error when the other messages are blank', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockResolvedValue({ fieldErrors: { note: 'Review the note', other: '' }, targetError: ' ' });
    const { user } = renderControl({ targets: targetsWithNote, onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));

    const note = screen.getByRole('textbox', { name: 'Note' });
    expect(note).toHaveAccessibleDescription('Review the note');
    expect(note).toHaveFocus();
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('N8d uses the visible target error as the linked failure when the field has no control', async () => {
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
      .mockResolvedValue({ fieldErrors: { note: 'Review the note' }, targetError: 'Choose a different status' });
    const { user } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));

    const group = screen.getByRole('radiogroup', { name: '변경할 상태' });
    expect(group).toHaveAccessibleDescription('Choose a different status');
    expect(within(group).getByRole('radio', { name: 'Return' })).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('N8e unlocks without feedback when an empty rejection arrives for a withdrawn selection', async () => {
    const response = pendingResponse();
    const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>().mockReturnValue(response.promise);
    const { user, view, props } = renderControl({ onSubmit });
    await openTarget(user, 'Return');
    await user.click(screen.getByRole('button', { name: 'Return' }));
    view.rerender(<StatusChangeControl {...props} targets={[targets[0]]} />);

    await act(async () => response.resolve({ fieldErrors: {} }));

    expect(screen.getByRole('button', { name: '상태 변경' })).toBeEnabled();
    expect(screen.queryByRole('radio', { checked: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

it('clears the server target rejection and focuses the missing reason on an invalid retry', async () => {
  const onSubmit = vi.fn<StatusChangeControlProps['onSubmit']>()
    .mockResolvedValue({ fieldErrors: {}, targetError: 'Choose a different status' });
  const { user } = renderControl({ onSubmit });
  await openTarget(user, 'Accept');
  const reason = reasonField();
  await user.type(reason, 'Original reason');
  await user.click(screen.getByRole('button', { name: 'Accept' }));
  expect(await screen.findByText('Choose a different status')).toBeVisible();
  await user.clear(reason);
  await user.click(screen.getByRole('button', { name: 'Accept' }));
  expect(screen.queryByText('Choose a different status')).toBeNull();
  expect(reason).toHaveAccessibleDescription('결정 사유를 입력해 주세요.');
  expect(reason).toHaveFocus();
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
