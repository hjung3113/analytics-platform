// The scan of a production build output: no source map and no external origin. The start kit's check, the consumer check and the
// platform web build (ops/platform-api/scripts/release/web-image-output-check.mjs) share it. It imports Node built-ins only, so CI
// can tell from this one path that the scan changed (`bundle` in .github/scripts/classify-changes.mjs).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Origins a production bundle may name without fetching them. Anything else in the build output is an external origin
 * (acceptance 5). Exact origins only, each with its reason:
 * - www.w3.org: XML namespace identifiers (SVG, XHTML, MathML).
 * - react.dev: React's error-decoder link in production error messages.
 * - app.invalid, x: base URLs @ap/kernel hands `new URL()` to parse a path (context/location.ts, MainScreenProvider.tsx).
 * - tailwindcss.com: the URL in Tailwind's `/*!` license comment, which Vite 8's CSS minifier (Lightning CSS) keeps as a legal
 *   comment (#3030).
 */
export const ALLOWED_ORIGINS = Object.freeze(['http://www.w3.org', 'https://www.w3.org', 'https://react.dev', 'http://app.invalid', 'http://x', 'https://tailwindcss.com']);

/** Every file under `root`, as `/`-separated relative paths, sorted. */
export function listFiles(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.isDirectory() ? listFiles(root, path) : [path];
    })
    .sort();
}

/** Source maps and external origins in a build output folder. Returns failure strings. */
export function scanBuildOutput(dist, allowed = ALLOWED_ORIGINS) {
  const failures = [];
  for (const path of listFiles(dist)) {
    if (path.endsWith('.map')) {
      failures.push(`${path}: source map in the build output`);
      continue;
    }
    if (!/\.(js|mjs|css|html|json|svg|txt)$/.test(path)) continue;
    const text = readFileSync(join(dist, path), 'utf8');
    if (/[#@]\s*sourceMappingURL=/.test(text)) failures.push(`${path}: sourceMappingURL comment`);
    const origins = new Set([...text.matchAll(/\bhttps?:\/\/[A-Za-z0-9.-]+(?::\d+)?/g)].map((match) => match[0]));
    for (const origin of origins) if (!allowed.includes(origin)) failures.push(`${path}: external origin ${origin}`);
  }
  return failures;
}
