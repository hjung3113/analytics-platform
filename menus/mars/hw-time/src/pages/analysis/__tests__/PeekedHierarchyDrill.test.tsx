// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { answer, renderOverview, settle } from '../test-support';

// The engine's api, taken from its ready event: the test reaches the real engine through the components engine seam.
const engine = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).probeDockEngine());

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

/** One pointer press and release on `target`, the events a real click sends (the package has no user-event). */
function press(target: Element) {
  fireEvent.pointerDown(target, { button: 0 }); fireEvent.mouseDown(target, { button: 0 });
  fireEvent.pointerUp(target, { button: 0 }); fireEvent.mouseUp(target, { button: 0 }); fireEvent.click(target, { button: 0 });
}

it('drills by clicking a Module type name inside the peeked hierarchy (#3999)', async () => {
  await renderOverview('&moduleType=PM', answer, { realWorkspace: true });
  expect(engine.api).toBeDefined();
  fireEvent.keyDown(await screen.findByRole('tab', { name: '계층' }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '위로 접기' }));
  await settle();
  const chip = document.querySelector<HTMLElement>('[data-workspace-edge-panel="tree"]')!;
  expect(chip).not.toBeNull();
  press(chip);
  await waitFor(() => expect(document.querySelector('[data-dock-floating="tree"]')).not.toBeNull());
  const type = () => Array.from(document.querySelectorAll<HTMLElement>('[data-dock-panel="tree"] [role="treeitem"][aria-level="1"]')).find(node => node.dataset.id === 'LK');
  await waitFor(() => expect(type()).toBeDefined());
  // The row under the treeitem holds the name; its click drills.
  const row = type()!.firstElementChild!;
  press(Array.from(row.querySelectorAll('span')).find(node => node.textContent === 'LK')!);
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('moduleType')).toBe('LK'));
  expect(document.querySelector('[data-dock-floating="tree"]')).not.toBeNull();
});
