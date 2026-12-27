import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PlatformAdapter } from '@ap/contracts';
import { memoryStorage } from '@ap/kernel/testing';
import { app, OPEN, page, press, server, settle } from './test-support';

await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, '', OPEN);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('shows real parts whose selection stays inside: no address, no request, nothing stored', async () => {
  const f = server();
  const asked: string[] = [];
  const adapter = new Proxy(f.adapter, { get: (target, key, self) => {
    const value: unknown = Reflect.get(target, key, self);
    return typeof value === 'function' && !['session', 'subscribe'].includes(String(key)) ? (...args: unknown[]) => { asked.push(String(key)); return Reflect.apply(value, target, args); } : value;
  } }) as PlatformAdapter;
  render(app(adapter));
  const preview = await waitFor(() => within(page()).getByRole('region', { name: '미리보기' }));
  await settle();
  expect(within(preview).getByRole('table', { name: '동작 시간' })).toBeTruthy();
  const before = { asked: asked.length, stored: localStorage.length };
  const push = vi.spyOn(window.history, 'pushState'), replace = vi.spyOn(window.history, 'replaceState');
  const row = within(preview).getByRole('button', { name: 'PHOTO0112' });
  expect(row.closest('tr')).not.toHaveAttribute('aria-current');
  await settle(() => { fireEvent.click(row); });
  expect(row).toHaveClass('font-semibold');
  await press('조회', preview);
  expect([push.mock.calls, replace.mock.calls, asked.slice(before.asked), localStorage.length]).toEqual([[], [], [], before.stored]);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});
