import type { PageNavigation } from '@ap/kernel/host';

export const PANE_ROOT_SELECTOR = '[data-pane-id]';

export function paneRootOf(el: HTMLElement | null): HTMLElement | null {
  return el?.closest<HTMLElement>(PANE_ROOT_SELECTOR) ?? null;
}

/** The part of the document whose steps are `source`'s own: its board pane, else its page, else the side screen around a path bar that stands without a page. */
export function drillScopeOf(source: HTMLElement | null): HTMLElement | null {
  return paneRootOf(source) ?? source?.closest<HTMLElement>('[data-platform-page]') ?? source?.closest<HTMLElement>('[data-side-screen]') ?? null;
}

export function drillDestinationOf(scope: ParentNode): HTMLElement | null {
  return scope.querySelector<HTMLElement>('[aria-current="step"]') ?? scope.querySelector<HTMLElement>('[data-platform-page] h1');
}

export function paneRootById(id: string): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>(PANE_ROOT_SELECTOR)).find(el => el.dataset.paneId === id) ?? null;
}

export function detailFocusFallback(
  opener: HTMLElement | null,
  paneId: string | null,
  available: (element: HTMLElement | null) => element is HTMLElement,
): HTMLElement | null {
  if (available(opener)) return opener;
  const main = document.getElementById('platform-main');
  if (paneId === null) return available(main) ? main : null;

  const paneRoot = paneRootById(paneId);
  if (available(paneRoot)) return paneRoot;
  return Array.from(document.querySelectorAll<HTMLElement>(`${PANE_ROOT_SELECTOR}[tabindex]`)).find(available)
    ?? Array.from(document.querySelectorAll<HTMLElement>('[data-page-heading][tabindex]')).find(available)
    ?? (available(main) ? main : null);
}

// A disappearing action returns focus to its pane root (a board pane, ADR-0049), else main, or outside main (06 §26) the content of its page, or the side screen where it has no page.
export function pageFallbackTarget(source: HTMLElement | null): HTMLElement | null {
  return source?.closest<HTMLElement>(`${PANE_ROOT_SELECTOR}[tabindex]`)
    ?? source?.closest<HTMLElement>('main[tabindex]')
    ?? source?.closest<HTMLElement>('[data-platform-page-content]')
    ?? source?.querySelector<HTMLElement>('[data-platform-page-content]')
    ?? source?.closest<HTMLElement>('[data-platform-page]')?.querySelector<HTMLElement>('[data-platform-page-content]')
    ?? source?.closest<HTMLElement>('[data-side-screen][tabindex]')
    ?? null;
}

export function focusPageFallback(source: HTMLElement | null) {
  pageFallbackTarget(source)?.focus({ preventScroll: true });
}

/** Capture the focus return path before a transient action can remove its trigger. */
export function capturePageFocusReturn(opener: HTMLElement, source: HTMLElement = opener) {
  const doc = opener.ownerDocument;
  const fallback = pageFallbackTarget(source) ?? doc.getElementById('platform-main');
  const focus = (target: HTMLElement | null) => {
    if (!target?.isConnected || target.closest('[hidden], [inert]')) return false;
    target.focus({ preventScroll: true });
    return doc.activeElement === target;
  };
  return (replacement?: () => boolean) => {
    if (doc.activeElement !== doc.body) return;
    if (focus(opener) || replacement?.()) return;
    focus(fallback);
  };
}

// ReturnLink calls this after its synchronous Kernel navigation, before the destination commits.
export function requestReturnFocus(navigation: PageNavigation, href: string) {
  navigation.requestReturn(href);
}
