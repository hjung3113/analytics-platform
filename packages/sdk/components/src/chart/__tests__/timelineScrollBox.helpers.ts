import { vi } from 'vitest';

/** Chromium keeps the old offset under display:none, but loses it when detached. */
export function installTimelineScrollBox(canSee = (element: Element) => !element.closest('[hidden]')) {
  const offsets = new WeakMap<Element, number>();
  const absent = (element: Element) => !element.isConnected || !canSee(element);
  const visibility = Object.getOwnPropertyDescriptor(Element.prototype, 'checkVisibility');
  Object.defineProperty(Element.prototype, 'checkVisibility', {
    configurable: true, value(this: Element) { return !absent(this); },
  });
  const reads = vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
    if (!this.isConnected) offsets.delete(this);
    return absent(this) ? 0 : offsets.get(this) ?? 0;
  });
  const writes = vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, top: number) {
    if (!this.isConnected) offsets.delete(this);
    if (absent(this)) return;
    const height = Number.parseFloat((this as HTMLElement).style.height);
    const content = Number.parseFloat((this.lastElementChild as HTMLElement | null)?.style.height ?? '');
    offsets.set(this, Math.max(0, Number.isFinite(content - height) ? Math.min(content - height, top) : top));
  });
  return {
    reads, writes,
    detached(element: Element) { offsets.delete(element); },
    restore() {
      reads.mockRestore();
      writes.mockRestore();
      if (visibility) Object.defineProperty(Element.prototype, 'checkVisibility', visibility);
      else Reflect.deleteProperty(Element.prototype, 'checkVisibility');
    },
  };
}
