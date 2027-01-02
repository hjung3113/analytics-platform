import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeAll } from 'vitest';
import { registerDefaultHost } from '../lib/host/host-seam';

// Screens that read the host seam keep working in tests without wrapping (a test that needs none calls clearDefaultHost()).
// Imported in beforeAll, after the test file's vi.mock calls are registered: a static import here would bind the real
// `@tanstack/react-router` Link and `sonner` before a file mocks them.
beforeAll(async () => {
  const { tanstackHost } = await import('./host-adapters/lib/host/tanstack-host');
  registerDefaultHost(tanstackHost);
});

// The real rich editor is a lazy chunk (`React.lazy(() => import('./RichEditorImpl'))`): its first load in a test file is a cold transform of tiptap
// and ProseMirror, which takes seconds on a busy machine and about one on a free CI runner. RTL's 1 s default for waitFor/findBy then fails with the
// editor still on its loading placeholder (#2150). Waiting longer costs nothing when the editor is quick; a missing element still fails.
configure({ asyncUtilTimeout: 10_000 });

// Vitest's `globals: false` config means @testing-library/react does NOT
// auto-register cleanup. Wire it explicitly so DOM nodes from prior tests
// don't leak into queries.
afterEach(() => {
  cleanup();
});

// jsdom doesn't implement window.scrollTo; TanStack Router's
// scroll-restoration hook calls it on every transition. Stub to keep test
// logs free of "Not implemented" noise.
if (typeof window !== 'undefined' && !window.scrollTo) {
  Object.defineProperty(window, 'scrollTo', { value: () => {}, writable: true });
} else if (typeof window !== 'undefined') {
  window.scrollTo = (() => {}) as typeof window.scrollTo;
}

// jsdom doesn't implement Element.prototype.scrollIntoView. Radix Select
// calls it on the selected item when its content mounts, and the throw
// unmounts the whole tree — every query after that sees an empty body.
// Real browsers (and the Playwright visual harness) have it.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: () => {},
    writable: true,
  });
}

// jsdom has no ResizeObserver; cmdk's CommandList observes its sizer to keep
// the selected row scrolled into view (#611). Same class of gap as
// scrollIntoView above — real browsers have it.
if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

// jsdom lays out no text, so a Range has neither rectangle method. ProseMirror asks a Range where the selection is when it scrolls to it,
// one frame after a focus: the throw then belongs to no test and fails the whole run.
if (typeof Range !== 'undefined' && typeof Range.prototype.getClientRects !== 'function') {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}
