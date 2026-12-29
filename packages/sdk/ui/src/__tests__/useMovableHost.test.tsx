// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useMovableHost } from '../useMovableHost';

function fixture() {
  const first = document.createElement('div');
  const next = document.createElement('div');
  const outside = document.createElement('button');
  document.body.append(first, next, outside);
  return { first, next, outside };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it.each(['body', 'null', 'outside', 'hidden', 'hidden child', 'removed', 'detached', 'disabled'])(
  'moves the same host and respects the focus rule for %s',
  scenario => {
    const { first, next, outside } = fixture();
    const { result } = renderHook(() => useMovableHost({
      enabled: true, tag: 'span', className: 'inline-flex', restoreFocus: scenario !== 'disabled',
    }));
    const { host, adopt } = result.current;
    if (!host) throw new Error('Expected an enabled host');
    const child = document.createElement('div');
    const input = document.createElement('input');
    child.append(input);
    host.append(child);
    const release = adopt(first);
    input.focus();
    expect(input).toHaveFocus();

    release?.();
    first.remove();
    expect(document.body).toHaveFocus();
    if (scenario === 'outside') outside.focus();
    if (scenario === 'hidden') next.hidden = true;
    if (scenario === 'hidden child') child.hidden = true;
    if (scenario === 'removed') next.append(input);
    if (scenario === 'detached') input.remove();

    const focus = vi.spyOn(input, 'focus');
    if (scenario === 'null') {
      const activeElement = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(null);
      try {
        adopt(next);
      } finally {
        activeElement.mockRestore();
      }
    } else {
      adopt(next);
    }
    expect(next).toContainElement(host);
    switch (scenario) {
      case 'body':
      case 'null': expect(input).toHaveFocus(); break;
      case 'outside': expect(outside).toHaveFocus(); break;
      default: expect(document.body).toHaveFocus();
    }
    if (scenario !== 'body' && scenario !== 'null') expect(focus).not.toHaveBeenCalled();
  },
);

it('has its host in the first render, so nothing waits for a second commit to find the target', () => {
  const hosts: unknown[] = [];
  renderHook(() => { hosts.push(useMovableHost({ enabled: true }).host); });
  expect(hosts[0]).toBeInstanceOf(HTMLDivElement);
  expect(new Set(hosts).size).toBe(1);
});

it('releases the host on disable and creates a fresh one when enabled again', () => {
  const { first } = fixture();
  const { result, rerender } = renderHook(enabled => useMovableHost({ enabled }), { initialProps: true });
  const original = result.current.host;
  act(() => { result.current.adopt(first); });
  expect(original).toBeInTheDocument();
  rerender(false);
  expect(original).not.toBeInTheDocument();
  expect(result.current.host).toBeNull();
  rerender(true);
  expect(result.current.host).toBeInstanceOf(HTMLDivElement);
  expect(result.current.host).not.toBe(original);
});

it('removes each unmounted owner’s host from a surface that stays mounted', () => {
  const { first } = fixture();
  for (let mount = 0; mount < 3; mount += 1) {
    const { result, unmount } = renderHook(() => useMovableHost({ enabled: true }), { reactStrictMode: true });
    const { host, adopt } = result.current;
    const release = adopt(first);
    expect(first.childElementCount).toBe(1);
    expect(first.firstElementChild).toBe(host);

    release?.();
    expect(first.firstElementChild).toBe(host);
    adopt(first);
    expect(first.firstElementChild).toBe(host);

    unmount();
    expect(first).toBeInTheDocument();
    expect(first.childElementCount).toBe(0);
  }
});
