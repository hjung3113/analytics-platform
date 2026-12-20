type AssetLookup = [runtime: string, paths: string[], screens: Record<number, number[] | string>];

const lookups = new WeakMap<Element, AssetLookup | undefined>();
const runtimeUrl = new URL(import.meta.url);

function lookupFor(document: Document): AssetLookup | undefined {
  const lookup = document.getElementById('ap-screen-assets');
  if (!lookup) return;
  if (!lookups.has(lookup)) {
    let table: AssetLookup | undefined;
    try { table = JSON.parse(lookup.textContent ?? '') as AssetLookup; } catch { /* Ordinary imports still work. */ }
    lookups.set(lookup, table);
  }
  return lookups.get(lookup);
}

function hint(document: Document, urls: readonly URL[], priority: 'low' | 'auto'): void {
  const linked = new Set([...document.head.querySelectorAll<HTMLLinkElement>(
    'link[rel="modulepreload"], link[rel="stylesheet"], link[rel="preload"][as="style"]',
  )].map(link => link.href));
  for (const { href, pathname } of urls) {
    if (linked.has(href)) continue;
    const link = document.createElement('link');
    const css = pathname.endsWith('.css');
    link.rel = css ? 'preload' : 'modulepreload';
    link.setAttribute('as', css ? 'style' : 'script');
    link.crossOrigin = 'anonymous';
    link.setAttribute('fetchpriority', priority);
    link.href = href;
    link.addEventListener('error', () => { link.remove(); }, { once: true });
    document.head.append(link);
    linked.add(href);
  }
}

/** Only the corresponding import activates the styles and evaluates the modules. */
export function screenAssetHints(ref: number, supplemental = false, url = runtimeUrl): (document: Document) => void {
  return document => {
    const table = lookupFor(document);
    if (!table || typeof table[0] !== 'string' || !url.pathname.endsWith('/' + table[0]) || !Array.isArray(table[1])) return;
    const screen = table[2]?.[ref];
    if (!screen?.length) return;
    const width = Math.max(0, table[1].length - 1).toString(36).length;
    const indexes = typeof screen === 'string' && /^[0-9a-z]+$/.test(screen) && screen.length % width === 0
      ? Array.from({ length: screen.length / width }, (_, index) => Number.parseInt(screen.slice(index * width, (index + 1) * width), 36))
      : screen;
    if (!Array.isArray(indexes)) return;
    const base = new URL('./' + '../'.repeat(table[0].split('/').length - 1), url);
    const resolve = (paths: number[]) => paths.flatMap(index => {
      const path = Number.isSafeInteger(index) ? table[1][index] : undefined;
      if (typeof path !== 'string' || !path) return [];
      try {
        const asset = new URL(path, base);
        return asset.origin === base.origin && asset.pathname.startsWith(base.pathname) ? [asset] : [];
      } catch { return []; }
    });
    if (!supplemental) hint(document, resolve(indexes.slice(0, 1)), 'low');
    // The session can start before expanding the page graph. Supplemental engines follow the page's own assets.
    queueMicrotask(() => {
      try {
        hint(document, resolve(indexes.slice(supplemental ? 0 : 1)), 'auto');
      } catch { /* Hints are optional. */ }
    });
  };
}
