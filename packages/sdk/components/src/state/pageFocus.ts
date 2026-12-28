import type { PageNavigation, useScreenPlace } from '@ap/kernel/host';

export const PANE_ROOT_SELECTOR = '[data-pane-id]';

export function paneRootOf(el: HTMLElement | null): HTMLElement | null {
  return el?.closest<HTMLElement>(PANE_ROOT_SELECTOR) ?? null;
}

/** The part of the document whose steps are `source`'s own: its board pane, else its page, else the side screen around a path bar that stands without a page. */
export function drillScopeOf(source: HTMLElement | null): HTMLElement | null {
  return paneRootOf(source) ?? source?.closest<HTMLElement>('[data-platform-page]') ?? source?.closest<HTMLElement>('[data-side-screen]') ?? null;
}

/** The title of a page: the one `PlatformPage` marks, an `h1` on the main screen and an `h2` on the side one, else the `h1` of a page its host draws. */
export function pageTitleOf(scope: ParentNode): HTMLElement | null {
  return scope.querySelector<HTMLElement>('[data-platform-page-title]') ?? scope.querySelector<HTMLElement>('[data-platform-page] h1');
}

/** Where a drill lands: the current step, else the page title. */
export function drillDestinationOf(scope: ParentNode): HTMLElement | null {
  return scope.querySelector<HTMLElement>('[aria-current="step"]') ?? pageTitleOf(scope);
}

export function paneRootById(id: string): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>(PANE_ROOT_SELECTOR)).find(el => el.dataset.paneId === id) ?? null;
}

export function detailFocusFallback(
  opener: HTMLElement | null,
  paneId: string | null,
  place: ReturnType<typeof useScreenPlace>,
  available: (element: HTMLElement | null) => element is HTMLElement,
): HTMLElement | null {
  if (available(opener)) return opener;
  const main = document.getElementById('platform-main');
  if (place === 'side') {
    // Kernel ends the pane id of a side screen with the id of its card, and leaves it out for the one called `side`.
    const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-side-screen][tabindex]'));
    const card = cards.find(({ dataset }) => dataset.sideScreen && paneId?.endsWith(`:${dataset.sideScreen}`))
      ?? cards.find(({ dataset }) => dataset.sideScreen === 'side') ?? cards[0] ?? null;
    if (available(card)) return card;
  }
  if (paneId === null || place === 'side') return available(main) ? main : null;

  const paneRoot = paneRootById(paneId);
  if (available(paneRoot)) return paneRoot;
  return Array.from(document.querySelectorAll<HTMLElement>(`${PANE_ROOT_SELECTOR}[tabindex]`)).find(available)
    ?? Array.from(document.querySelectorAll<HTMLElement>('[data-page-heading][tabindex]')).find(available)
    ?? (available(main) ? main : null);
}

/** The place a screen is drawn in: `main`, or the card of the side screen beside it. It outlives every page shown there. */
export const SCREEN_PLACE_SELECTOR = 'main[tabindex], [data-side-screen][tabindex]';

// A disappearing action returns focus to its pane root (a board pane, ADR-0049), else the place of its screen, or page content outside a shell (06 §26).
export function pageFallbackTarget(source: HTMLElement | null): HTMLElement | null {
  return source?.closest<HTMLElement>(`${PANE_ROOT_SELECTOR}[tabindex]`)
    ?? source?.closest<HTMLElement>(SCREEN_PLACE_SELECTOR)
    ?? source?.closest<HTMLElement>('[data-platform-page-content]')
    ?? source?.querySelector<HTMLElement>('[data-platform-page-content]')
    ?? null;
}

export function focusPageFallback(source: HTMLElement | null) {
  pageFallbackTarget(source)?.focus({ preventScroll: true });
}

/** Capture the focus return path before a transient action can remove its trigger. */
export function capturePageFocusReturn(opener: HTMLElement, source: HTMLElement = opener) {
  const doc = opener.ownerDocument;
  const fallback = pageFallbackTarget(source) ?? pageFallbackTarget(source.closest<HTMLElement>('[data-platform-page]'))
    ?? doc.getElementById('platform-main');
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

/** For the `onCloseAutoFocus` of a menu whose items may open a screen: the menu gives the focus back only when nothing else has taken it. */
export function keepMovedFocus(event: Event) {
  const focused = document.activeElement;
  if (focused && focused !== document.body) event.preventDefault();
}

// ReturnLink calls this after its synchronous Kernel navigation, before the destination commits.
export function requestReturnFocus(navigation: PageNavigation, href: string) {
  navigation.requestReturn(href);
}
