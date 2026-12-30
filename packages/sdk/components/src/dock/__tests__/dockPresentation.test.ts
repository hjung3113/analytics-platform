import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { group, installResizeObserver, mountDock, row } from './harness';
import { mockNativeBounds, nativeAt, nativeBody, nativeTab } from './nativeDragHarness';

const observer = installResizeObserver();
if (typeof PointerEvent === 'undefined') vi.stubGlobal('PointerEvent', class extends MouseEvent {});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
afterAll(() => { observer.restore(); vi.unstubAllGlobals(); });

describe('native Dock presentation (#1141)', () => {
  it('shows a group-sized center target, a half-sized split, and a tab insertion line', async () => {
    mountDock({ layout: row([50, 50], group(['a']), group(['b', 'c'])) });
    await screen.findByRole('tab', { name: '패널 a' });
    const root = mockNativeBounds();
    const preview = root.querySelector<HTMLElement>('[data-dock-native-target]')!;
    fireEvent.dragStart(nativeTab('a'));
    expect(nativeAt(nativeBody('b'), 'dragover', 420, 180)).toBe(true);
    expect(preview.dataset.dockNativeTarget).toBe('center');
    expect([preview.style.width, preview.style.height]).toEqual(['250px', '250px']);
    expect(nativeAt(nativeBody('b'), 'dragover', 322, 180)).toBe(true);
    expect(preview.dataset.dockNativeTarget).toBe('left');
    expect([preview.style.width, preview.style.height]).toEqual(['125px', '250px']);
    expect(nativeAt(nativeTab('b'), 'dragover', 322, 56)).toBe(true);
    expect(preview.dataset.dockNativeTarget).toBe('tab');
    expect([preview.style.width, preview.style.height]).toEqual(['2px', '40px']);
  });

  it('switches tabs immediately in Calm', async () => {
    mountDock({ layout: group(['a', 'b']), ids: ['a', 'b'] });
    await screen.findByRole('tab', { name: '패널 b' });
    fireEvent.pointerDown(nativeTab('b'), { button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true });
    expect(nativeTab('b')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: '패널 b' })).toContainElement(screen.getByTestId('content-b'));
    expect(screen.queryByRole('tabpanel', { name: '패널 a' })).toBeNull();
    expect(screen.getByTestId('content-a').closest('[data-dock-panel]')).toHaveAttribute('inert');
  });
});
