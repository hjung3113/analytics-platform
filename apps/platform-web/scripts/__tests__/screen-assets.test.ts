// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { screenAssetHints } from '../screen-assets.ts';

const runtime = new URL('https://example.test/preview/assets/start-current.js');

function lookup(data: unknown): void {
  const script = document.createElement('script');
  script.id = 'ap-screen-assets';
  script.type = 'application/json';
  script.textContent = typeof data === 'string' ? data : JSON.stringify(data);
  document.head.append(script);
}

afterEach(() => { document.head.replaceChildren(); });

it('requests only the matched file closure without evaluating scripts or applying styles', async () => {
  lookup([
    'assets/start-current.js',
    ['assets/page.js', 'assets/shared.js', 'assets/page.css', 'assets/other.js'],
    { 0: [0, 1, 2], 1: [3] },
  ]);
  const hint = screenAssetHints(0, false, runtime);
  hint(document);
  hint(document);
  await Promise.resolve();
  const links = [...document.querySelectorAll('link')];
  expect(links.map(link => [link.href, link.rel, link.getAttribute('as'), link.crossOrigin, link.getAttribute('fetchpriority')])).toEqual([
    ['https://example.test/preview/assets/page.js', 'modulepreload', 'script', 'anonymous', 'low'],
    ['https://example.test/preview/assets/shared.js', 'modulepreload', 'script', 'anonymous', 'auto'],
    ['https://example.test/preview/assets/page.css', 'preload', 'style', 'anonymous', 'auto'],
  ]);
  const listener = vi.fn();
  window.addEventListener('vite:preloadError', listener);
  try {
    links[0]?.dispatchEvent(new Event('error'));
    expect(links[0]?.isConnected).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('vite:preloadError', listener);
  }
});

it.each([[''], ['stale HTML'], [['assets/start-old.js', ['assets/old.js'], { 0: [0] }]]])(
  'leaves the ordinary import to resolve an unavailable lookup (%s)',
  async data => {
    lookup(data);
    screenAssetHints(0, false, runtime)(document);
    await Promise.resolve();
    expect(document.querySelector('link')).toBeNull();
  },
);

it('queues the page dependencies ahead of the supplemental engine', async () => {
  lookup([
    'assets/start-current.js',
    ['assets/page.js', 'assets/shared.js', 'assets/engine.js', 'assets/renderer.js'],
    { 0: [0, 1], 1: [2, 1, 3] },
  ]);
  screenAssetHints(0, false, runtime)(document);
  screenAssetHints(1, true, runtime)(document);
  const names = () => [...document.querySelectorAll('link')].map(link => [
    link.href.split('/').at(-1), link.getAttribute('fetchpriority'),
  ]);
  expect(names()).toEqual([['page.js', 'low']]);
  await Promise.resolve();
  expect(names()).toEqual([['page.js', 'low'], ['shared.js', 'auto'], ['engine.js', 'auto'], ['renderer.js', 'auto']]);
});
