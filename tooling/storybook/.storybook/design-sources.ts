// Single source (#2828): the 기초 pages and the 사용 지침 quotes read the design files at build time, never a copy of them.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
  design: path.join(ROOT, 'DESIGN.md'),
  components: path.join(ROOT, 'docs/contract/components.md'),
};
// Further rule sources quoted by the 데이터 시각화 and 템플릿 pages, keyed by their repository path.
const QUOTED = ['docs/contract/chart.md', 'docs/contract/cross-menu-links.md', 'docs/contract/kernel.md', 'docs/contract/layout.md', 'docs/adr/0058-analysis-chart-spec-union.md', 'docs/adr/0064-topn-bar-and-lane-timeline.md', 'docs/adr/0121-ordered-interval-track-sdk-piece.md',
  'docs/adr/0175-chart-selection-feeds-next-analysis.md'];
const COMPONENTS = 'docs/contract/components.md';

/** `--name: value; /* note *\/` declarations of a stylesheet, in file order. */
const cssVars = (css: string) => [...css.matchAll(/^\s*--([\w-]+):\s*([^;]+);[ \t]*(?:\/\*\s*(.*?)\s*\*\/)?/gm)]
  .map(([, name, value, note]) => ({ name: name!, value: value!.trim(), note: note ?? '' }));
/**
 * The one resolver for a quoted document: the `*.md` § files beside a split contract (`docs/contract/<name>/`, name order), or the document itself when it is not split.
 * Reads, watch files and the source links under quotes all use these paths.
 */
export const sourceFiles = (doc: string) => {
  const dir = doc.slice(0, -'.md'.length);
  return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.md')).sort().map(name => path.join(dir, name)) : [doc];
};

export function designSources(): Plugin {
  return {
    name: 'ap-design-sources',
    resolveId: id => (id === ID ? `\0${ID}` : null),
    load(id) {
      if (id !== `\0${ID}`) return null;
      // Each quoted document as its parts in reading order: the repository path and the line count (`docs` joins the texts, so a quote's line maps back to its file).
      const sources = Object.fromEntries([COMPONENTS, ...QUOTED].map(doc => [doc, sourceFiles(path.join(ROOT, doc)).map(file => {
        this.addWatchFile(file);
        return { file: path.relative(ROOT, file).split(path.sep).join('/'), lines: readFileSync(file, 'utf8').split('\n').length };
      })]));
      for (const file of Object.values(FILES)) this.addWatchFile(file);
      const read = (file: string) => readFileSync(file, 'utf8');
      const json = JSON.parse(read(FILES.colors)) as { color: Record<string, { $value: { hex: string } }> };
      const data = {
        colors: Object.entries(json.color).map(([name, token]) => ({ name, hex: token.$value.hex })),
        vars: [...cssVars(read(FILES.tokens)), ...cssVars(read(FILES.platform))],
        roles: [...read(FILES.roles).matchAll(/^\s*\.(t-[\w-]+|tabular)\s*\{\s*([^}]*?)\s*\}/gm)].map(([, name, css]) => ({ name: name!, css: css! })),
        docs: { 'DESIGN.md': read(FILES.design), ...Object.fromEntries(Object.entries(sources).map(([doc, parts]) => [doc, parts.map(part => read(path.join(ROOT, part.file))).join('\n')])) },
        sourceFiles: Object.fromEntries(Object.entries(sources).map(([doc, parts]) => [doc, parts.map(part => part.file)])),
        sourceLines: Object.fromEntries(Object.entries(sources).map(([doc, parts]) => [doc, parts.map(part => part.lines)])),
      };
      return Object.entries(data).map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`).join('\n');
    },
  };
}
