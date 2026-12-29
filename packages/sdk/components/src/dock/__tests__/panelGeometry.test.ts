import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitDockPanelGeometry, observeDockPanelGeometry } from '../panelGeometry';

const panelWith = (...fits: Parameters<typeof observeDockPanelGeometry>[1][]) => {
  const panel = document.createElement('div');
  panel.setAttribute('data-dock-panel', '');
  document.body.append(panel);
  for (const fit of fits) observeDockPanelGeometry(panel.appendChild(document.createElement('div')), fit);
  return panel;
};
const fail = (message: string) => () => { throw new Error(message); };

afterEach(() => { document.body.replaceChildren(); });

describe('a dock geometry commit in which a listener fails', () => {
  it('finishes every listener and throws the first of several errors', () => {
    const finish = vi.fn();
    const panel = panelWith({ finish: fail('first') }, { finish: fail('second') }, { finish });
    expect(() => commitDockPanelGeometry([panel])).toThrow('first');
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it.each(['hold', 'fill', 'measure'] as const)('ends the fit at a failed %s, then finishes every listener and throws that error', phase => {
    const later = vi.fn();
    const finish = vi.fn();
    const panel = panelWith({ [phase]: fail(phase), finish: fail('finish') }, { [phase]: later, finish });
    expect(() => commitDockPanelGeometry([panel])).toThrow(phase);
    expect(later).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledTimes(1);
  });
});
