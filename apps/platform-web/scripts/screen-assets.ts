type AssetLookup = [runtime: string, paths: string[], screens: Record<number, number[]>];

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
    if (!table || typeof table[0] !== 'string' || !url.pathname.endsWith('/' + table[0])) return;
    const indexes = table[2]?.[ref];
    if (!Array.isArray(indexes) || !indexes.length) return;
    const base = new URL('./' + '../'.repeat(table[0].split('/').length - 1), url);
    const resolve = (paths: number[]) => paths.flatMap(index => {
      const path = table[1]?.[index];
      return typeof path === 'string' ? [new URL(path, base)] : [];
    });
    if (!supplemental) hint(document, resolve(indexes.slice(0, 1)), 'low');
    // The session can start before expanding the page graph. Supplemental engines follow the page's own assets.
    queueMicrotask(() => hint(document, resolve(indexes.slice(supplemental ? 0 : 1)), 'auto'));
  };
}
