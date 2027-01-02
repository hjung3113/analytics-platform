import { afterEach, describe, expect, it, vi } from 'vitest';
import { revealInScroll, showsInScroll } from '../visibleArea';

/** A 33 px scroll area at the top of the page with one 32 px row that rests at `rest` and is drawn `slide` px from there while its transition runs. */
function paneWithRow(rest: number, slide = 0) {
  const pane = document.createElement('div');
  const row = document.createElement('div');
  pane.append(row);
  document.body.append(pane);
  pane.style.overflowY = 'auto';
  Object.defineProperty(pane, 'clientHeight', { value: 33 });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 200, 33);
  if (slide) row.style.transition = 'transform 200ms ease';
  const drawnAt = () => (row.style.transition === 'none' ? 0 : slide);
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    return element === row ? { overflowY: 'visible', position: 'static', scrollMarginTop: row.style.scrollMarginTop, transform: `matrix(1, 0, 0, 1, 0, ${drawnAt()})` } as CSSStyleDeclaration : real(element, pseudo);
  });
  row.getBoundingClientRect = () => new DOMRect(0, rest + drawnAt() - pane.scrollTop, 200, 32);
  row.scrollIntoView = () => {
    const { top, bottom } = row.getBoundingClientRect();
    if (top < 0) pane.scrollTop += top;
    else if (bottom > 33) pane.scrollTop += bottom - 33;
  };
  return { pane, row };
}

describe('what a scroll area shows of an element (#4694)', () => {
  afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

  it('counts any part that shows, and nothing that only touches the edge', () => {
    const { pane, row } = paneWithRow(64);
    expect(showsInScroll(row)).toBe(false);
    pane.scrollTop = 40;
    expect(showsInScroll(row)).toBe(true);
    pane.scrollTop = 96;
    expect(showsInScroll(row)).toBe(false);
  });

  it('does not count what lies under the sticky controls, but counts those controls', () => {
    const { pane, row } = paneWithRow(0);
    pane.style.scrollPaddingTop = '20px';
    pane.scrollTop = 14; // 18 px of the row are in the area, all of them under the controls.
    expect(showsInScroll(row)).toBe(false);
    pane.scrollTop = 8;
    expect(showsInScroll(row)).toBe(true);
    const search = document.createElement('input');
    const bar = document.createElement('div');
    bar.style.position = 'sticky';
    bar.append(search);
    pane.prepend(bar);
    search.getBoundingClientRect = () => new DOMRect(0, 2, 200, 16);
    expect(showsInScroll(search)).toBe(true);
  });

  it('counts the margin that an element declares for a further sticky control, and a padding in percent', () => {
    const { pane, row } = paneWithRow(0);
    pane.style.scrollPaddingTop = '10px';
    row.style.scrollMarginTop = '12px';
    pane.scrollTop = 11; // The row ends at 21 px, under the 22 px of both controls.
    expect(showsInScroll(row)).toBe(false);
    pane.scrollTop = 6;
    expect(showsInScroll(row)).toBe(true);
    row.style.scrollMarginTop = '';
    pane.style.scrollPaddingTop = '60%'; // 19.8 of 33 px
    pane.scrollTop = 13;
    expect(showsInScroll(row)).toBe(false);
    pane.scrollTop = 8;
    expect(showsInScroll(row)).toBe(true);
    pane.style.scrollPaddingTop = 'calc(10% + 20px)'; // 23.3 px
    pane.scrollTop = 9;
    expect(showsInScroll(row)).toBe(false);
    pane.scrollTop = 7;
    expect(showsInScroll(row)).toBe(true);
    pane.style.scrollPaddingTop = 'calc(10% - 20px)'; // CSS uses no padding below zero.
    pane.scrollTop = 40;
    expect(showsInScroll(row)).toBe(false);
  });

  it('reads a sliding row where it comes to rest', () => {
    expect(showsInScroll(paneWithRow(0, 64).row)).toBe(true);
    vi.restoreAllMocks();
    expect(showsInScroll(paneWithRow(64, -64).row)).toBe(false);
  });

  it('scrolls to where a sliding row comes to rest and lets the slide go on', () => {
    const { pane, row } = paneWithRow(64, -64);
    revealInScroll(row);
    expect(pane.scrollTop).toBe(63);
    expect(row.style.transition).toContain('transform 200ms');
    expect(row.style.transform).toBe('');
  });
});
