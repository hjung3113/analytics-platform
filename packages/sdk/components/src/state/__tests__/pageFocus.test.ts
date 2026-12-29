import { afterEach, describe, expect, it } from 'vitest';
import { capturePageFocusReturn, detailFocusFallback, drillDestinationOf, drillScopeOf, focusPageFallback, paneRootById, paneRootOf } from '../pageFocus';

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

it('keeps the steps of a path bar without a page to its board pane', () => {
  document.body.innerHTML = '<main><div data-platform-page></div><section data-pane-id="p" id="pane"><nav><button>step</button></nav></section></main>';
  expect(drillScopeOf(document.querySelector('button'))?.id).toBe('pane');
});

it.each([
  ['the title PlatformPage marks, before an h1', '<h1>lead</h1><h2 data-platform-page-title id="title">page</h2>'],
  ['the h1 of a page its host draws', '<h1 id="title">page</h1>'],
])('lands a drill without steps on %s', (_case, head) => {
  document.body.innerHTML = `<h1>outside</h1><div data-platform-page>${head}</div>`;
  expect(drillDestinationOf(document)?.id).toBe('title');
  expect(drillDestinationOf(document.querySelector('[data-platform-page]')!)?.id).toBe('title');
});

describe('a button beside the content of a side page', () => {
  const beside = () => {
    document.body.innerHTML = `<main id="platform-main" tabindex="-1"></main><section data-side-screen tabindex="-1" id="card">
      <div data-platform-page><div><button>act</button></div><div data-platform-page-content tabindex="-1"></div></div></section>`;
    const button = document.querySelector('button')!;
    button.focus();
    return button;
  };

  it('gives the focus to the card before Reset acts, as main takes it on the main screen', () => {
    focusPageFallback(beside());
    expect(document.activeElement?.id).toBe('card');
  });

  it('gives the focus to the card once a picker is gone', () => {
    const picker = beside();
    const restore = capturePageFocusReturn(picker);
    picker.remove();
    restore();
    expect(document.activeElement?.id).toBe('card');
  });
});

it('brings the focus of a closed detail to the card of its own side screen', () => {
  document.body.innerHTML = `<main id="platform-main" tabindex="-1"></main>${['p1', 'p2', 'side'].map(id => `<section id="card-${id}" data-side-screen="${id}" tabindex="-1"></section>`).join('')}`;
  const available = (element: HTMLElement | null): element is HTMLElement => element !== null;
  const cardOf = (paneId: string) => detailFocusFallback(null, paneId, 'side', available)?.id;
  expect([cardOf('tab-side:p1'), cardOf('tab-side:p2'), cardOf('tab-side')]).toEqual(['card-p1', 'card-p2', 'card-side']);
});
