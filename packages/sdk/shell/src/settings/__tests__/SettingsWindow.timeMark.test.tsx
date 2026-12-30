import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { app, loaded, OPEN, page, press, server, settle } from './test-support';

vi.mock('../chartKeysShown', () => ({ CHART_KEYS_SHOWN: true }));
vi.mock('@ap/components', async original => {
  const components = await original<typeof import('@ap/components')>();
  return {
    ...components,
    // Exercise the real try-out and host with the optional Timeline surfaces enabled.
    Timeline: (props: import('@ap/components').TimelineProps) => <components.Timeline {...props} overview timeMark />,
  };
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['label', 'strip'])('uses the held %s Escape before the settings window or an open hint', async held => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { readonly pointerId = 1; readonly isPrimary = true; });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 340));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, {
    get: (_, prop) => prop === 'measureText' ? (text: string) => ({ width: text.length * 6 })
      : prop === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : () => {},
  }) as never);
  window.history.replaceState(null, '', OPEN);
  render(app(server().adapter));
  await loaded();
  await press('차트 조작 바꾸기');
  const timeline = await screen.findByRole('region', { name: '써 보기' });
  const queries = within(timeline);
  const strip = await queries.findByRole('slider', { name: /^전체 기간 띠/ });
  const label = queries.getByRole('slider', { name: '시각 선' });
  const point = (clientX: number, buttons = 1) => ({ clientX, clientY: 12, buttons });
  await settle(() => {
    label.focus();
    fireEvent.keyDown(label, { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.keyUp(label, { key: 'ArrowRight', code: 'ArrowRight' });
  });
  const track = strip.querySelector<HTMLElement>('[data-timeline-track]')!;
  const line = timeline.querySelector<HTMLElement>('[data-timeline-mark-line]')!;
  const position = () => held === 'label' ? line.style.transform : track.style.getPropertyValue('--timeline-window-left');
  if (held === 'strip') {
    const full = position();
    await press('확대', timeline);
    await waitFor(() => expect(position()).not.toBe(full));
  } else {
    await waitFor(() => expect(line.style.visibility).toBe('inherit'));
  }
  const target = held === 'label' ? label : strip.querySelector('[data-timeline-window]')!;
  const before = position();
  await settle(() => {
    fireEvent.pointerDown(target, point(305));
    fireEvent.pointerMove(target, point(345));
  });
  await waitFor(() => expect(position()).not.toBe(before));
  const help = queries.getByRole('button', { name: '조작 방법' });
  act(() => help.focus());
  const hint = () => document.querySelector('[data-fill-tip][data-state$="open"]');
  await waitFor(() => expect(hint()).toBeVisible());
  const escape = (target: Element, repeat = false) => fireEvent.keyDown(target, { key: 'Escape', code: 'Escape', repeat });
  try {
    await settle(() => { escape(help); });
    await waitFor(() => expect(position()).toBe(before));
    expect(hint()).toBeVisible();
    expect(help).toHaveFocus();
    await settle(() => {
      timeline.focus();
      escape(timeline, true);
      fireEvent.pointerUp(target, point(370, 0));
    });
    expect(position()).toBe(before);
    expect(within(page()).getByRole('button', { name: '모든 설정' })).toBeInTheDocument();
    fireEvent.keyUp(timeline, { key: 'Escape', code: 'Escape' });
    await settle(() => { escape(timeline); });
    await waitFor(() => expect(label).toHaveAttribute('aria-valuetext', '없음'));
    await settle(() => { escape(timeline); });
    expect(within(page()).queryByRole('button', { name: '모든 설정' })).toBeNull();
  } finally {
    fireEvent.keyUp(document.body, { key: 'Escape', code: 'Escape' });
  }
});
