import { describe, expect, it } from 'vitest';
import { shieldDrag } from '../usePointerDrag';

function fireSelectStart(target: EventTarget) {
  const event = new Event('selectstart', { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe('shieldDrag', () => {
  it('cancels selectstart on elements and text nodes inside the shielded dock, not inside a nested dock', () => {
    const outer = document.createElement('div');
    outer.setAttribute('data-dock-layout', '');
    const label = document.createElement('span');
    const text = document.createTextNode('label text');
    label.appendChild(text);
    const inner = document.createElement('div');
    inner.setAttribute('data-dock-layout', '');
    const innerLabel = document.createElement('span');
    innerLabel.textContent = 'nested text';
    inner.appendChild(innerLabel);
    outer.append(label, inner);
    document.body.appendChild(outer);

    try {
      const release = shieldDrag(outer);
      expect(outer.hasAttribute('data-dock-shield')).toBe(true);
      expect(fireSelectStart(label).defaultPrevented).toBe(true);
      expect(fireSelectStart(text).defaultPrevented).toBe(true);
      expect(fireSelectStart(innerLabel).defaultPrevented).toBe(false);

      // Overlapping shield keeps blocking until the last release.
      const release2 = shieldDrag(outer);
      release();
      expect(outer.hasAttribute('data-dock-shield')).toBe(true);
      expect(fireSelectStart(label).defaultPrevented).toBe(true);

      release2();
      expect(outer.hasAttribute('data-dock-shield')).toBe(false);
      expect(fireSelectStart(label).defaultPrevented).toBe(false);
    } finally {
      outer.remove();
    }
  });
});
