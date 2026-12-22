// The import boundary of this project, the first step of `pnpm check`. It refuses three things, because each reaches a file the
// platform may move in any release: a path into node_modules, a path out of the project, and an @ap/* entry the installed package's
// `exports` does not offer. Everything it cannot place (an alias, a missing file or package) passes; tsc and the build answer for that.
// Usage: node check-imports.mjs   (after install: the installed packages' `exports` are the list of entries)
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SCRIPT = /\.[cm]?[jt]sx?$/;
const NOT_SOURCE = new Set(['node_modules', 'dist', 'vendor', 'patches']);

/** Scripts and style sheets of the project. The top `public/` is served as it is: nothing resolves the paths inside it. */
function sourceFiles(directory, skip) {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
    if (entry.name.startsWith('.') || NOT_SOURCE.has(entry.name) || entry.name === skip) return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return SCRIPT.test(entry.name) || entry.name.endsWith('.css') ? [path] : [];
  });
}

/** Every literal module specifier of a script: import, export … from, import type, import(), require() and reference paths. */
function scriptImports(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = source.referencedFiles.map(({ fileName, pos }) => ({ specifier: /^\./.test(fileName) || isAbsolute(fileName) ? fileName : `./${fileName}`, pos }));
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

/** PostCSS as the installed Vite brings it, so a style sheet is read the way the build reads it. */
function loadPostcss(root) {
  try {
    const vite = createRequire(join(root, 'package.json')).resolve('vite/package.json');
    return createRequire(realpathSync(vite))('postcss');
  } catch (cause) {
    throw new Error('check-imports cannot read style sheets: PostCSS was not found through the installed vite package. Install the dependencies; if this Vite no longer brings PostCSS, update check-imports.mjs.', { cause });
  }
}

// The operand at the start of an at-rule's params: a string, a url() of a string, or an unquoted url(). Vite does not unescape it either.
const OPERAND = /^\s*(?:(?:url\(\s*)?(?:"((?:\\[^]|[^"\\])*)"|'((?:\\[^]|[^'\\])*)')|url\(((?:\\[^]|[^)\\])*)\))/i;

/** The operand of every import at-rule. A sheet PostCSS cannot parse has none: the build reports it. */
function styleImports(postcss, text) {
  const found = [];
  let sheet;
  try { sheet = postcss.parse(text, { map: false }); } catch (error) {
    if (error.name === 'CssSyntaxError') return found;
    throw error;
  }
  sheet.walkAtRules(/^(?:import|reference|plugin|config)$/i, ({ params, source }) => {
    const [, double, single, bare] = OPERAND.exec(params) ?? [];
    const specifier = double ?? single ?? bare?.trim();
    if (specifier) found.push({ specifier, line: source.start.line });
  });
  return found;
}

const offered = (target) => typeof target === 'string' || (target !== null && typeof target === 'object' && Object.values(target).some(offered));

/** Whether `exports` offers `subpath` ('.' or './x'): the exact key, else the pattern with the longest text before its `*`, as Node picks it. */
function isEntry(exports, subpath) {
  if (exports === undefined) return true;
  const keys = typeof exports === 'object' && exports !== null && Object.keys(exports).some((key) => key.startsWith('.')) ? exports : { '.': exports };
  if (Object.hasOwn(keys, subpath) && !subpath.includes('*')) return offered(keys[subpath]);
  const [pattern] = Object.keys(keys).filter((key) => {
    const [before, after] = key.split('*');
    return after !== undefined && subpath.length >= key.length && subpath.startsWith(before) && subpath.endsWith(after);
  }).sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length);
  return pattern !== undefined && offered(keys[pattern]);
}

/** Whether `path` names a file the way Vite looks it up: as written, with an extension added, or as a folder index. */
const isFile = (path) => ['', '/index'].some((index) => ['', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json', '.css']
  .some((extension) => statSync(path + index + extension, { throwIfNoEntry: false })?.isFile()));

function filePath(url) {
  try { return fileURLToPath(url); } catch { return undefined; }
}

/** Why `specifier` may not be imported from `file`, or undefined. */
function refusal(root, file, specifier) {
  const target = specifier.replace(/(?<=.)[?#].*$/, '');
  const entry = /^(@ap\/[^/]+)(\/.*)?$/.exec(target);
  if (entry) {
    const manifest = join(root, 'node_modules', entry[1], 'package.json');
    if (!existsSync(manifest) || isEntry(JSON.parse(readFileSync(manifest, 'utf8')).exports, `.${entry[2] ?? ''}`)) return undefined;
    return `is not an entry of ${entry[1]} (see "exports" in its package.json)`;
  }
  let path;
  if (/^file:/i.test(target)) path = filePath(target);
  else if (/^([a-z][a-z\d+.-]+:|\/\/)/i.test(target)) return undefined; // Another scheme or host; a Windows drive is one letter.
  // To Vite a leading slash is the project root or public/, and a path of the machine only when neither has the file.
  else if (isAbsolute(target)) path = isFile(target) && ![root, join(root, 'public')].some((base) => isFile(join(base, target))) ? target : join(root, target);
  // A style sheet's bare path is tried beside the sheet first.
  else if (/^\.\.?(\/|$)/.test(target) || file.endsWith('.css')) path = resolve(dirname(file), target);
  if (path === undefined) return undefined;
  const steps = relative(root, path).split(sep);
  if (steps.includes('node_modules')) return 'reaches into node_modules; import the package entry instead';
  return steps[0] === '..' || isAbsolute(relative(root, path)) ? 'leaves the project' : undefined;
}

export function importFailures(root) {
  const postcss = loadPostcss(root);
  return sourceFiles(root, 'public').flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return (file.endsWith('.css') ? styleImports(postcss, text) : scriptImports(file, text)).flatMap(({ specifier, pos, line = text.slice(0, pos).split('\n').length }) => {
      const reason = refusal(root, file, specifier);
      return reason ? [`${relative(root, file).split(sep).join('/')}:${line}: "${specifier}" ${reason}`] : [];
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
