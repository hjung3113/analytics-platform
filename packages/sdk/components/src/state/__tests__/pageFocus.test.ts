import { afterEach, describe, expect, it } from 'vitest';
import { capturePageFocusReturn, focusPageFallback, paneRootById, paneRootOf } from '../pageFocus';

afterEach(() => { document.body.replaceChildren(); });

describe('pane roots', () => {
  it('finds the owning pane and looks up literal ids without selector interpolation', () => {
    const pane = document.createElement('section');
    pane.dataset.paneId = 'sheet.["one"]';
    const child = document.createElement('button');
    pane.append(child);
    document.body.append(pane);
    expect(paneRootOf(child)).toBe(pane);
    expect(paneRootOf(pane)).toBe(pane);
    expect(paneRootOf(null)).toBeNull();
    expect(paneRootOf(document.body)).toBeNull();
    expect(paneRootById('sheet.["one"]')).toBe(pane);
    expect(paneRootById('missing')).toBeNull();
  });

  it('keeps the focus fallback requirement that a pane root has tabindex', () => {
    const main = document.createElement('main');
    main.tabIndex = -1;
    const pane = document.createElement('section');
    pane.dataset.paneId = 'one';
    const child = document.createElement('button');
    pane.append(child);
    main.append(pane);
    document.body.append(main);
    focusPageFallback(child);
    expect(document.activeElement).toBe(main);
    pane.tabIndex = -1;
    focusPageFallback(child);
    expect(document.activeElement).toBe(pane);
  });
});

describe('focus after an action whose button disappears', () => {
  const PAGE = '<div data-platform-page><div data-toolbar><button>pick</button></div><div data-platform-page-content tabindex="-1" id="content"></div></div>';
  const PATH = '<nav><button>pick</button></nav>';
  const card = (body: string) => `<main id="platform-main" tabindex="-1"></main><section data-side-screen tabindex="-1" id="card">${body}</section>`;
  it.each([
    ['the content of its page in a side screen', card(PAGE), 'content'],
    ['the side screen where the button has no page', card(PATH), 'card'],
    ['the board pane before the content of its page', `<main id="platform-main" tabindex="-1"><section data-pane-id="p" tabindex="-1" id="pane">${PAGE}</section></main>`, 'pane'],
    ['the main screen where nothing else owns the button', `<main id="platform-main" tabindex="-1"></main>${PATH}`, 'platform-main'],
  ])('goes to %s', (_, html, id) => {
    document.body.innerHTML = html;
    const button = document.querySelector('button')!;
    button.focus();
    const restore = capturePageFocusReturn(button);
    button.remove();
    restore();
    expect(document.activeElement?.id).toBe(id);
  });
});
