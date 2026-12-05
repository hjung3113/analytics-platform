import { expect, it } from 'vitest';
import { resolveOption } from '../EChartImpl';

it('resolves the same typography from the injected environment regardless of document tokens', () => {
  const root = document.documentElement;
  const previous = root.style.getPropertyValue('--font-sans');
  const env = {
    baseText: { fontFamily: 'injected', fontSize: 13, color: 'black' },
    axisText: { fontSize: 12, fontWeight: 400, color: 'black' },
    markSize: 12,
    tooltipHost: () => null,
    reducedMotion: false,
  };
  try {
    root.style.setProperty('--font-sans', 'first-font');
    const first = resolveOption({}, env);
    root.style.setProperty('--font-sans', 'second-font');
    expect(resolveOption({}, env)).toEqual(first);
    expect(first.textStyle).toEqual(env.baseText);
    expect(resolveOption({ textStyle: { fontFamily: 'consumer' } }, env).textStyle).toEqual({ fontFamily: 'consumer' });
  } finally {
    if (previous) root.style.setProperty('--font-sans', previous);
    else root.style.removeProperty('--font-sans');
  }
});
