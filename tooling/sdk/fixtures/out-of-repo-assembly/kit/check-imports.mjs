// The import boundary of this project, the first step of `pnpm check`. tsc and the packages' `exports` already refuse an import of an
// undeclared @ap/* entry; they accept a path into node_modules, a path out of the project, and a side-effect or style sheet import of
// an undeclared entry. Those reach files the platform may move in any release, so they are refused here by name.
// Usage: node check-imports.mjs   (after install: the installed packages' `exports` are the list of entries)
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SCRIPT = /\.[cm]?[jt]sx?$/;
const NOT_SOURCE = new Set(['node_modules', 'dist', 'vendor', 'patches']);

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
    if (entry.name.startsWith('.') || NOT_SOURCE.has(entry.name)) return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return SCRIPT.test(entry.name) || entry.name.endsWith('.css') ? [path] : [];
  });
}

/** Every literal module specifier of a script: import, export … from, import type, import(), require() and reference paths. */
function scriptImports(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = source.referencedFiles.map(({ fileName, pos }) => ({ specifier: /^[./]/.test(fileName) ? fileName : `./${fileName}`, pos }));
  const add = (node) => { if (node && ts.isStringLiteralLike(node)) found.push({ specifier: node.text, pos: node.getStart(source) }); };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) add(node.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function styleImports(text) {
  // Blanked, not removed: the reported line stays right.
  const code = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  return [...code.matchAll(/@(?:import|reference|plugin|config)\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)].map((match) => ({ specifier: match[1], pos: match.index }));
}

/** Why `specifier` may not be imported from `file`, or undefined. */
function refusal(root, file, specifier) {
  const target = specifier.split('?')[0];
  const entry = /^(@ap\/[^/]+)(\/.+)?$/.exec(target);
  if (entry) {
    const manifest = join(root, 'node_modules', entry[1], 'package.json');
    if (!existsSync(manifest)) return `${entry[1]} is not installed`;
    return Object.hasOwn(JSON.parse(readFileSync(manifest, 'utf8')).exports ?? {}, `.${entry[2] ?? ''}`) ? undefined : `is not an entry of ${entry[1]} (see "exports" in its package.json)`;
  }
  let path;
  if (target.startsWith('file:')) path = fileURLToPath(target);
  else if (/^\.\.?(\/|$)/.test(target)) path = resolve(dirname(file), target);
  // Vite reads a leading slash as the project root.
  else if (isAbsolute(target)) path = existsSync(join(root, target)) ? join(root, target) : target;
  else return undefined;
  const inside = relative(root, path).split(sep);
  if (inside.includes('node_modules')) return 'reaches into node_modules; import the package entry instead';
  return inside[0] === '..' || isAbsolute(relative(root, path)) ? 'leaves the project' : undefined;
}

export function importFailures(root) {
  return sourceFiles(root).flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return (file.endsWith('.css') ? styleImports(text) : scriptImports(file, text)).flatMap(({ specifier, pos }) => {
      const reason = refusal(root, file, specifier);
      return reason ? [`${relative(root, file).split(sep).join('/')}:${text.slice(0, pos).split('\n').length}: "${specifier}" ${reason}`] : [];
    });
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const failures = importFailures(dirname(realpathSync(fileURLToPath(import.meta.url))));
  if (failures.length > 0) {
    process.stderr.write(`check-imports FAILED:\n${failures.join('\n')}\n`);
    process.exitCode = 1;
  }
}
