// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import type { WorkspacePanelRemove } from '@ap/components';
import { ClosePanelButton } from '../ConfigurationWorkspace';

const hook = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@ap/components', async original => ({ ...await original<object>(), useWorkspacePanelRemove: () => hook.value }));

const OUTSIDE: WorkspacePanelRemove = { remove: onRemove => onRemove?.(), blocked: null };
const KEPT: WorkspacePanelRemove = { remove: () => {}, blocked: { ko: '유지 필요', en: 'Kept' } };

it.each([
  { name: 'outside a workspace panel', value: OUTSIDE, disabled: false, reason: null },
  { name: 'in a panel the menu keeps', value: KEPT, disabled: true, reason: '유지 필요' },
])('ClosePanelButton closes through the hook: $name', async ({ value, disabled, reason }) => {
  hook.value = value;
  const host = document.createElement('div');
  document.body.append(host);
  const root: Root = createRoot(host);
  const onClose = vi.fn();
  await act(async () => root.render(<I18nProvider><ClosePanelButton label="닫기" onClose={onClose} /></I18nProvider>));
  const button = host.querySelector<HTMLButtonElement>('button[aria-label="닫기"]');
  expect(button).not.toBeNull();
  expect(button!.hasAttribute('disabled')).toBe(disabled);
  const described = document.getElementById(button!.getAttribute('aria-describedby') ?? '');
  if (reason === null) expect(described).toBeNull();
  else expect(described?.textContent).toBe(reason);
  await act(async () => button!.click());
  if (disabled) expect(onClose).not.toHaveBeenCalled();
  else expect(onClose).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  host.remove();
});
