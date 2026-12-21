#!/usr/bin/env node
// Counts test declaration sites and table rows (TypeScript AST), optional collected cases
// (runner JSON reports) and optional wall seconds per package, and emits a Markdown CI summary.
//
// On pull_request events (--check), counts the base commit from git objects (no checkout, no install)
// and head with this same counter, failing any package whose declarations or table rows grew unless
// the live PR body carries a same-line reason outside HTML comments:
//   Test-Budget-Raise: <package-dir>: <reason>
// Lowering is automatic because the next base commit is lower. No stored budget file is used.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, matchesGlob, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript';

import { git, read, requireThat } from './test-proof-tree.mjs';

export const TEST_FILE_PATTERN = /\.(test|spec)\.[cm]?[jt]sx?$/;

const FRAMEWORK_MODULES = new Set(['vitest', 'node:test', '@playwright/test']);
const RUN_GLOBALS = new Set(['it', 'test']);
const NON_TEST_TAIL = new Set([
  'beforeEach', 'afterEach', 'beforeAll', 'afterAll',
  'setTimeout', 'slow', 'info', 'fixme', 'configure',
]);
const ALLOWED_TAIL = new Set(['skip', 'only', 'todo', 'fails', 'concurrent', 'sequential', 'skipIf', 'runIf']);
const EXCLUDED_CHAIN = new Set(['describe', 'step', 'use', 'extend']);
const CI_CONFIG_FILES = [
  '.github/workflows/ci.yml',
  'ops/platform-api/scripts/ci/gate.sh',
  'ops/platform-api/paths.sh',
  'package.json',
];
const MAX_SUMMARY_UNRESOLVED = 50;
const RELATIVE_EXTS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];

function scriptKindFor(filePath) {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function parseSource(filePath, source) {
  return ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
}

function unwrapExpr(node) {
  let cur = node;
  while (cur) {
    if (ts.isParenthesizedExpression(cur)
      || ts.isAsExpression(cur)
      || ts.isSatisfiesExpression(cur)
      || ts.isNonNullExpression(cur)
      || ts.isTypeAssertionExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    if (ts.isCallExpression(cur)
      && ts.isPropertyAccessExpression(cur.expression)
      && ts.isIdentifier(cur.expression.expression)
      && cur.expression.expression.text === 'Object'
      && cur.expression.name.text === 'freeze'
      && cur.arguments.length === 1) {
      cur = cur.arguments[0];
      continue;
    }
    break;
  }
  return cur;
}

function rootChain(expr) {
  const chain = [];
  let node = expr;
  for (;;) {
    if (ts.isIdentifier(node)) { chain.unshift(node.text); break; }
    if (ts.isPropertyAccessExpression(node)) { chain.unshift(node.name.text); node = node.expression; continue; }
    if (ts.isCallExpression(node)) { chain.unshift('()'); node = node.expression; continue; }
    if (ts.isTaggedTemplateExpression(node)) { chain.unshift('``'); node = node.tag; continue; }
    return null;
  }
  return chain;
}

function titleOf(arg, sf) {
  if (!arg) return '';
  if (ts.isStringLiteralLike(arg)) return arg.text;
  return arg.getText(sf).slice(0, 200);
}

function countTaggedTemplateRows(template) {
  let raw;
  if (ts.isNoSubstitutionTemplateLiteral(template)) {
    raw = template.text;
  } else if (ts.isTemplateExpression(template)) {
    raw = template.head.text;
    for (const span of template.templateSpans) {
      raw += ' __EXPR__ ' + span.literal.text;
    }
  } else {
    return null;
  }
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return Math.max(0, lines.length - 1);
}

function resolveRowCount(expr, constArrays) {
  if (!expr) return null;
  const node = unwrapExpr(expr);
  if (ts.isArrayLiteralExpression(node)) {
    let total = 0;
    for (const elem of node.elements) {
      if (ts.isSpreadElement(elem)) {
        const sub = resolveRowCount(elem.expression, constArrays);
        if (sub === null) return null;
        total += sub;
      } else {
        total += 1;
      }
    }
    return total;
  }
  if (ts.isIdentifier(node) && constArrays.has(node.text)) {
    return constArrays.get(node.text);
  }
  return null;
}

function bindPatternNames(nameNode, target) {
  if (ts.isIdentifier(nameNode)) {
    target.push(nameNode.text);
  } else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) bindPatternNames(el.name, target);
    }
  }
}

function lookupBinding(name, bindings) {
  if (bindings.has(name)) return bindings.get(name);
  if (RUN_GLOBALS.has(name)) return { kind: 'runner', source: 'global' };
  return null;
}

function resolveRunnerChain(chain, bindings, { subtestOnly = false } = {}) {
  if (!chain || chain.length === 0) return null;
  const first = lookupBinding(chain[0], bindings);
  if (!first || first.kind === 'shadowed') return null;

  if (first.kind === 'context') {
    if (chain.length >= 2 && chain[1] === 'test') {
      return { kind: 'context-test', source: first.source, rest: chain.slice(2), root: chain[0] };
    }
    return null;
  }
  if (subtestOnly) return null;

  if (first.kind === 'namespace') {
    if (chain.length >= 2 && RUN_GLOBALS.has(chain[1])) {
      return { kind: 'runner', source: first.source, rest: chain.slice(2), root: `${chain[0]}.${chain[1]}` };
    }
    return null;
  }
  if (first.kind === 'table') {
    return { kind: 'table', source: first.source, rows: first.rows, mod: first.mod, rest: chain.slice(1), root: chain[0] };
  }
  if (first.kind === 'runner') {
    return { kind: 'runner', source: first.source, rest: chain.slice(1), root: chain[0] };
  }
  return null;
}

function isCallToRequire(expr) {
  return ts.isCallExpression(expr)
    && ts.isIdentifier(expr.expression)
    && expr.expression.text === 'require'
    && expr.arguments.length === 1
    && ts.isStringLiteralLike(expr.arguments[0]);
}

function isExtendCall(expr, bindings) {
  if (!ts.isCallExpression(expr) || !ts.isPropertyAccessExpression(expr.expression)) return null;
  if (expr.expression.name.text !== 'extend') return null;
  const baseChain = rootChain(expr.expression.expression);
  const resolved = resolveRunnerChain(baseChain, bindings);
  if (!resolved || resolved.kind !== 'runner' || resolved.rest.length !== 0) return null;
  return resolved.source;
}

function isMergeTestsCall(expr, bindings) {
  if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression)) return null;
  const fnBinding = bindings.get(expr.expression.text);
  if (!fnBinding || fnBinding.kind !== 'mergeTests') return null;
  for (const arg of expr.arguments) {
    if (ts.isIdentifier(arg)) {
      const b = lookupBinding(arg.text, bindings);
      if (b && b.kind === 'runner') return '@playwright/test';
    }
  }
  return null;
}

function extractTableInit(expr, bindings, constArrays) {
  let tableExpr = null;
  let calleeExpr = null;
  if (ts.isCallExpression(expr)) {
    calleeExpr = expr.expression;
    tableExpr = expr.arguments[0] ?? null;
  } else if (ts.isTaggedTemplateExpression(expr)) {
    calleeExpr = expr.tag;
  } else {
    return null;
  }
  const chain = rootChain(calleeExpr);
  const resolved = resolveRunnerChain(chain, bindings);
  if (!resolved || resolved.kind !== 'runner') return null;
  const rest = resolved.rest;
  const last = rest[rest.length - 1];
  if (last !== 'each' && last !== 'for') return null;
  if (rest.some((part) => EXCLUDED_CHAIN.has(part))) return null;
  const rows = ts.isTaggedTemplateExpression(expr)
    ? countTaggedTemplateRows(expr.template)
    : resolveRowCount(tableExpr, constArrays);
  return { kind: 'table', source: resolved.source, rows, mod: rest.filter((p) => p !== '()' && p !== '``') };
}

function resolveImportSource(specifier, origName, localName, resolveRunnerImport) {
  if (FRAMEWORK_MODULES.has(specifier)) {
    if (origName === 'it' || origName === 'test') return { kind: 'runner', source: specifier };
    if (origName === 'default' && specifier === 'node:test') return { kind: 'runner', source: 'node:test' };
    if (origName === 'mergeTests' && specifier === '@playwright/test') return { kind: 'mergeTests' };
    return { kind: 'shadowed' };
  }
  if (resolveRunnerImport
    && (specifier.startsWith('./') || specifier.startsWith('../'))
    && (RUN_GLOBALS.has(origName) || RUN_GLOBALS.has(localName))) {
    const fw = resolveRunnerImport(specifier, origName);
    if (fw) return { kind: 'runner', source: fw };
  }
  return { kind: 'shadowed' };
}

function registerImport(node, bindings, resolveRunnerImport) {
  if (!ts.isStringLiteral(node.moduleSpecifier) || !node.importClause) return;
  if (node.importClause.isTypeOnly) return;
  const spec = node.moduleSpecifier.text;
  if (node.importClause.name) {
    const local = node.importClause.name.text;
    bindings.set(local, resolveImportSource(spec, 'default', local, resolveRunnerImport));
  }
  const named = node.importClause.namedBindings;
  if (!named) return;
  if (ts.isNamespaceImport(named)) {
    bindings.set(
      named.name.text,
      FRAMEWORK_MODULES.has(spec) ? { kind: 'namespace', source: spec } : { kind: 'shadowed' },
    );
  } else if (ts.isNamedImports(named)) {
    for (const el of named.elements) {
      if (el.isTypeOnly) continue;
      const orig = el.propertyName ? el.propertyName.text : el.name.text;
      const local = el.name.text;
      bindings.set(local, resolveImportSource(spec, orig, local, resolveRunnerImport));
    }
  }
}

function precollectConstArrays(statements, constArrays) {
  // Collect const array literals in statement order within a block so forward references also resolve.
  const decls = [];
  for (const stmt of statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    if (!(stmt.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) {
        decls.push([decl.name.text, decl.initializer]);
        if (!constArrays.has(decl.name.text)) constArrays.set(decl.name.text, null);
      }
    }
  }
  let changed = true;
  for (let pass = 0; pass < 4 && changed; pass += 1) {
    changed = false;
    for (const [name, init] of decls) {
      const value = resolveRowCount(init, constArrays);
      if (value !== null && constArrays.get(name) !== value) {
        constArrays.set(name, value);
        changed = true;
      }
    }
  }
}

/** Extracts test declaration sites and table row counts from a single file using the TypeScript AST. */
export function findDeclarationSites(filePath, source, options = {}) {
  const { resolveRunnerImport } = options;
  const sf = parseSource(filePath, source);
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const sites = [];
  const unresolvedTables = [];
  let tableSites = 0;
  let literalRows = 0;
  let tableRows = 0;

  function recordTable(rows, line, title) {
    tableSites += 1;
    if (rows === null) {
      tableRows += 1;
      unresolvedTables.push({ file: filePath, line, title });
    } else {
      literalRows += rows;
      tableRows += rows;
    }
  }

  function registerVarDecl(decl, isConst, bindings, constArrays) {
    const init = decl.initializer;
    if (init && isCallToRequire(init)) {
      const spec = init.arguments[0].text;
      if (ts.isIdentifier(decl.name)) {
        bindings.set(decl.name.text, resolveImportSource(spec, 'default', decl.name.text, resolveRunnerImport));
        return;
      }
      if (ts.isObjectBindingPattern(decl.name)) {
        for (const el of decl.name.elements) {
          if (ts.isIdentifier(el.name)) {
            const orig = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
            bindings.set(el.name.text, resolveImportSource(spec, orig, el.name.text, resolveRunnerImport));
          }
        }
        return;
      }
    }
    if (ts.isIdentifier(decl.name) && init && isConst) {
      const unwrapped = unwrapExpr(init);
      const extended = isExtendCall(unwrapped, bindings);
      if (extended) {
        bindings.set(decl.name.text, { kind: 'runner', source: extended });
        return;
      }
      const merged = isMergeTestsCall(unwrapped, bindings);
      if (merged) {
        bindings.set(decl.name.text, { kind: 'runner', source: merged });
        return;
      }
      const table = extractTableInit(unwrapped, bindings, constArrays);
      if (table) {
        bindings.set(decl.name.text, table);
        return;
      }
    }
    const names = [];
    bindPatternNames(decl.name, names);
    for (const name of names) {
      bindings.set(name, { kind: 'shadowed' });
    }
  }

  function withFunctionParams(node, bindings, constArrays, contextParamName = null, contextSource = null) {
    const nextBindings = new Map(bindings);
    const nextArrays = new Map(constArrays);
    node.parameters.forEach((param, idx) => {
      if (idx === 0 && contextParamName && ts.isIdentifier(param.name) && param.name.text === contextParamName) {
        nextBindings.set(contextParamName, { kind: 'context', source: contextSource });
        return;
      }
      const names = [];
      bindPatternNames(param.name, names);
      for (const name of names) {
        nextBindings.set(name, { kind: 'shadowed' });
        nextArrays.delete(name);
      }
    });
    return { nextBindings, nextArrays };
  }

  function visitStatements(statements, bindings, constArrays, subtestOnly) {
    const nextBindings = new Map(bindings);
    const nextArrays = new Map(constArrays);
    for (const stmt of statements) {
      if (ts.isImportDeclaration(stmt)) registerImport(stmt, nextBindings, resolveRunnerImport);
      else if (ts.isFunctionDeclaration(stmt) && stmt.name) nextBindings.set(stmt.name.text, { kind: 'shadowed' });
      else if (ts.isClassDeclaration(stmt) && stmt.name) nextBindings.set(stmt.name.text, { kind: 'shadowed' });
    }
    precollectConstArrays(statements, nextArrays);
    for (const stmt of statements) {
      if (ts.isVariableStatement(stmt)) {
        const isConst = Boolean(stmt.declarationList.flags & ts.NodeFlags.Const);
        for (const decl of stmt.declarationList.declarations) {
          registerVarDecl(decl, isConst, nextBindings, nextArrays);
          if (decl.initializer) visit(decl.initializer, nextBindings, nextArrays, subtestOnly);
        }
        continue;
      }
      visit(stmt, nextBindings, nextArrays, subtestOnly);
    }
  }

  function visit(node, bindings, constArrays, subtestOnly) {
    if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
      visitStatements(node.statements, bindings, constArrays, subtestOnly);
      return;
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      const { nextBindings, nextArrays } = withFunctionParams(node, bindings, constArrays);
      if (node.body) visit(node.body, nextBindings, nextArrays, subtestOnly);
      return;
    }
    if (ts.isCallExpression(node)) {
      const chain = rootChain(node.expression);
      const resolved = resolveRunnerChain(chain, bindings, { subtestOnly });
      if (resolved) {
        const rest = resolved.rest;
        if (rest.length > 0 && rest[0] === 'describe') {
          ts.forEachChild(node, (child) => visit(child, bindings, constArrays, subtestOnly));
          return;
        }
        const last = rest[rest.length - 1];
        const excluded = rest.some((part) => EXCLUDED_CHAIN.has(part)) || (last && NON_TEST_TAIL.has(last));
        const isSavedTable = resolved.kind === 'table' && rest.length === 0;
        const isEachOuter = isSavedTable || rest.includes('each') || rest.includes('for');
        const isInnerEach = !isSavedTable && isEachOuter && (last === 'each' || last === 'for');
        const validTail = isSavedTable || rest.length === 0 || last === '()' || last === '``' || ALLOWED_TAIL.has(last);
        const fn = node.arguments.find((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
        if (!excluded && !isInnerEach && (fn || node.arguments.length >= 1) && validTail) {
          const line = lineOf(node.getStart(sf));
          const title = titleOf(node.arguments[0], sf);
          let rows = null;
          if (isSavedTable) {
            rows = resolved.rows;
          } else if (isEachOuter) {
            if (ts.isCallExpression(node.expression)) {
              rows = resolveRowCount(node.expression.arguments[0], constArrays);
            } else if (ts.isTaggedTemplateExpression(node.expression)) {
              rows = countTaggedTemplateRows(node.expression.template);
            }
          }
          if (isEachOuter) recordTable(rows, line, title);
          sites.push({
            line,
            end: lineOf(node.getEnd()),
            title,
            each: isEachOuter,
            rows,
            mod: isSavedTable ? resolved.mod : rest.filter((part) => part !== '()' && part !== '``'),
          });
          if (fn && (resolved.source === 'node:test' || resolved.kind === 'context-test')) {
            const firstParam = fn.parameters[0];
            const ctxName = firstParam && ts.isIdentifier(firstParam.name) ? firstParam.name.text : null;
            const { nextBindings, nextArrays } = withFunctionParams(fn, bindings, constArrays, ctxName, 'node:test');
            visit(fn.body, nextBindings, nextArrays, true);
          }
          return;
        }
      }
      if (chain && (chain[0] === 'describe' && !bindings.has('describe'))) {
        ts.forEachChild(node, (child) => visit(child, bindings, constArrays, subtestOnly));
        return;
      }
    }
    ts.forEachChild(node, (child) => visit(child, bindings, constArrays, subtestOnly));
  }

  visit(sf, new Map(), new Map(), false);
  return {
    sites,
    lines: source.split('\n').length,
    tableSites,
    literalRows,
    tableRows,
    unresolvedTables,
  };
}

/** Extracts file/glob patterns named in CI `node --test` invocations. */
function extractCiNamedTests(readOptional) {
  const ciYml = readOptional('.github/workflows/ci.yml') ?? '';
  const gateSh = readOptional('ops/platform-api/scripts/ci/gate.sh') ?? '';
  const pathsSh = readOptional('ops/platform-api/paths.sh') ?? '';
  const pkgJson = readOptional('package.json');
  const featureOps = /^FEATURE_OPS=(\S+)$/m.exec(pathsSh)?.[1] ?? '';
  const uncomment = (text) => text.replace(/^\s*#.*$/gm, '');
  const direct = [ciYml, featureOps ? gateSh.replaceAll('$FEATURE_OPS', featureOps) : gateSh].map(uncomment).join('\n');

  const lines = [direct];
  if (pkgJson) {
    try {
      const scripts = JSON.parse(pkgJson).scripts ?? {};
      for (const [name, cmd] of Object.entries(scripts)) {
        const re = new RegExp(`\\bpnpm (?:run )?${name.replace(/[.:]/g, '\\$&')}(?![\\w:-])`);
        if (re.test(direct) && typeof cmd === 'string') lines.push(cmd);
      }
    } catch {
      // Ignore malformed package.json during CI list discovery.
    }
  }

  const patterns = new Set();
  for (const line of lines.join('\n').split(/\r?\n/)) {
    const match = /\bnode\s+--test\s+(.+)$/.exec(line);
    if (!match) continue;
    const argsText = match[1].replace(/[;&|].*$/, '').trim();
    for (const raw of argsText.split(/\s+/)) {
      const token = raw.replace(/^['"]|['"]$/g, '');
      if (!token || token.startsWith('-') || token.includes('$')) continue;
      patterns.add(token);
    }
  }
  return [...patterns];
}

function selectTestFiles(allFiles, readOptional) {
  const ciPatterns = extractCiNamedTests(readOptional);
  const selected = new Set();
  for (const file of allFiles) {
    if (TEST_FILE_PATTERN.test(file)) {
      selected.add(file);
      continue;
    }
    if (ciPatterns.some((pattern) => file === pattern || matchesGlob(file, pattern))) {
      selected.add(file);
    }
  }
  return [...selected].sort();
}

function packageDirFromSet(packageJsonDirs, file) {
  let dir = posix.dirname(file);
  while (dir !== '.' && !packageJsonDirs.has(dir)) {
    const parent = posix.dirname(dir);
    if (parent === dir) return '.';
    dir = parent;
  }
  return dir;
}

function resolveRelativePath(fileSet, importer, specifier) {
  const base = posix.normalize(posix.join(posix.dirname(importer), specifier));
  if (fileSet.has(base)) return base;
  const stem = base.replace(/\.[cm]?[jt]sx?$/, '');
  for (const ext of RELATIVE_EXTS) {
    const candidate = stem + ext;
    if (fileSet.has(candidate)) return candidate;
  }
  for (const ext of RELATIVE_EXTS) {
    const candidate = base + ext;
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function createRunnerExportResolver(fileSet, readText) {
  const cache = new Map();

  function resolvesExport(file, exportedName, seen) {
    const key = `${file}#${exportedName}`;
    if (cache.has(key)) return cache.get(key);
    if (seen.has(key)) return null;
    seen.add(key);

    const text = readText(file);
    if (text === null) {
      cache.set(key, null);
      return null;
    }
    const sf = parseSource(file, text);
    const localImports = new Map();
    const localMergeTests = new Set();
    let result = null;

    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.importClause && !stmt.importClause.isTypeOnly) {
        const spec = stmt.moduleSpecifier.text;
        const clause = stmt.importClause;
        if (clause.name) localImports.set(clause.name.text, { spec, orig: 'default' });
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue;
            const orig = el.propertyName ? el.propertyName.text : el.name.text;
            localImports.set(el.name.text, { spec, orig });
            if (spec === '@playwright/test' && orig === 'mergeTests') localMergeTests.add(el.name.text);
          }
        }
      }
    }

    function resolveLocal(name) {
      const imp = localImports.get(name);
      if (!imp) return null;
      if (FRAMEWORK_MODULES.has(imp.spec)) {
        if (imp.orig === 'it' || imp.orig === 'test' || (imp.orig === 'default' && imp.spec === 'node:test')) {
          return imp.spec;
        }
        return null;
      }
      if (imp.spec.startsWith('./') || imp.spec.startsWith('../')) {
        const target = resolveRelativePath(fileSet, file, imp.spec);
        if (target) return resolvesExport(target, imp.orig, seen);
      }
      return null;
    }

    for (const stmt of sf.statements) {
      if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            if (el.name.text !== exportedName) continue;
            const orig = el.propertyName ? el.propertyName.text : el.name.text;
            if (FRAMEWORK_MODULES.has(spec) && (orig === 'it' || orig === 'test')) {
              result = spec;
            } else if (spec.startsWith('./') || spec.startsWith('../')) {
              const target = resolveRelativePath(fileSet, file, spec);
              if (target) result = resolvesExport(target, orig, seen);
            }
          }
        }
      } else if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (el.name.text !== exportedName) continue;
          const local = el.propertyName ? el.propertyName.text : el.name.text;
          result = resolveLocal(local);
        }
      } else if (ts.isVariableStatement(stmt) && stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        for (const decl of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name) || decl.name.text !== exportedName || !decl.initializer) continue;
          const init = unwrapExpr(decl.initializer);
          if (ts.isIdentifier(init)) {
            result = resolveLocal(init.text);
          } else if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'extend') {
            if (ts.isIdentifier(init.expression.expression)) result = resolveLocal(init.expression.expression.text);
          } else if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && localMergeTests.has(init.expression.text)) {
            for (const arg of init.arguments) {
              if (ts.isIdentifier(arg) && resolveLocal(arg.text)) {
                result = '@playwright/test';
                break;
              }
            }
          }
        }
      }
      if (result) break;
    }

    cache.set(key, result);
    return result;
  }

  return (importer) => (specifier, origName) => {
    const target = resolveRelativePath(fileSet, importer, specifier);
    if (!target) return null;
    return resolvesExport(target, origName, new Set());
  };
}

function readTreeBlobs(root, ref) {
  requireThat(typeof ref === 'string' && ref.trim() !== '', 'Cannot read commit: missing commit ref');
  const trimmed = ref.trim();
  requireThat(!trimmed.startsWith('-'), `Cannot read base commit: invalid ref "${trimmed}"`);
  try {
    git(root, 'cat-file', '-e', `${trimmed}^{commit}`);
  } catch (error) {
    throw new Error(`Cannot read base commit "${trimmed}": ${error.stderr?.toString().trim() || error.message}`);
  }

  const rawTree = execFileSync('git', ['--no-optional-locks', 'ls-tree', '-r', '-z', trimmed], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString('utf8');

  const pathToSha = new Map();
  for (const entry of rawTree.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const meta = entry.slice(0, tab).split(' ');
    if (meta[1] !== 'blob') continue;
    pathToSha.set(entry.slice(tab + 1), meta[2]);
  }

  const blobCache = new Map();
  function fetchBatch(paths) {
    const shas = [...new Set(paths.map((p) => pathToSha.get(p)).filter((sha) => sha && !blobCache.has(sha)))];
    if (shas.length === 0) return;
    const out = execFileSync('git', ['--no-optional-locks', 'cat-file', '--batch'], {
      cwd: root,
      input: Buffer.from(shas.join('\n') + '\n', 'utf8'),
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let offset = 0;
    for (const expectedSha of shas) {
      const nl = out.indexOf(0x0a, offset);
      requireThat(nl >= 0, `Truncated git cat-file --batch output for ${expectedSha}`);
      const header = out.subarray(offset, nl).toString('utf8');
      offset = nl + 1;
      const [sha, type, sizeStr] = header.split(' ');
      requireThat(type === 'blob', `Expected blob for ${expectedSha} in ${trimmed}, got: ${header}`);
      const size = Number(sizeStr);
      requireThat(Number.isInteger(size) && size >= 0 && offset + size < out.length, `Invalid blob size for ${expectedSha}: ${header}`);
      blobCache.set(sha, out.subarray(offset, offset + size).toString('utf8'));
      offset += size + 1;
    }
  }

  return {
    allFiles: [...pathToSha.keys()],
    fileSet: new Set(pathToSha.keys()),
    prefetch: fetchBatch,
    readOptional(path) {
      const sha = pathToSha.get(path);
      if (!sha) return null;
      if (!blobCache.has(sha)) fetchBatch([path]);
      return blobCache.get(sha) ?? null;
    },
  };
}

function loadReports(root, reportSpecs) {
  const casesByPkg = new Map();
  for (const spec of reportSpecs ?? []) {
    const eq = spec.indexOf('=');
    const explicitPkg = eq > 0 && !existsSync(resolve(spec)) ? spec.slice(0, eq) : null;
    const reportPath = resolve(explicitPkg ? spec.slice(eq + 1) : spec);
    const data = JSON.parse(read(reportPath));
    requireThat(Array.isArray(data.testResults), `Invalid runner JSON report: ${reportPath}`);
    for (const entry of data.testResults) {
      const count = Array.isArray(entry.assertionResults) ? entry.assertionResults.length : 0;
      let pkg = explicitPkg;
      if (!pkg) {
        const rel = isAbsolute(entry.name) ? relative(root, entry.name) : entry.name;
        pkg = findPackageDirFs(root, rel);
      }
      casesByPkg.set(pkg, (casesByPkg.get(pkg) ?? 0) + count);
    }
  }
  return casesByPkg;
}

function findPackageDirFs(root, file) {
  let dir = dirname(file);
  while (dir !== '.' && !existsSync(join(root, dir, 'package.json'))) dir = dirname(dir);
  return dir;
}

function loadTimings(timingsPath, timingEntries) {
  const wallByPkg = new Map();
  if (timingsPath) {
    const raw = JSON.parse(read(resolve(timingsPath)));
    for (const [pkg, seconds] of Object.entries(raw)) {
      requireThat(typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0, `Invalid timing for ${pkg}: ${seconds}`);
      wallByPkg.set(pkg, seconds);
    }
  }
  for (const entry of timingEntries ?? []) {
    const eq = entry.indexOf('=');
    requireThat(eq > 0, `Invalid --timing value (expected <pkg>=<seconds>): ${entry}`);
    const pkg = entry.slice(0, eq);
    const seconds = Number(entry.slice(eq + 1));
    requireThat(Number.isFinite(seconds) && seconds >= 0, `Invalid timing seconds for ${pkg}: ${entry.slice(eq + 1)}`);
    wallByPkg.set(pkg, seconds);
  }
  return wallByPkg;
}

function aggregateCounts(testFiles, readOptional, packageJsonDirs, resolveRunner, casesByPkg, wallByPkg) {
  const map = new Map();
  for (const file of testFiles) {
    const text = readOptional(file);
    if (text === null) continue;
    const info = findDeclarationSites(file, text, { resolveRunnerImport: resolveRunner(file) });
    const pkg = packageDirFromSet(packageJsonDirs, file);
    const row = map.get(pkg) ?? {
      files: 0,
      declarations: 0,
      tableSites: 0,
      literalRows: 0,
      tableRows: 0,
      unresolvedTables: [],
      cases: null,
      wallSeconds: null,
    };
    row.files += 1;
    row.declarations += info.sites.length;
    row.tableSites += info.tableSites;
    row.literalRows += info.literalRows;
    row.tableRows += info.tableRows;
    if (info.unresolvedTables.length > 0) row.unresolvedTables.push(...info.unresolvedTables);
    map.set(pkg, row);
  }

  for (const [pkg, cases] of casesByPkg) {
    if (map.has(pkg)) map.get(pkg).cases = cases;
  }
  for (const [pkg, seconds] of wallByPkg) {
    if (map.has(pkg)) map.get(pkg).wallSeconds = seconds;
  }

  const packages = Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
  let totalFiles = 0;
  let totalDeclarations = 0;
  let totalTables = 0;
  let totalLiteralRows = 0;
  let totalTableRows = 0;
  let totalCases = 0;
  let anyCases = false;
  let totalWall = 0;
  let anyWall = false;
  const unresolvedTables = [];
  for (const row of Object.values(packages)) {
    totalFiles += row.files;
    totalDeclarations += row.declarations;
    totalTables += row.tableSites;
    totalLiteralRows += row.literalRows;
    totalTableRows += row.tableRows;
    unresolvedTables.push(...row.unresolvedTables);
    if (row.cases !== null) { totalCases += row.cases; anyCases = true; }
    if (row.wallSeconds !== null) { totalWall += row.wallSeconds; anyWall = true; }
  }

  return {
    packages,
    total: {
      files: totalFiles,
      declarations: totalDeclarations,
      tableSites: totalTables,
      literalRows: totalLiteralRows,
      tableRows: totalTableRows,
      unresolvedTables: unresolvedTables.length,
      cases: anyCases ? totalCases : null,
      wallSeconds: anyWall ? Number(totalWall.toFixed(2)) : null,
    },
    unresolvedTables,
  };
}

/** Counts declarations and table rows from git objects at `ref` (single ls-tree + cat-file --batch). */
export function countRef(root, ref, { reports, timingsPath, timingEntries } = {}) {
  const tree = readTreeBlobs(root, ref);
  tree.prefetch(CI_CONFIG_FILES.filter((f) => tree.fileSet.has(f)));
  const testFiles = selectTestFiles(tree.allFiles, tree.readOptional);
  tree.prefetch(testFiles);
  const packageJsonDirs = new Set(
    tree.allFiles.filter((f) => f === 'package.json' || f.endsWith('/package.json')).map((f) => posix.dirname(f)),
  );
  const resolveRunner = createRunnerExportResolver(tree.fileSet, tree.readOptional);
  return aggregateCounts(
    testFiles,
    tree.readOptional,
    packageJsonDirs,
    resolveRunner,
    loadReports(root, reports),
    loadTimings(timingsPath, timingEntries),
  );
}

/** Counts declarations and table rows from tracked working-tree files grouped by nearest package.json dir. */
export function countRepo(root, { files, reports, timingsPath, timingEntries } = {}) {
  const allFiles = git(root, 'ls-files', '-z').split('\0').filter(Boolean);
  const fileSet = new Set(allFiles);
  const readOptional = (rel) => {
    const full = join(root, rel);
    return existsSync(full) ? readFileSync(full, 'utf8') : null;
  };
  const testFiles = files ?? selectTestFiles(allFiles, readOptional);
  const packageJsonDirs = new Set(
    allFiles.filter((f) => f === 'package.json' || f.endsWith('/package.json')).map((f) => posix.dirname(f)),
  );
  const resolveRunner = createRunnerExportResolver(fileSet, readOptional);
  return aggregateCounts(
    testFiles,
    readOptional,
    packageJsonDirs,
    resolveRunner,
    loadReports(root, reports),
    loadTimings(timingsPath, timingEntries),
  );
}

const stripHtmlComments = (text) => (text ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');

export function parseBudgetRaises(prBody = '') {
  const raises = new Map();
  const pattern = /^[ \t]*(?:[-*][ \t]*)?Test-Budget-Raise:[ \t]*`?([^\s`:]+)`?[ \t]*[:—-][ \t]*(\S[^\r\n]*?)[ \t]*$/gim;
  for (const match of stripHtmlComments(prBody).matchAll(pattern)) {
    raises.set(match[1], match[2].trim());
  }
  return raises;
}

/** Compares head counts against base counts per package; either declaration or table-row growth needs a raise line. */
export function compareCounts(headCounts, baseCounts, { prBody = '' } = {}) {
  const raiseMap = parseBudgetRaises(prBody);
  const raises = [];
  const unjustified = [];
  const lowered = [];

  for (const [pkg, head] of Object.entries(headCounts.packages)) {
    const isNew = !Object.hasOwn(baseCounts.packages, pkg);
    const base = isNew ? { files: 0, declarations: 0, tableRows: 0 } : baseCounts.packages[pkg];
    const declGrew = head.declarations > base.declarations;
    const rowsGrew = head.tableRows > base.tableRows;
    if (declGrew || rowsGrew) {
      const entry = {
        pkg,
        isNew,
        declGrew,
        rowsGrew,
        baseDeclarations: base.declarations,
        declarations: head.declarations,
        baseRows: base.tableRows,
        tableRows: head.tableRows,
      };
      const reason = raiseMap.get(pkg);
      if (reason) raises.push({ ...entry, reason });
      else unjustified.push(entry);
    } else if (head.declarations < base.declarations || head.tableRows < base.tableRows) {
      lowered.push({
        pkg,
        baseDeclarations: base.declarations,
        declarations: head.declarations,
        baseRows: base.tableRows,
        tableRows: head.tableRows,
      });
    }
  }

  for (const [pkg, base] of Object.entries(baseCounts.packages)) {
    if (!Object.hasOwn(headCounts.packages, pkg) && (base.declarations > 0 || base.tableRows > 0)) {
      lowered.push({
        pkg,
        baseDeclarations: base.declarations,
        declarations: 0,
        baseRows: base.tableRows,
        tableRows: 0,
      });
    }
  }

  return {
    ok: unjustified.length === 0,
    raises,
    unjustified,
    lowered,
  };
}

async function fetchLivePrBody({ apiUrl, repo, prNumber, token }) {
  requireThat(repo && prNumber && token, 'GitHub API credentials unavailable (REPO, PR_NUMBER, GITHUB_TOKEN required for fork or live PR body check)');
  const base = (apiUrl || 'https://api.github.com').replace(/\/$/, '');
  const url = `${base}/repos/${repo}/pulls/${prNumber}`;
  let res;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch (error) {
    throw new Error(`GitHub API request failed while reading PR #${prNumber} body: ${error.message}`);
  }
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    throw new Error(`GitHub API returned HTTP ${res.status} while reading PR #${prNumber} body${detail ? `: ${detail}` : ''}`);
  }
  const data = await res.json();
  return typeof data?.body === 'string' ? data.body : '';
}

export function formatSummaryMarkdown(counts, comparison = null, { gating = true, apiError = null } = {}) {
  const lines = [
    '### Test count summary',
    '',
    comparison
      ? '| Package | Files | Declarations | Base Decl | Rows | Base Rows | Cases | Wall (s) | Status |'
      : '| Package | Files | Declarations | Rows | Cases | Wall (s) |',
    comparison
      ? '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |'
      : '| --- | ---: | ---: | ---: | ---: | ---: |',
  ];
  const unjustifiedSet = new Set(comparison?.unjustified.map((item) => item.pkg) ?? []);
  const raiseMap = new Map(comparison?.raises.map((item) => [item.pkg, item.reason]) ?? []);
  const loweredSet = new Set(comparison?.lowered.map((item) => item.pkg) ?? []);
  const baseByPkg = new Map();
  if (comparison) {
    for (const item of [...comparison.unjustified, ...comparison.raises, ...comparison.lowered]) {
      baseByPkg.set(item.pkg, item);
    }
  }

  for (const [pkg, row] of Object.entries(counts.packages)) {
    const casesText = row.cases === null ? '-' : String(row.cases);
    const wallText = row.wallSeconds === null ? '-' : row.wallSeconds.toFixed(2);
    if (!comparison) {
      lines.push(`| \`${pkg}\` | ${row.files} | ${row.declarations} | ${row.tableRows} | ${casesText} | ${wallText} |`);
      continue;
    }
    const baseInfo = baseByPkg.get(pkg);
    const baseDecl = baseInfo ? String(baseInfo.baseDeclarations) : String(row.declarations);
    const baseRows = baseInfo ? String(baseInfo.baseRows) : String(row.tableRows);
    let status = 'ok';
    if (unjustifiedSet.has(pkg)) status = apiError ? 'OVER (PR body unavailable)' : 'OVER (no reason)';
    else if (raiseMap.has(pkg)) status = `raised (${raiseMap.get(pkg)})`;
    else if (loweredSet.has(pkg)) status = 'lowered';
    lines.push(`| \`${pkg}\` | ${row.files} | ${row.declarations} | ${baseDecl} | ${row.tableRows} | ${baseRows} | ${casesText} | ${wallText} | ${status.replace(/\|/g, '\\|')} |`);
  }

  const totalCases = counts.total.cases === null ? '-' : String(counts.total.cases);
  const totalWall = counts.total.wallSeconds === null ? '-' : counts.total.wallSeconds.toFixed(2);
  if (!comparison) {
    lines.push(`| **Total** | **${counts.total.files}** | **${counts.total.declarations}** | **${counts.total.tableRows}** | **${totalCases}** | **${totalWall}** |`);
  } else {
    const totalStatus = comparison.ok ? 'pass' : (gating ? 'FAIL' : 'over (report only)');
    lines.push(`| **Total** | **${counts.total.files}** | **${counts.total.declarations}** | - | **${counts.total.tableRows}** | - | **${totalCases}** | **${totalWall}** | ${totalStatus} |`);
  }

  if (apiError) {
    lines.push('', `> PR body check failed: ${apiError}`);
  }

  const unresolved = counts.unresolvedTables ?? [];
  if (unresolved.length > 0) {
    lines.push('', `#### Unresolved tables (${unresolved.length}, counted as 1 row each)`);
    for (const item of unresolved.slice(0, MAX_SUMMARY_UNRESOLVED)) {
      lines.push(`- \`${item.file}:${item.line}\` — \`${item.title.replace(/`/g, "'")}\``);
    }
    if (unresolved.length > MAX_SUMMARY_UNRESOLVED) {
      lines.push(`- ... and ${unresolved.length - MAX_SUMMARY_UNRESOLVED} more`);
    }
  }

  return lines.join('\n') + '\n';
}

function formatGrowthDetail(item) {
  const parts = [];
  if (item.isNew) parts.push('new package');
  if (item.declGrew) parts.push(`declarations ${item.baseDeclarations} -> ${item.declarations}`);
  if (item.rowsGrew) parts.push(`rows ${item.baseRows} -> ${item.tableRows}`);
  return parts.join(', ');
}

async function main() {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' },
      ref: { type: 'string' },
      base: { type: 'string' },
      check: { type: 'boolean' },
      report: { type: 'string', multiple: true },
      timings: { type: 'string' },
      timing: { type: 'string', multiple: true },
      'pr-body': { type: 'string' },
      event: { type: 'string' },
      summary: { type: 'string' },
      json: { type: 'boolean' },
    },
  });

  const root = values.root ? resolve(values.root) : git(process.cwd(), 'rev-parse', '--show-toplevel');
  const ioOpts = { reports: values.report, timingsPath: values.timings, timingEntries: values.timing };
  const counts = values.ref ? countRef(root, values.ref, ioOpts) : countRepo(root, ioOpts);

  const eventName = values.event ?? process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? '';
  const isPrEvent = eventName === 'pull_request';
  const shouldCheck = Boolean(values.check) && (isPrEvent || !eventName);
  const baseSha = values.base !== undefined ? values.base : (process.env.BASE_SHA || undefined);

  let comparison = null;
  let apiError = null;
  if (shouldCheck) {
    requireThat(typeof baseSha === 'string' && baseSha.trim() !== '', 'Cannot read base commit: missing base commit SHA');
    const baseCounts = countRef(root, baseSha);
    comparison = compareCounts(counts, baseCounts);
    if (!comparison.ok) {
      let prBody = '';
      if (values['pr-body']) {
        prBody = read(resolve(values['pr-body']));
      } else {
        try {
          prBody = await fetchLivePrBody({
            apiUrl: process.env.GITHUB_API_URL,
            repo: process.env.REPO ?? process.env.GITHUB_REPOSITORY,
            prNumber: process.env.PR_NUMBER,
            token: process.env.GITHUB_TOKEN,
          });
        } catch (error) {
          apiError = error.message;
        }
      }
      if (prBody) {
        comparison = compareCounts(counts, baseCounts, { prBody });
      }
    }
  } else if (baseSha) {
    try {
      comparison = compareCounts(counts, countRef(root, baseSha));
    } catch {
      comparison = null;
    }
  }

  const markdown = formatSummaryMarkdown(counts, comparison, { gating: shouldCheck, apiError });
  const summaryTarget = values.summary ?? process.env.GITHUB_STEP_SUMMARY;
  if (summaryTarget) {
    appendFileSync(summaryTarget, markdown);
  }

  if (values.json) {
    console.log(JSON.stringify(comparison ? { ...counts, comparison, apiError } : counts, null, 2));
  } else {
    process.stdout.write(markdown);
  }

  if (shouldCheck && comparison && !comparison.ok) {
    if (apiError) console.error(`Could not read live PR body from GitHub API: ${apiError}`);
    for (const item of comparison.unjustified) {
      console.error(`OVER base: ${item.pkg} (${formatGrowthDetail(item)}) — add "Test-Budget-Raise: ${item.pkg}: <reason>" to the PR body`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
