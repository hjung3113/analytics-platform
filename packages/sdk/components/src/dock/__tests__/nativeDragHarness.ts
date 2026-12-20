import { fireEvent, screen } from '@testing-library/react';
import { vi } from 'vitest';

function required(element: HTMLElement | null, name: string) {
  if (!element) throw new Error(`Missing ${name}`);
  return element;
}

export function nativeTab(id: string) {
  return screen.getByRole('tab', { name: `패널 ${id}` });
}

export function nativeGroup(id: string) {
  return required(nativeTab(id).closest('[data-dock-group]'), 'dock group');
}

export function nativeBody(id: string) {
  return required(nativeGroup(id).querySelector(':scope > .dv-content-container'), 'group content slot');
}

export function nativeHandle(id: string) {
  return required(nativeGroup(id).querySelector('.dv-void-container'), 'group drag handle');
}

export function mockNativeBounds() {
  const root = required(document.querySelector('[data-dock-layout]'), 'dock root');
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 600));
  for (const [index, group] of root.querySelectorAll<HTMLElement>('[data-dock-group]').entries()) {
    const bounds = new DOMRect(40 + index * 270, 40, 250, 250);
    vi.spyOn(group, 'getBoundingClientRect').mockReturnValue(bounds);
    const body = required(group.querySelector(':scope > .dv-content-container'), 'group content slot');
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(bounds.x, 80, 250, 210));
    for (const [tab, element] of group.querySelectorAll<HTMLElement>('[data-tab-panel-id]').entries()) {
      vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(bounds.x + tab * 60, 40, 60, 40));
    }
  }
  return root;
}

export function nativeAt(target: Element, event: 'dragover' | 'drop', clientX: number, clientY: number) {
  const input = new MouseEvent(event, { bubbles: true, cancelable: true, clientX, clientY });
  fireEvent(target, input);
  return input.defaultPrevented;
}
