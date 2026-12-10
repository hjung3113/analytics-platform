// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { House } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DetailDrawer } from '../../drawer/DetailDrawer';
import { InlineEditField } from '../InlineEditField';
import { InlineEditScope } from '../InlineEditScope';

const label = { en: 'Title', ko: '제목' };
const saveOk = async () => ({ outcome: 'ok' as const, version: 'v2' });
const defaults = { label, value: 'Original', version: 'v1', canEdit: true, onSave: saveOk };
type Overrides = Partial<ComponentProps<typeof InlineEditField>>;

function field(overrides: Overrides = {}) {
  return <InlineEditField {...defaults} {...overrides} />;
}
const english = (node: ReactNode) => <I18nProvider>{node}</I18nProvider>;
const pencil = () => screen.getByRole('button', { name: 'Edit Title' });
const input = () => screen.getByRole('textbox', { name: 'Title' });

function draft(value = 'Mine') {
  fireEvent.click(pencil());
  fireEvent.change(input(), { target: { value } });
  return input();
}
function enter(element: HTMLElement) {
  fireEvent.keyDown(element, { key: 'Enter' });
}
function escape(element: HTMLElement) {
  fireEvent.keyDown(element, { key: 'Escape' });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem('platform:lang', 'en');
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('enters when the value text is clicked', () => {
  render(english(field()));
  fireEvent.click(screen.getByText('Original'));
  expect(input()).toHaveFocus();
});

it('leaves link clicks alone and keeps the link outside the pencil button', async () => {
  const user = userEvent.setup();
  const linkClick = vi.fn();
  render(english(field({ renderValue: (value: string) => <a href="#item" onClick={linkClick}>{value}</a> })));
  const link = screen.getByRole('link', { name: 'Original' });
  await user.tab();
  expect(link).toHaveFocus();
  await user.tab();
  expect(pencil()).toHaveFocus();
  expect(link.closest('button, [role="button"]')).toBeNull();
  await user.click(link);
  expect(linkClick).toHaveBeenCalledOnce();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('leaves a noncollapsed text selection in the read view', () => {
  render(english(field()));
  const value = screen.getByText('Original');
  const selection = window.getSelection()!;
  selection.selectAllChildren(value);
  try {
    fireEvent.click(value);
    expect(screen.queryByRole('textbox')).toBeNull();
  } finally {
    selection.removeAllRanges();
  }
});

it.each(['Enter', 'F2'])('enters with %s from the focused pencil', async key => {
  const user = userEvent.setup();
  render(english(field()));
  await user.tab();
  expect(pencil()).toHaveFocus();
  await user.keyboard(key === 'Enter' ? '{Enter}' : '{F2}');
  expect(input()).toHaveFocus();
});

it('opens the editor with the named pencil and focuses the named input', () => {
  localStorage.setItem('platform:lang', 'ko');
  render(<I18nProvider>{field()}</I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: '제목 수정' }));
  expect(screen.getByRole('textbox', { name: '제목' })).toHaveFocus();
});

it('renders a read-only value without edit controls or a tab stop', async () => {
  const user = userEvent.setup();
  render(english(<>{field({ canEdit: false })}<button type="button">Next</button></>));
  fireEvent.click(screen.getByText('Original'));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit Title' })).toBeNull();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
});

it('opens an empty value from its placeholder text', () => {
  render(english(field({ value: '', emptyText: { en: 'Untitled', ko: '제목 없음' } })));
  fireEvent.click(screen.getByText('Untitled'));
  expect(input()).toHaveValue('');
});

it('saves on Enter, immediately shows the saved value and restores focus', async () => {
  const onSave = vi.fn(saveOk);
  const ui = render(english(field({ onSave })));
  enter(draft('  Saved  '));
  expect(onSave).toHaveBeenCalledExactlyOnceWith('Saved', { baseVersion: 'v1' });
  expect(await screen.findByText('Saved')).toBeVisible();
  expect(pencil()).toHaveFocus();
  ui.rerender(english(field({ onSave, value: 'Saved', version: 'v2' })));
  ui.rerender(english(field({ onSave, value: 'Later', version: 'v3' })));
  expect(screen.getByText('Later')).toBeVisible();
});

it('saves on blur to an external element without stealing its focus', async () => {
  const onSave = vi.fn(saveOk);
  render(english(<>{field({ onSave })}<button type="button">Outside</button></>));
  draft();
  const outside = screen.getByRole('button', { name: 'Outside' });
  act(() => outside.focus());
  expect(onSave).toHaveBeenCalledExactlyOnceWith('Mine', { baseVersion: 'v1' });
  await screen.findByText('Mine');
  expect(outside).toHaveFocus();
});

it('closes a trim-equivalent draft without sending a write', () => {
  const onSave = vi.fn(saveOk);
  render(english(field({ onSave, value: ' Original ' })));
  enter(draft('Original'));
  expect(pencil()).toHaveFocus();
  expect(onSave).not.toHaveBeenCalled();
});

it('drops the draft on Esc even if the retiring input blurs in the same event batch', () => {
  const onSave = vi.fn(saveOk);
  render(english(field({ onSave })));
  const editor = draft();
  act(() => {
    escape(editor);
    fireEvent.blur(editor);
  });
  expect(onSave).not.toHaveBeenCalled();
  expect(screen.getByText('Original')).toBeVisible();
  expect(pencil()).toHaveFocus();
});

it.each(['Enter', 'Escape'])('ignores composing %s', key => {
  const onSave = vi.fn(saveOk);
  render(english(field({ onSave })));
  const editor = draft();
  fireEvent.keyDown(editor, { key, isComposing: true });
  expect(input()).toBe(editor);
  expect(input()).toHaveValue('Mine');
  expect(onSave).not.toHaveBeenCalled();
});

it('ignores the Safari Enter following compositionend', () => {
  const onSave = vi.fn(saveOk);
  render(english(field({ onSave })));
  const editor = draft('한글');
  fireEvent.compositionStart(editor);
  fireEvent.compositionEnd(editor);
  enter(editor);
  expect(editor).toHaveValue('한글');
  expect(onSave).not.toHaveBeenCalled();
});

it('locks the input, keeps focus, and sends once across Enter, blur and Esc while saving', async () => {
  const pending = deferred<Awaited<ReturnType<typeof saveOk>>>();
  const onSave = vi.fn(() => pending.promise);
  render(english(field({ onSave })));
  const editor = draft();
  act(() => {
    enter(editor);
    fireEvent.blur(editor);
  });
  escape(editor);
  expect(editor).toHaveAttribute('readonly');
  expect(editor).not.toBeDisabled();
  expect(editor).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent('Saving');
  expect(onSave).toHaveBeenCalledOnce();
  await act(() => pending.resolve({ outcome: 'ok', version: 'v2' }));
  expect(onSave).toHaveBeenCalledOnce();
});

it('keeps the draft and base version fixed when new props arrive during editing', async () => {
  const onSave = vi.fn(saveOk);
  const ui = render(english(field({ onSave })));
  draft();
  ui.rerender(english(field({ onSave, value: 'Refetched', version: 'v9' })));
  expect(input()).toHaveValue('Mine');
  enter(input());
  expect(onSave).toHaveBeenCalledExactlyOnceWith('Mine', { baseVersion: 'v1' });
  await screen.findByRole('button', { name: 'Edit Title' });
});

it('drops edits as soon as edit permission is revoked', () => {
  const onSave = vi.fn(saveOk);
  const ui = render(english(field({ onSave })));
  draft();
  ui.rerender(english(field({ onSave, canEdit: false })));
  expect(screen.getByText('Original')).toBeVisible();
  expect(screen.queryByRole('textbox')).toBeNull();
  ui.rerender(english(field({ onSave })));
  fireEvent.click(pencil());
  expect(input()).toHaveValue('Original');
  expect(onSave).not.toHaveBeenCalled();
});

it('keeps a dirty draft unsent when focus moves to a button inside the field', () => {
  const onSave = vi.fn(saveOk);
  render(english(field({ onSave })));
  const editor = draft();
  const cancel = screen.getByRole('button', { name: 'Cancel editing Title' });
  act(() => cancel.focus());
  expect(editor).toHaveValue('Mine');
  expect(onSave).not.toHaveBeenCalled();
});

it('keeps a blur validation failure open and moving to cancel sends nothing', async () => {
  const onSave = vi.fn(saveOk);
  const validate = vi.fn(() => ({ en: 'Too short', ko: '너무 짧습니다.' }));
  render(english(field({ onSave, validate })));
  const editor = draft();
  fireEvent.blur(editor);
  const alert = screen.getByRole('alert');
  expect(editor).toHaveAccessibleDescription('Too short');
  expect(alert).toHaveTextContent('Too short');
  fireEvent.blur(editor, { relatedTarget: screen.getByRole('button', { name: 'Cancel editing Title' }) });
  expect(validate).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();
});

it('shows invalid field feedback from the consumer beside the retained value', async () => {
  const result = { outcome: 'invalid' as const, fieldErrors: [{ path: ['title'], code: 'too_long' }] };
  const errorText = vi.fn(() => 'Title is too long');
  render(english(field({ onSave: async () => result, errorText })));
  enter(draft());
  expect(await screen.findByRole('alert')).toHaveTextContent('Title is too long');
  expect(errorText).toHaveBeenCalledWith(result);
  expect(input()).toHaveAccessibleDescription('Title is too long');
  expect(input()).toHaveValue('Mine');
  expect(input()).not.toHaveAttribute('readonly');
});

it.each(['forbidden', 'not_found'] as const)('keeps editing and shows a fallback when %s carries blank wording', async outcome => {
  render(english(field({ onSave: async () => ({ outcome, message: '  ' }) })));
  enter(draft());
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the change.');
  expect(input()).toHaveValue('Mine');
});

it.each(['unknown', 'error'] as const)('keeps %s locked and retries only the same request', async outcome => {
  const retry = vi.fn(saveOk);
  const onSave = vi.fn(async () => ({ outcome, retry }));
  render(english(field({ onSave })));
  enter(draft());
  const retryButton = await screen.findByRole('button', { name: 'Retry' });
  expect(input()).toHaveAttribute('readonly');
  fireEvent.blur(input(), { relatedTarget: retryButton });
  enter(input());
  escape(input());
  expect(onSave).toHaveBeenCalledOnce();
  fireEvent.click(retryButton);
  expect(retry).toHaveBeenCalledOnce();
  expect(onSave).toHaveBeenCalledOnce();
  expect(await screen.findByText('Mine')).toBeVisible();
});

it.each(['throw', 'reject'] as const)('keeps a %s locked without starting a new request when replay is unavailable', async kind => {
  const onSave = vi.fn(() => {
    const error = new DOMException('aborted', 'AbortError');
    if (kind === 'throw') throw error;
    return Promise.reject(error);
  });
  render(english(field({ onSave })));
  enter(draft());
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm whether the change was saved.');
  expect(input()).toHaveAttribute('readonly');
  const retry = screen.getByRole('button', { name: 'Retry' });
  expect(retry).toBeDisabled();
  enter(input());
  escape(input());
  expect(input()).toHaveValue('Mine');
  expect(onSave).toHaveBeenCalledOnce();
});

it.each(['outcome', 'field error'] as const)('normalizes a conflict from %s and uses its version for explicit overwrite', async source => {
  const conflict = source === 'outcome'
    ? { outcome: 'conflict' as const, version: 'v2' }
    : { outcome: 'invalid' as const, version: 'v2', fieldErrors: [{ path: ['expectedVersion'], code: 'conflict' }] };
  const onSave = vi.fn<NonNullable<Overrides['onSave']>>().mockResolvedValueOnce(conflict).mockImplementationOnce(saveOk);
  const ui = render(english(field({ onSave })));
  enter(draft());
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else edited this first.');
  expect(screen.getByRole('button', { name: 'Copy my text' })).toBeEnabled();
  const latest = screen.getByRole('button', { name: 'View latest' });
  const overwrite = screen.getByRole('button', { name: 'Save my text' });
  expect(overwrite).toBeDisabled();
  fireEvent.blur(input(), { relatedTarget: latest });
  expect(onSave).toHaveBeenCalledOnce();
  fireEvent.click(latest);
  expect(screen.getByText('Waiting for the latest text.')).toBeVisible();
  ui.rerender(english(field({ onSave, value: 'Theirs', version: 'v2' })));
  expect(within(screen.getByText('Latest text').parentElement!).getByText('Theirs')).toBeVisible();
  expect(input()).toHaveValue('Mine');
  fireEvent.click(overwrite);
  expect(onSave).toHaveBeenNthCalledWith(2, 'Mine', { baseVersion: 'v2' });
  await screen.findByText('Mine');
});

it('copies the retained conflict draft and disables overwrite when the version is missing', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('isSecureContext', true);
  const write = vi.spyOn(navigator.clipboard, 'writeText');
  render(english(field({ onSave: async () => ({ outcome: 'conflict', version: null }) })));
  enter(draft());
  await user.click(await screen.findByRole('button', { name: 'Copy my text' }));
  expect(write).toHaveBeenCalledExactlyOnceWith('Mine');
  expect(screen.getByRole('button', { name: 'View latest' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Save my text' })).toBeDisabled();
});

function twoFields(onSave: Overrides['onSave'], secondVersion = 'v1', secondEditable = true) {
  return english(<InlineEditScope>
    {field({ onSave })}
    {field({ label: { en: 'Subtitle', ko: '부제' }, value: 'Second', version: secondVersion, canEdit: secondEditable, onSave })}
  </InlineEditScope>);
}
function secondDraft() {
  fireEvent.click(screen.getByRole('button', { name: 'Edit Subtitle' }));
  const editor = screen.getByRole('textbox', { name: 'Subtitle' });
  fireEvent.change(editor, { target: { value: 'Second mine' } });
  return editor;
}

it('starts the next field with the confirmed scope version before props catch up', async () => {
  const onSave = vi.fn(saveOk);
  render(twoFields(onSave));
  enter(draft());
  await screen.findByText('Mine');
  enter(secondDraft());
  expect(onSave).toHaveBeenNthCalledWith(2, 'Second mine', { baseVersion: 'v2' });
  await screen.findByText('Second mine');
});

it('queues concurrent field saves, then chains the sibling version', async () => {
  const pending = deferred<Awaited<ReturnType<typeof saveOk>>>();
  const onSave = vi.fn(saveOk).mockImplementationOnce(() => pending.promise);
  render(twoFields(onSave));
  enter(draft());
  enter(secondDraft());
  expect(onSave).toHaveBeenCalledOnce();
  expect(screen.getByText('Waiting for another field to save.')).toBeVisible();
  await act(() => pending.resolve({ outcome: 'ok', version: 'v2' }));
  expect(onSave).toHaveBeenNthCalledWith(2, 'Second mine', { baseVersion: 'v2' });
  expect(await screen.findByText('Second mine')).toBeVisible();
});

it('keeps focus and the unsent draft in a sibling while an earlier Enter save finishes', async () => {
  const pending = deferred<Awaited<ReturnType<typeof saveOk>>>();
  const onSave = vi.fn(saveOk).mockImplementationOnce(() => pending.promise);
  render(twoFields(onSave));
  enter(draft());
  const sibling = secondDraft();
  expect(sibling).toHaveFocus();
  await act(() => pending.resolve({ outcome: 'ok', version: 'v2' }));
  expect(sibling).toHaveFocus();
  expect(sibling).toHaveValue('Second mine');
  expect(onSave).toHaveBeenCalledOnce();
});

it('chains a sibling version confirmed between edit entry and a later submit', async () => {
  const pending = deferred<Awaited<ReturnType<typeof saveOk>>>();
  const onSave = vi.fn(saveOk).mockImplementationOnce(() => pending.promise);
  render(twoFields(onSave));
  fireEvent.blur(draft());
  const sibling = secondDraft();
  await act(() => pending.resolve({ outcome: 'ok', version: 'v2' }));
  enter(sibling);
  expect(onSave).toHaveBeenNthCalledWith(2, 'Second mine', { baseVersion: 'v2' });
  await screen.findByText('Second mine');
});

it('keeps a newer scope version when a replay returns an earlier successful answer', async () => {
  const retry = vi.fn(saveOk);
  const onSave = vi.fn<NonNullable<Overrides['onSave']>>()
    .mockResolvedValueOnce({ outcome: 'unknown', retry })
    .mockResolvedValueOnce({ outcome: 'ok', version: 'v3' })
    .mockResolvedValueOnce({ outcome: 'ok', version: 'v4' });
  const ui = render(twoFields(onSave));
  enter(draft());
  const retryButton = await screen.findByRole('button', { name: 'Retry' });

  ui.rerender(twoFields(onSave, 'v2'));
  enter(secondDraft());
  await screen.findByText('Second mine');
  fireEvent.click(retryButton);
  await screen.findByText('Mine');

  const sibling = secondDraft();
  fireEvent.change(sibling, { target: { value: 'Second again' } });
  enter(sibling);
  expect(onSave).toHaveBeenNthCalledWith(3, 'Second again', { baseVersion: 'v3' });
  await screen.findByText('Second again');
});

it('keeps a newer refetched version at the next edit entry', async () => {
  const onSave = vi.fn(saveOk);
  const ui = render(twoFields(onSave));
  enter(draft());
  await screen.findByText('Mine');
  ui.rerender(twoFields(onSave, 'v9'));
  enter(secondDraft());
  expect(onSave).toHaveBeenNthCalledWith(2, 'Second mine', { baseVersion: 'v9' });
  await screen.findByText('Second mine');
});

it('cancels a queued request if permission is withdrawn before it starts', async () => {
  const pending = deferred<Awaited<ReturnType<typeof saveOk>>>();
  const onSave = vi.fn(saveOk).mockImplementationOnce(() => pending.promise);
  const ui = render(twoFields(onSave));
  enter(draft());
  enter(secondDraft());
  ui.rerender(twoFields(onSave, 'v1', false));
  await act(() => pending.resolve({ outcome: 'ok', version: 'v2' }));
  expect(onSave).toHaveBeenCalledOnce();
  expect(screen.getByText('Second')).toBeVisible();
});

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', primary: true, group: groupId('overview'), label, description: label, path: '/', icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview',
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
function SlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

it('uses the first Esc inside a DetailDrawer to cancel the field only', async () => {
  const close = vi.fn();
  render(english(<PlatformProvider adapter={adapter} registry={registry}>
    <DetailPanelSlotProvider>
      <DetailDrawer title="Record" onClose={close} tabs={[{ id: 'main', label: 'Main', content: field() }]} />
      <SlotHost />
    </DetailPanelSlotProvider>
  </PlatformProvider>));
  await screen.findByRole('dialog');
  escape(draft());
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(pencil()).toHaveFocus();
  escape(pencil());
  expect(close).toHaveBeenCalledOnce();
});

it('adds only the pencil slot to the plain value at rest and tints the box on hover and focus', () => {
  render(english(field()));
  const value = screen.getByText('Original');
  expect(value.className).not.toMatch(/(^|\s)(p[xlr]?-|border|min-h-)/);
  const slot = pencil().parentElement!;
  expect(slot).toHaveClass('w-6', 'self-stretch', 'opacity-0', 'group-hover/inline-edit:opacity-100');
  const box = value.closest('[data-inline-edit]')!.querySelector('[aria-hidden].pointer-events-none')!;
  expect(box).toHaveClass('group-hover/inline-edit:bg-text-primary/8', 'group-focus-within/inline-edit:bg-text-primary/8');
  fireEvent.click(pencil());
  expect(document.querySelector('[data-inline-edit] .pointer-events-none')).toBeNull();
});

const conflictField = (overrides: Overrides = {}) => field({ onSave: async () => ({ outcome: 'conflict', version: 'v9' }), ...overrides });

it('lets Enter on a link inside the value follow the link and keeps F2 as the keyboard shortcut', async () => {
  const user = userEvent.setup();
  const linkClick = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
  render(english(field({ renderValue: (value: string) => <a href="#item" onClick={linkClick}>{value}</a> })));
  await user.tab();
  expect(screen.getByRole('link', { name: 'Original' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(linkClick).toHaveBeenCalledOnce();
  expect(screen.queryByRole('textbox')).toBeNull();
  await user.keyboard('{F2}');
  expect(input()).toHaveFocus();
});

it('opens on a value click inside an interactive host without a link under the pointer', () => {
  render(english(<div role="button" tabIndex={0}>{field()}</div>));
  fireEvent.click(screen.getByText('Original'));
  expect(input()).toHaveFocus();
});

it('inherits the value size from the surrounding text and lets className change it', () => {
  render(english(field({ className: 'text-lg' })));
  expect(screen.getByText('Original').className).not.toMatch(/(^|\s)text-(xs|sm|base|lg|xl)(\s|$)/);
  expect(screen.getByText('Original').closest('[data-inline-edit]')).toHaveClass('text-lg');
});

it('opens an empty value in an editor that keeps a usable minimum width and passes maxLength through', () => {
  render(english(field({ value: '', maxLength: 5 })));
  fireEvent.click(screen.getByText('No value'));
  expect(input()).toHaveAttribute('maxlength', '5');
  expect(input().parentElement).toHaveClass('min-w-48');
});

it('closes with the cancel button, without saving, and keeps the editor focused on mouse down', () => {
  const onSave = vi.fn(saveOk);
  render(english(field({ onSave })));
  draft();
  const cancel = screen.getByRole('button', { name: 'Cancel editing Title' });
  expect(fireEvent.mouseDown(cancel)).toBe(false);
  fireEvent.click(cancel);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByText('Original')).toBeVisible();
  expect(pencil()).toHaveFocus();
  expect(onSave).not.toHaveBeenCalled();
});

it.each(['Close button', 'Esc'] as const)('leaves a conflict with the %s and drops the draft without another write', async how => {
  const onSave = vi.fn(async () => ({ outcome: 'conflict' as const, version: 'v9' }));
  render(english(conflictField({ onSave })));
  enter(draft());
  await screen.findByRole('alert');
  if (how === 'Esc') escape(input());
  else fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByText('Original')).toBeVisible();
  expect(pencil()).toHaveFocus();
  expect(onSave).toHaveBeenCalledOnce();
});

it('says so when the clipboard refuses the conflict copy', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('isSecureContext', true);
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
  render(english(conflictField()));
  enter(draft());
  await user.click(await screen.findByRole('button', { name: 'Copy my text' }));
  expect(await screen.findByText('Could not copy the text.')).toBeVisible();
});
