import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { Plugin, Rolldown } from 'vite';

const HINTS = fileURLToPath(new URL('./screen-assets.ts', import.meta.url));
const LAZY_CHUNK = fileURLToPath(new URL('../../../packages/sdk/components/src/lazyChunk.tsx', import.meta.url));

/** Bind only this file. Following imports or type-checking the app is unnecessary to resolve lexical shadows. */
function bindSource(id: string, code: string) {
  const source = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true);
  const options = { noLib: true, noResolve: true, allowJs: true };
  const program = ts.createProgram([id], options, { ...ts.createCompilerHost(options), getSourceFile: file => file === id ? source : undefined });
  return { source, checker: program.getTypeChecker() };
}

/** Shares the emitted JS/CSS graph with the fetch-only startup path. Normal imports and CSS injection still belong to Vite. */
export function screenModuleFiles(lazyChunkModule = LAZY_CHUNK): Plugin {
  const references: string[] = [];
  const engineModule = realpathSync(lazyChunkModule);
  return {
    name: 'ap-screen-module-files',
    apply: 'build',
    enforce: 'pre',
    buildStart() { references.length = 0; },
    async transform(code, id, { magicString }) {
      if (!magicString || (!code.includes('screenModule') && !code.includes('lazyChunk'))) return;
      const { source, checker } = bindSource(id, code);
      const bindings = new Map<ts.Symbol, boolean>();
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const clause = statement.importClause;
        if (clause?.isTypeOnly || !clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
        for (const specifier of clause.namedBindings.elements) {
          if (specifier.isTypeOnly) continue;
          const name = (specifier.propertyName ?? specifier.name).text;
          const isPage = name === 'screenModule' && statement.moduleSpecifier.text === '@ap/kernel';
          const isEngine = name === 'lazyChunk' && (await this.resolve(statement.moduleSpecifier.text, id))?.id === engineModule;
          if (!isPage && !isEngine) continue;
          const symbol = checker.getSymbolAtLocation(specifier.name);
          if (symbol) bindings.set(symbol, isEngine);
        }
      }
      if (bindings.size === 0) return;

      const identifiers = new Set<string>();
      const calls: { specifier: string; insertAt: number; supplemental: boolean }[] = [];
      const visit = (node: ts.Node) => {
        if (ts.isIdentifier(node)) identifiers.add(node.text);
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 1) {
          const symbol = checker.getSymbolAtLocation(node.expression);
          const supplemental = symbol && bindings.get(symbol);
          const loader = node.arguments[0];
          if (supplemental !== undefined && loader && ts.isArrowFunction(loader)) {
            // Keep the import in the original declaration, including any export selection.
            const body = loader.body;
            const load = ts.isCallExpression(body) && ts.isPropertyAccessExpression(body.expression) && body.expression.name.text === 'then'
              ? body.expression.expression : body;
            const path = ts.isCallExpression(load) && load.expression.kind === ts.SyntaxKind.ImportKeyword ? load.arguments[0] : undefined;
            if (path && ts.isStringLiteral(path)) calls.push({ specifier: path.text, insertAt: loader.end, supplemental });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      if (calls.length === 0) return;

      let binding = '__apScreenAssetHints';
      while (identifiers.has(binding)) binding += '_';
      for (const { specifier, insertAt, supplemental } of calls) {
        const resolved = await this.resolve(specifier, id);
        if (!resolved || resolved.external) continue;
        const ref = references.push(resolved.id) - 1;
        magicString.appendLeft(insertAt, `, ${binding}(${ref}${supplemental ? ', true' : ''})`);
      }
      magicString.append(`
import { screenAssetHints as ${binding} } from ${JSON.stringify(HINTS)};`);
      return { code: magicString.toString(), map: magicString.generateMap({ hires: 'boundary' }) };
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
        const closures = references.map(id => {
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
          return [...files].map(file => {
            const existing = indexes.get(file);
            if (existing !== undefined) return existing;
            const index = indexes.size;
            indexes.set(file, index);
            return index;
          });
        });
        // Keep the closure order and use fixed-width base-36 indexes so paths and separators are not repeated.
        const width = Math.max(0, indexes.size - 1).toString(36).length;
        const screens = closures.map(closure => closure.map(index => index.toString(36).padStart(width, '0')).join(''));
        const lookup = JSON.stringify([runtime.fileName, [...indexes.keys()], screens]).replaceAll('<', '\\u003c');
        html.source = html.source.replace('</body>', () => `<script id="ap-screen-assets" type="application/json">${lookup}</script></body>`);
      },
    },
  };
}
