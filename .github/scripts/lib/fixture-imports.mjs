import { globSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, posix } from 'node:path';

const scriptExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.cjs', '.cts'];
const imports = /^[\t ]*(?:import|export)\s+(?!type\b)(?:(?:[\w$*,\t \r\n]*\{[^}]*\}|[\w$*,\t ]+)\s+from\s*)?['"]([^'"\r\n]+)['"]/gm;
const lazyImports = /\bimport\s*\(\s*['"]([^'"\r\n]+)['"]\s*\)/g;
const cssImports = /@import\s+(?:url\(\s*)?['"]([^'"\r\n]+)['"]/g;
const htmlImports = /<(?:script|link)\b[^>]*\b(?:src|href)=['"]([^'"]+)['"]/g;
const matches = (source, pattern) => [...source.matchAll(pattern)].map((match) => match[1]);

function workspacePackages(repo) {
  const workspace = readFileSync(posix.join(repo, 'pnpm-workspace.yaml'), 'utf8');
  const packages = workspace.match(/^packages:\s*\n((?:[ \t]+-[ \t]+[^\n]+\n)+)/m)?.[1];
  if (!packages) throw new Error('Cannot read workspace package paths from pnpm-workspace.yaml');
  const patterns = packages.trim().split('\n').map((entry) => posix.join(entry.trim().slice(2), 'package.json'));
  return new Map(globSync(patterns, { cwd: repo }).map((path) => {
    const { name, exports } = JSON.parse(readFileSync(posix.join(repo, path), 'utf8'));
    return [name, { path, exports }];
  }));
}

function importsOf(file, source) {
  switch (extname(file)) {
    case '.html': return matches(source, htmlImports);
    case '.css': return matches(source.replace(/\/\*[\s\S]*?\*\//g, ''), cssImports);
    default: return [...matches(source, imports), ...matches(source, lazyImports)];
  }
}

function candidates(path) {
  const extension = extname(path);
  if (extension === '.js') return [path, path.slice(0, -3) + '.ts', path.slice(0, -3) + '.tsx'];
  return [path, ...scriptExtensions.map((ext) => path + ext), ...scriptExtensions.map((ext) => posix.join(path, 'index' + ext))];
}

/** Walk literal local imports, including barrel exports, without node_modules or a compiler in the static CI job. */
export function fixtureImportClosure(repo, entry) {
  const workspace = workspacePackages(repo);
  const visited = new Set();
  const isFile = (path) => statSync(posix.join(repo, path), { throwIfNoEntry: false })?.isFile();
  function visit(file) {
    if (visited.has(file)) return;
    visited.add(file);
    if (!['.css', '.html', ...scriptExtensions].includes(extname(file))) return;
    const source = readFileSync(posix.join(repo, file), 'utf8');
    for (const specifier of importsOf(file, source)) {
      const path = resolveImport(file, specifier);
      if (path) visit(path);
    }
  }
  function resolveImport(file, specifier) {
    const bare = /^(?<name>@[^/]+\/[^/]+|[^/]+)(?:\/(?<subpath>.+))?$/.exec(specifier)?.groups;
    const pkg = workspace.get(bare?.name);
    let path;
    if (specifier.startsWith('.')) path = posix.join(dirname(file), specifier);
    else if (specifier.startsWith('/')) path = posix.join('apps/platform-web', specifier);
    else if (pkg) {
      const target = pkg.exports?.[bare.subpath ? `./${bare.subpath}` : '.'];
      if (typeof target !== 'string' || !target.startsWith('./')) {
        throw new Error(`Unsupported or missing workspace export ${specifier} from ${file}`);
      }
      visited.add(pkg.path);
      path = posix.join(dirname(pkg.path), target);
    } else if (specifier.startsWith('@ap/')) throw new Error(`Unknown workspace import ${specifier} from ${file}`);
    else return undefined; // Third-party and built-in modules are outside the checkout.
    const found = candidates(path).find(isFile);
    if (!found) throw new Error(`Cannot resolve ${specifier} from ${file}`);
    return found;
  }
  visit(entry);
  return visited;
}
