import { afterEach, describe, expect, it, vi } from 'vitest';
import { GRID_SCROLLER_ATTRIBUTE, visibleAnchorRect } from '../visibleAnchor';

function grid({ headerBottom }: { headerBottom?: number } = {}) {
  const scroller = document.createElement('div');
  scroller.setAttribute(GRID_SCROLLER_ATTRIBUTE, '');
  const table = document.createElement('table');
  const head = table.createTHead().insertRow().insertCell();
  const body = table.createTBody().insertRow().insertCell();
  scroller.append(table);
  document.body.append(scroller);
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(220, 193, 1000, 597));
  Object.defineProperty(scroller, 'clientWidth', { value: 1000 });
  Object.defineProperty(scroller, 'clientHeight', { value: 597 });
  if (headerBottom !== undefined) vi.spyOn(table.tHead!, 'getBoundingClientRect').mockReturnValue(new DOMRect(220, 193, 1000, headerBottom - 193));
  const cell = (inHead: boolean, rect: DOMRect) => {
    const button = document.createElement('button');
    (inHead ? head : body).append(button);
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(rect);
    return button;
  };
  return { cell };
}

// JSDOM's DOMRect has no own properties, so compare its box as a plain object.
const box = ({ x, y, width, height }: DOMRect) => ({ x, y, width, height });

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('visibleAnchorRect', () => {
  it('anchors a body cell the grid shows whole to the cell itself', () => {
    const rect = new DOMRect(268, 300, 400, 24);
    expect(box(visibleAnchorRect(grid({ headerBottom: 217 }).cell(false, rect)))).toEqual(box(rect));
  });

  it('anchors a body cell taller than the grid at the top of its part below the sticky header', () => {
    const anchor = visibleAnchorRect(grid({ headerBottom: 217 }).cell(false, new DOMRect(268, -357, 400, 1768)));
    expect(box(anchor)).toEqual(box(new DOMRect(268, 217, 400, 0)));
  });

  it('anchors a body cell partly behind the sticky header at the header edge', () => {
    const anchor = visibleAnchorRect(grid({ headerBottom: 217 }).cell(false, new DOMRect(268, 200, 400, 40)));
    expect(box(anchor)).toEqual(box(new DOMRect(268, 217, 400, 0)));
  });

  it('measures a cell of the sticky first row against the grid top', () => {
    const rect = new DOMRect(268, 193, 400, 24);
    expect(box(visibleAnchorRect(grid({ headerBottom: 217 }).cell(true, rect)))).toEqual(box(rect));
  });

  it('clips the anchor to the grid horizontally', () => {
    const anchor = visibleAnchorRect(grid().cell(false, new DOMRect(1000, -10, 400, 900)));
    expect(box(anchor)).toEqual(box(new DOMRect(1000, 193, 220, 0)));
  });
});
