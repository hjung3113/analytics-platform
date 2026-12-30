import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle, FormField, Input, FormSurfaceSubmit, Sheet, SheetContent, SheetDescription, SheetTitle, requestFormExit, useFormSurface, type FormExitRef } from '../../index';

afterEach(cleanup);

function Form({ onSubmit, onClose, kind = 'inline', showSubmit = true, showForm = true }: {
  onSubmit: (name: string) => void | Promise<void>;
  onClose: () => void;
  kind?: 'inline' | 'dialog' | 'sheet';
  showSubmit?: boolean;
  showForm?: boolean;
}) {
  const [name, setName] = useState('');
  const modal = kind !== 'inline';
  const surface = useFormSurface({
    modal, values: { name }, defaults: { name: '' }, onClose,
    disabledReason: name.trim() ? undefined : 'Enter a name',
    validate: values => values.name.trim() ? {} : { name: 'Name is required' },
    onSubmit: values => onSubmit(values.name),
  });
  const form = <>
    <form {...surface.formProps}>
      <FormField label="Name" error={surface.errors.name}>
        {props => <Input {...props} value={name} onChange={event => setName(event.target.value)} />}
      </FormField>
      <textarea aria-label="Note" />
      {showSubmit && <FormSurfaceSubmit {...surface.submitProps}>Save</FormSurfaceSubmit>}
    </form>
    <button type="button" onClick={() => surface.requestExit(onClose)}>Switch row</button>
    {surface.confirmation}
  </>;
  const Root = kind === 'sheet' ? Sheet : Dialog;
  const Content = kind === 'sheet' ? SheetContent : DialogContent;
  const Title = kind === 'sheet' ? SheetTitle : DialogTitle;
  const Description = kind === 'sheet' ? SheetDescription : DialogDescription;
  return modal ? <Root open onOpenChange={surface.onOpenChange}>
    <Content onOpenAutoFocus={surface.onOpenAutoFocus}>
      <Title>Write</Title>
      <Description>Test</Description>
      <button type="button">Before the form</button>
      {form}
    </Content>
  </Root> : showForm && form;
}

function mount({ onSubmit = vi.fn<(name: string) => void | Promise<void>>(), onClose = vi.fn(), kind = 'inline' }: {
  onSubmit?: ReturnType<typeof vi.fn<(name: string) => void | Promise<void>>>;
  onClose?: ReturnType<typeof vi.fn<() => void>>;
  kind?: 'inline' | 'dialog' | 'sheet';
} = {}) {
  render(<StrictMode><Form {...{ onSubmit, onClose, kind }} /></StrictMode>);
  return { onSubmit, onClose };
}

describe('FormSurface', () => {
  it.each(['inline', 'dialog', 'sheet'] as const)('focuses the first field on open (%s)', async kind => {
    mount({ kind });
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus());
  });

  it('focuses the first field when the host mounts the panel body after the hook', () => {
    const props = { onSubmit: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<Form {...props} showForm={false} />);
    rerender(<Form {...props} />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
  });

  it.each(['metaKey', 'ctrlKey'])('submits a multiline field with %s while ignoring unmodified Enter', async key => {
    const { onSubmit } = mount();
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'value');
    const note = screen.getByRole('textbox', { name: 'Note' });
    fireEvent.keyDown(note, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(note, { key: 'Enter', [key]: true });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('value');
  });

  it('consumes a held submit shortcut without submitting', () => {
    const { onSubmit } = mount();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'value' } });
    const note = screen.getByRole('textbox', { name: 'Note' });
    expect(fireEvent.keyDown(note, { key: 'Enter', ctrlKey: true, repeat: true })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(note, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('value');
  });

  it.each([
    ['single-line field', 'textbox', 'Name', false, false],
    ['submit button', 'button', 'Save', false, false],
    ['shortcut', 'textbox', 'Note', true, false],
    ['textarea', 'textbox', 'Note', false, true],
  ] as const)('lets a fresh Enter through and blocks only a repeat that would submit (%s)', (_, role, name, ctrlKey, typesOn) => {
    const { onSubmit } = mount();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'value' } });
    const target = screen.getByRole(role, { name });
    expect(fireEvent.keyDown(target, { key: 'Enter', ctrlKey, repeat: true })).toBe(typesOn);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(target, { key: 'Enter', ctrlKey })).toBe(!ctrlKey);
    expect(onSubmit).toHaveBeenCalledTimes(ctrlKey ? 1 : 0);
  });

  it('leaves a repeated Enter on a button that does not submit', () => {
    function Host() {
      const surface = useFormSurface({ values: {}, defaults: {}, onSubmit: vi.fn() });
      return <form {...surface.formProps}><button type="button">More</button></form>;
    }
    render(<Host />);
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'More' }), { key: 'Enter', repeat: true })).toBe(true);
  });

  it('preserves native single-line submission', async () => {
    const { onSubmit } = mount();
    await userEvent.setup().type(screen.getByRole('textbox', { name: 'Name' }), 'value{Enter}');
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('value');
  });

  it('does not submit through the shortcut when the form offers no submit action', () => {
    const onSubmit = vi.fn();
    render(<Form onSubmit={onSubmit} onClose={vi.fn()} showSubmit={false} />);
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'value' } });
    fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('consumes composition Enter, including the Safari event after compositionend', async () => {
    const { onSubmit } = mount();
    const input = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: '한글' } });
    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(false);
    fireEvent.compositionEnd(input);
    expect(fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('validates and focuses an invalid field when the described submit is pressed', async () => {
    const { onSubmit } = mount();
    const submit = screen.getByRole('button', { name: 'Save' });
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    expect(submit).not.toBeDisabled();
    expect(submit).toHaveAccessibleDescription('Enter a name');
    expect(screen.getByText('Enter a name')).toBeVisible();
    await userEvent.setup().click(submit);
    expect(screen.getByText('Name is required')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('locks two submits in one turn and releases the lock when the request settles', async () => {
    let settle = () => {};
    const onSubmit = vi.fn(() => new Promise<void>(resolve => { settle = resolve; }));
    mount({ onSubmit });
    const input = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: 'value' } });
    const submit = screen.getByRole('button', { name: 'Save' });
    act(() => { fireEvent.click(submit); fireEvent.click(submit); });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).not.toBeDisabled();
    await act(async () => { settle(); });
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledTimes(2);
    await act(async () => { settle(); });
  });

  it.each(['inline', 'dialog', 'sheet'] as const)('closes a clean form on Escape (%s)', async kind => {
    const { onClose } = mount({ kind });
    screen.getByRole('textbox', { name: 'Name' }).focus();
    await userEvent.setup().keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['Escape', 'close button', 'outside', 'row switch'] as const)('guards dirty %s with the same prompt', async exit => {
    const user = userEvent.setup();
    const { onClose } = mount({ kind: exit === 'row switch' ? 'inline' : 'dialog' });
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.type(name, 'draft');
    if (exit === 'Escape') await user.keyboard('{Escape}');
    if (exit === 'close button') await user.click(screen.getByRole('button', { name: '닫기' }));
    if (exit === 'outside') {
      fireEvent.pointerDown(document.body, { button: 0, pointerType: 'mouse' });
      fireEvent.click(document.body);
    }
    if (exit === 'row switch') await user.click(screen.getByRole('button', { name: 'Switch row' }));
    const prompt = await screen.findByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(prompt).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(name).toHaveValue('draft');
    if (exit === 'Escape') {
      name.focus();
      await user.keyboard('{Escape}');
      await user.click(screen.getByRole('button', { name: '버리기' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    }
  });
});

it('guards document exit once for two dirty standalone forms in Strict Mode', () => {
  const add = vi.spyOn(window, 'addEventListener');
  const props = { onSubmit: vi.fn(), onClose: vi.fn() };
  const probe = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const view = render(<StrictMode><Form {...props} /><Form {...props} /></StrictMode>);
  try {
    expect(probe()).toBe(true);
    for (const field of screen.getAllByRole('textbox', { name: 'Name' })) {
      fireEvent.change(field, { target: { value: 'Draft' } });
    }
    expect(probe()).toBe(false);
    expect(add.mock.calls.filter(([name]) => name === 'beforeunload')).toHaveLength(1);
    view.unmount();
    expect(probe()).toBe(true);
  } finally {
    add.mockRestore();
  }
});

it('announces saving in an existing polite region and describes the focused submit button', async () => {
  let settle!: () => void;
  mount({ onSubmit: vi.fn(() => new Promise<void>(resolve => { settle = resolve; })) });
  const status = screen.queryByRole('status');
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Name' } });
  const save = screen.getByRole('button', { name: 'Save' });
  await userEvent.click(save);
  expect(status).toHaveTextContent('저장 중');
  expect(save).toHaveAccessibleDescription(/저장 중/);
  expect(save).toHaveFocus();
  await act(async () => settle());
  expect(status).toBeEmptyDOMElement();
});

it('replaces the shortcut chip visually with a spinner while pending without changing accessible name or aria state', async () => {
  let settle!: () => void;
  mount({ onSubmit: vi.fn(() => new Promise<void>(resolve => { settle = resolve; })) });
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Name' } });
  const save = screen.getByRole('button', { name: 'Save' });
  const chip = save.querySelector('span[aria-hidden] > span');
  expect(chip).not.toBeNull();
  expect(chip).toHaveTextContent('Ctrl/⌘ + Enter');
  expect(chip).not.toHaveClass('invisible');
  expect(save.querySelector('svg')).toBeNull();

  await userEvent.click(save);
  expect(screen.getByRole('button', { name: 'Save' })).toBe(save);
  expect(save).toHaveAttribute('aria-busy', 'true');
  expect(save).toHaveAttribute('aria-disabled', 'true');
  expect(chip).toHaveClass('invisible');
  const spinner = save.querySelector('svg');
  expect(spinner).not.toBeNull();
  expect(spinner?.parentElement).toBe(chip?.parentElement);
  expect(save.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  expect(save.firstChild?.textContent).toBe('Save');

  await act(async () => settle());
  expect(chip).not.toHaveClass('invisible');
  expect(save.querySelector('svg')).toBeNull();
});

it('guards the text again when a confirmed discard leaves the form open (#4801)', async () => {
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const { onClose } = mount();
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Draft' } });
  // The guard is off while the exit itself runs, so an exit that leaves the page asks once.
  let askedDuringExit: boolean | undefined;
  onClose.mockImplementation(() => { askedDuringExit = reloadAsks(); });
  await userEvent.click(screen.getByRole('button', { name: 'Switch row' }));
  await userEvent.click(screen.getByRole('button', { name: '버리기' }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(askedDuringExit).toBe(false);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Draft');
  expect(reloadAsks()).toBe(true);
});

it('asks the open form for an exit, and proceeds at once while none is open (#4801)', () => {
  const proceed = vi.fn();
  requestFormExit(undefined, proceed);
  requestFormExit({ current: null }, proceed);
  expect(proceed).toHaveBeenCalledTimes(2);
  const form: FormExitRef = { current: vi.fn() };
  requestFormExit(form, proceed);
  expect(form.current).toHaveBeenCalledExactlyOnceWith(proceed);
  expect(proceed).toHaveBeenCalledTimes(2);
});
