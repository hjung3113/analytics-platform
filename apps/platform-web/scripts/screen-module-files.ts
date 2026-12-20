import { posix } from 'node:path';
import ts from 'typescript';
import type { Plugin } from 'vite';

/** Gives a managed menu a URL for a fetch-only head start. Vite still owns the dynamic import and its CSS dependencies. */
export function screenModuleFiles(): Plugin {
  const references: string[] = [];
  return {
    name: 'ap-screen-module-files',
    apply: 'build',
    enforce: 'pre',
    buildStart() { references.length = 0; },
    async transform(code, id) {
      if (!/\/(?:menus|platform)\/.+\/src\//.test(id) || !code.includes('screenModule(')) return;
      const source = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, false);
      const calls: { specifier: string; insertAt: number }[] = [];
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'screenModule' && node.arguments.length === 1) {
          const loader = node.arguments[0];
          if (!loader || !ts.isArrowFunction(loader)) return;
          // The loader must start with import(...), optionally selecting an export with .then(...).
          const body = loader.body;
          const load = ts.isCallExpression(body) && ts.isPropertyAccessExpression(body.expression) && body.expression.name.text === 'then'
            ? body.expression.expression : body;
          if (!ts.isCallExpression(load) || load.expression.kind !== ts.SyntaxKind.ImportKeyword) return;
          const path = load.arguments[0];
          if (path && ts.isStringLiteral(path)) calls.push({ specifier: path.text, insertAt: loader.end });
          return;
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      if (calls.length === 0) return;

      const edits = await Promise.all(calls.map(async ({ specifier, insertAt }) => {
        const resolved = await this.resolve(specifier, id);
        if (!resolved || resolved.external) this.error(`Cannot resolve managed screen ${specifier} from ${id}`);
        const ref = references.push(resolved.id) - 1;
        return { insertAt, text: `, "__AP_SCREEN_MODULE_URL_${ref}__"` };
      }));
      // The one-line insertions preserve all original line positions for diagnostics.
      return { code: edits.reduceRight((result, edit) => result.slice(0, edit.insertAt) + edit.text + result.slice(edit.insertAt), code), map: null };
    },
    renderChunk(code, importer, _options, { chunks }) {
      if (!code.includes('__AP_SCREEN_MODULE_URL_')) return;
      const dynamic = new Map(Object.values(chunks).filter(chunk => chunk.isDynamicEntry)
        .map(chunk => [chunk.facadeModuleId, chunk.fileName]));
      return code.replace(/(["'])__AP_SCREEN_MODULE_URL_(\d+)__\1/g, (_match, _quote: string, index: string) => {
        const id = references[Number(index)];
        const file = id === undefined ? undefined : dynamic.get(id);
        // Rolldown may inline an import into an existing static chunk. There's no separate screen file to warm then.
        if (file === undefined || file === importer.fileName) return 'void 0';
        const relative = posix.relative(posix.dirname(importer.fileName), file);
        return `new URL(${JSON.stringify(relative)}, import.meta.url).href`;
      });
    },
  };
}
