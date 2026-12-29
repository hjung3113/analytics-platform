// The Kernel leave guard of a form that stays open after a confirmed discard (#4801).
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace, useLeaveRequest } from '@ap/kernel/testing';
import { useFormSurface } from '@ap/ui';
import { KernelFormSurfaceHost } from '../FormSurface';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'editor' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: testSpace().id }],
  menus: [testMenu({ id: 'editor', path: '/mars/editor', primary: true }), testMenu({ id: 'other', path: '/mars/other', primary: false })],
});

function Form() {
  const { navigate } = usePlatform();
  const [text, setText] = useState('');
  const surface = useFormSurface({ values: text, defaults: '', onSubmit: () => undefined });
  return <>
    <input aria-label="Text" value={text} onChange={event => setText(event.target.value)} />
    <button onClick={() => surface.requestExit(() => undefined)}>Replace one part</button>
    <button onClick={() => surface.requestExit(() => { navigate('/mars/other'); })}>Leave through the form</button>
    <button onClick={() => navigate('/mars/other')}>Leave</button>
    {surface.confirmation}
  </>;
}

function KernelQuestion() {
  const request = useLeaveRequest();
  return request && <div role="alertdialog" aria-label="Kernel question" />;
}

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); window.history.replaceState(null, '', '/mars/editor'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const kernelQuestion = () => screen.queryByRole('alertdialog', { name: 'Kernel question' });
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 0); }));

function mount() {
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
    <KernelFormSurfaceHost><Form /><KernelQuestion /></KernelFormSurfaceHost>
  </PlatformProvider></I18nProvider>);
  fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'Draft' } });
}

it('asks before a move when a confirmed discard left the form open with text', async () => {
  mount();
  press('Replace one part');
  press('버리기');
  await settle();
  expect(kernelQuestion()).toBeNull();
  press('Leave');
  await waitFor(() => expect(kernelQuestion()).not.toBeNull());
  expect(window.location.pathname).toBe('/mars/editor');
});

it('asks once for a move that the form itself was asked about', async () => {
  mount();
  press('Leave through the form');
  press('버리기');
  await settle();
  expect(window.location.pathname).toBe('/mars/other');
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('C4: leaves={ pageKeys } asks only when a listed page key changes and not on other same-path keys', async () => {
  const keyedRegistry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'editor' })],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: testSpace().id }],
    menus: [
      testMenu({ id: 'editor', path: '/mars/editor', primary: true, pageKeys: ['tab', 'q'] }),
      testMenu({ id: 'other', path: '/mars/other', primary: false }),
    ],
  });
  const leaves = { pageKeys: ['tab'] } as const;
  function TabScopedForm() {
    const { navigate } = usePlatform();
    const [text, setText] = useState('');
    const surface = useFormSurface({ values: text, defaults: '', leaves, onSubmit: () => undefined });
    return <>
      <input aria-label="Scoped" value={text} onChange={event => setText(event.target.value)} />
      <button onClick={() => navigate('/mars/editor?q=abc')}>Filter</button>
      <button onClick={() => navigate('/mars/editor?tab=denies')}>Switch tab</button>
      {surface.confirmation}
    </>;
  }
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={keyedRegistry}>
    <KernelFormSurfaceHost><TabScopedForm /><KernelQuestion /></KernelFormSurfaceHost>
  </PlatformProvider></I18nProvider>);
  fireEvent.change(screen.getByRole('textbox', { name: 'Scoped' }), { target: { value: 'Draft' } });

  press('Filter');
  await settle();
  expect(kernelQuestion()).toBeNull();
  expect(window.location.search).toBe('?q=abc');

  press('Switch tab');
  await waitFor(() => expect(kernelQuestion()).not.toBeNull());
  expect(window.location.search).toBe('?q=abc');
});
