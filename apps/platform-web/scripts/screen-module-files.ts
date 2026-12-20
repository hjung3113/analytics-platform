import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { Plugin, Rolldown } from 'vite';

const HINTS = fileURLToPath(new URL('./screen-assets.ts', import.meta.url));
const managedRoot = (name: string | undefined) => name === 'screenModule' || name === 'lazyChunk';

/** Shares the emitted JS/CSS graph with the fetch-only startup path. Normal imports and CSS injection still belong to Vite. */
export function screenModuleFiles(): Plugin {
  const references: string[] = [];
  return {
    name: 'ap-screen-module-files',
    apply: 'build',
    enforce: 'pre',
    buildStart() { references.length = 0; },
    async transform(code, id) {
      if (!code.includes('screenModule(') && !code.includes('lazyChunk(')) return;
      const source = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, false);
      const calls: { specifier: string; insertAt: number; supplemental: boolean }[] = [];
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && managedRoot(node.expression.text) && node.arguments.length === 1) {
          const loader = node.arguments[0];
          if (!loader || !ts.isArrowFunction(loader)) return;
          // The loader must start with import(...), optionally selecting an export with .then(...).
          const body = loader.body;
          const load = ts.isCallExpression(body) && ts.isPropertyAccessExpression(body.expression) && body.expression.name.text === 'then'
            ? body.expression.expression : body;
          if (!ts.isCallExpression(load) || load.expression.kind !== ts.SyntaxKind.ImportKeyword) return;
          const path = load.arguments[0];
          if (path && ts.isStringLiteral(path)) calls.push({
            specifier: path.text, insertAt: loader.end, supplemental: node.expression.text === 'lazyChunk',
          });
          return;
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      if (calls.length === 0) return;

      const edits = await Promise.all(calls.map(async ({ specifier, insertAt, supplemental }) => {
        const resolved = await this.resolve(specifier, id);
        if (!resolved || resolved.external) this.error(`Cannot resolve managed screen ${specifier} from ${id}`);
        const ref = references.push(resolved.id) - 1;
        return { insertAt, text: `, __apScreenAssetHints(${ref}${supplemental ? ', true' : ''})` };
      }));
      // The one-line insertions preserve all original line positions for diagnostics.
      const edited = edits.reduceRight((result, edit) => result.slice(0, edit.insertAt) + edit.text + result.slice(edit.insertAt), code);
      return { code: `${edited}
import { screenAssetHints as __apScreenAssetHints } from ${JSON.stringify(HINTS)};`, map: null };
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const html = bundle['index.html'];
        if (html?.type !== 'asset' || typeof html.source !== 'string') return;
        const chunks = Object.values(bundle).filter((chunk): chunk is Rolldown.OutputChunk => chunk.type === 'chunk');
        // Version the numeric references with the app entry, whose hash covers the dynamic import graph.
        const runtime = chunks.find(chunk => chunk.isEntry && chunk.moduleIds.includes(HINTS));
        if (!runtime) return;
        const roots = new Map(chunks.filter(chunk => chunk.isDynamicEntry).map(chunk => [chunk.facadeModuleId, chunk]));
        const indexes = new Map<string, number>();
        const entries = references.flatMap((id, ref) => {
          const root = roots.get(id);
          // Rolldown can inline the import into a static chunk, leaving no separate root.
          if (!root) return [];
          const files = new Set<string>();
          const visit = (file: string) => {
            const chunk = bundle[file];
            if (files.has(file) || chunk?.type !== 'chunk' || chunk.isEntry) return;
            files.add(file);
            chunk.viteMetadata?.importedCss.forEach(css => files.add(css));
            chunk.imports.forEach(visit);
          };
          visit(root.fileName);
          return [[ref, [...files].map(file => {
            if (!indexes.has(file)) indexes.set(file, indexes.size);
            return indexes.get(file);
          })]];
        });
        // Keep the inert table after the boot frame and styles. The deferred entry still starts with the whole table.
        const lookup = JSON.stringify([runtime.fileName, [...indexes.keys()], Object.fromEntries(entries)]).replaceAll('<', '\\u003c');
        html.source = html.source.replace('</body>', () => `<script id="ap-screen-assets" type="application/json">${lookup}</script></body>`);
      },
    },
  };
}
