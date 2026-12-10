// Single source (#2828): the 기초 pages and the 사용 지침 quotes read the design files at build time, never a copy of them.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const ID = 'virtual:design-sources';
const UI_SRC = path.resolve(path.dirname(createRequire(import.meta.url).resolve('@ap/ui/theme-tokens.json')), '..');
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const FILES = {
  colors: path.join(UI_SRC, 'theme/theme-tokens.json'),
  tokens: path.join(UI_SRC, 'styles/tokens.css'),
  platform: path.join(UI_SRC, 'styles/platform-tokens.css'),
  roles: path.join(UI_SRC, 'styles/index.css'),
};
/** Every quoted document, by repository path. */
export const DOCS = ['DESIGN.md', 'docs/contract/components.md', 'docs/contract/chart.md', 'docs/contract/cross-menu-links.md', 'docs/contract/kernel.md', 'docs/contract/layout.md',
  'docs/adr/0058-analysis-chart-spec-union.md', 'docs/adr/0064-topn-bar-and-lane-timeline.md', 'docs/adr/0121-ordered-interval-track-sdk-piece.md',
  'docs/adr/0175-chart-selection-feeds-next-analysis.md'] as const;
export type Doc = (typeof DOCS)[number];
export type Part = { file: string; text: string };

/**
 * The one resolver for a quoted document: the § files a split contract's index links in its own directory (`docs/contract/<name>/`), in index row order, or the document itself when it is not split.
 * Reads, watch files and the source links under quotes all use these repository-relative paths.
 */
export function parts(root: string, doc: string): string[] {
  const dir = path.posix.basename(doc, '.md');
  const row = new RegExp(`\\]\\(${dir}/([\\w.-]+\\.md)(?:#[^)]*)?\\)`, 'g');
  const listed = new Set([...readFileSync(path.join(root, doc), 'utf8').matchAll(row)].map(([, file]) => file));
  return listed.size === 0 ? [doc] : [...listed].map(file => `${path.posix.dirname(doc)}/${dir}/${file}`);
}

export function designSources(): Plugin {
  return {
    name: 'ap-design-sources',
    resolveId: id => (id === ID ? `\0${ID}` : null),
    load(id) {
      if (id !== `\0${ID}`) return null;
      const read = (file: string) => readFileSync(file, 'utf8');
      // Each quoted document as its parts in reading order, every part and its index file watched (an added § file arrives through its index row).
      const sources = Object.fromEntries(DOCS.map(doc => {
        this.addWatchFile(path.join(ROOT, doc));
        return [doc, parts(ROOT, doc).map(file => {
          this.addWatchFile(path.join(ROOT, file));
          return { file, text: read(path.join(ROOT, file)) };
        })];
      })) as Record<Doc, Part[]>;
      for (const file of Object.values(FILES)) this.addWatchFile(file);
      const json = JSON.parse(read(FILES.colors)) as { color: Record<string, { $value: { hex: string } }> };
      const data = {
        colors: Object.entries(json.color).map(([name, token]) => ({ name, hex: token.$value.hex })),
        vars: [...cssVars(read(FILES.tokens)), ...cssVars(read(FILES.platform))],
        roles: [...read(FILES.roles).matchAll(/^\s*\.(t-[\w-]+|tabular)\s*\{\s*([^}]*?)\s*\}/gm)].map(([, name, css]) => ({ name: name!, css: css! })),
        sources,
      };
      return Object.entries(data).map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`).join('\n');
    },
  };
}

/** `--name: value; /* note *\/` declarations of a stylesheet, in file order. */
const cssVars = (css: string) => [...css.matchAll(/^\s*--([\w-]+):\s*([^;]+);[ \t]*(?:\/\*\s*(.*?)\s*\*\/)?/gm)]
  .map(([, name, value, note]) => ({ name: name!, value: value!.trim(), note: note ?? '' }));
