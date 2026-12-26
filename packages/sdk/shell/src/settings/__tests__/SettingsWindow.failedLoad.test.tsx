import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { app, OPEN, page, press, server } from './test-support';

const { reloadApp } = vi.hoisted(() => ({ reloadApp: vi.fn() }));
vi.mock('../../frame/reload', () => ({ reloadApp }));
vi.mock('../SettingsWindow', () => { throw new TypeError('Failed to fetch dynamically imported module: /assets/settings.js'); });

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('says inside the window that it could not load, offers another try, and still closes', async () => {
  window.history.replaceState(null, '', OPEN);
  render(app(server().adapter));
  await waitFor(() => expect(page().querySelector('[data-shell-boundary] button')).not.toBeNull());
  expect(within(page()).queryByRole('region')).toBeNull();
  await press('돌아가기');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(window.location.search).toBe('?v=1&q=x');
});

it.each([
  ['ko', '저장하지 않은 작업은 사라집니다', '페이지 새로고침'],
  ['en', 'unsaved work', 'Reload page'],
])('says that loading again reloads the page and what that loses (%s)', async (lang, consequence, button) => {
  localStorage.setItem('platform:lang', lang);
  window.history.replaceState(null, '', OPEN);
  render(app(server({ lang }).adapter));
  const reload = await within(await screen.findByRole('dialog')).findByRole('button', { name: button });
  expect(page().querySelector('[data-shell-boundary]')).toHaveTextContent(consequence);
  // One box with its title, announced once.
  expect(within(page()).getAllByRole('alert')).toHaveLength(1);
  expect(within(page()).getByRole('alert')).toHaveClass('bg-accent-danger-soft');
  expect(within(page()).getByRole('alert')).toContainElement(reload);
  expect(reloadApp).not.toHaveBeenCalled();
  await press(button);
  expect(reloadApp).toHaveBeenCalledTimes(1);
});
