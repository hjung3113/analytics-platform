import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { group, installResizeObserver, mountDock, row } from './harness';

afterEach(cleanup);

it.each(['Escape', 'release'])('restores the current separator range after %s in a narrower box', async end => {
  const observer = installResizeObserver();
  try {
    const { calls } = mountDock({
      layout: row([50, 50], group(['a']), group(['b'])),
      ids: ['a', 'b'],
      props: { minPanelSize: { width: 90, height: 90 } },
    });
    const separator = await screen.findByRole('separator');
    await waitFor(() => expect(separator).toHaveAttribute('aria-valuemax', '90'));
    const pointer = (type: string, target: Element | Document, clientX: number) =>
      fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }), { pointerId: 1 }));
    pointer('pointerdown', separator, 450);
    expect(separator.closest('[data-dock-layout]')).toHaveAttribute('data-dock-resizing');

    if (end === 'Escape') {
      pointer('pointermove', document, 810);
      await waitFor(() => expect(separator).toHaveAttribute('aria-valuenow', '90'));
    }

    // The held surface keeps its size, so its range stays the one its value belongs to until the hold ends.
    observer.resize(450);
    expect(separator).toHaveAttribute('aria-valuemin', '10');
    expect(separator).toHaveAttribute('aria-valuemax', '90');
    expect(separator).toHaveAttribute('aria-valuenow', end === 'Escape' ? '90' : '50');

    if (end === 'Escape') fireEvent.keyDown(separator, { key: 'Escape' });
    else pointer('pointerup', document, 450);

    await waitFor(() => expect(separator.closest('[data-dock-layout]')).not.toHaveAttribute('data-dock-resizing'));
    await waitFor(() => expect(separator).toHaveAttribute('aria-valuemin', '20'));
    expect(separator).toHaveAttribute('aria-valuemax', '80');
    expect(separator).toHaveAttribute('aria-valuenow', '50');
    expect(calls.layout).toHaveLength(0);

    fireEvent.keyDown(separator, { key: 'End' });
    expect(separator).toHaveAttribute('aria-valuenow', '80');
  } finally {
    cleanup();
    observer.restore();
  }
});
