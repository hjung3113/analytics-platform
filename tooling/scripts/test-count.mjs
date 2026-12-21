#!/usr/bin/env node
// Counts test declaration sites (TypeScript AST), optional collected cases
// (runner JSON reports) and optional wall seconds per package, and emits a Markdown CI summary.
//
// Every tracked JS/TS file is scanned (a text prefilter skips files that never spell an accepted
// runner name). The `files` column counts `.(test|spec).*` files plus any other file holding at least
// one declaration. Nothing is excluded by name or import.
//
// Which calls count is the grammar in ./AGENTS.md (`test-count.mjs`). No import or scope
// resolution is performed. A naming rule fails the CLI with `file:line` on every event when a
// binding or object property renamed from `it`/`test` does not match the pattern (and, for a
// binding, is called or exported). A `.skip`/`.fixme`/`.fail` call that is neither a registration
// nor an annotation fails the same way.
//
// On pull_request events (--check), counts the base commit from git objects (no checkout, no install)
// and head with this same counter, failing any package whose declarations grew unless
// the live PR body carries a same-line reason outside HTML comments:
//   Test-Budget-Raise: <package-dir>: <reason>
// On pull_request without an explicit --base, a two-parent merge commit uses HEAD^1 as its base.
// Lowering is automatic because the next base commit is lower. No stored budget file is used.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript';

import { git, read, requireThat } from './test-proof-tree.mjs';

export const TEST_FILE_PATTERN = /\.(test|spec)\.[cm]?[jt]sx?$/;

const JS_TS_PATTERN = /\.[cm]?[jt]sx?$/;
const FRAMEWORK_MODULES = new Set(['vitest', 'node:test', '@playwright/test']);
// A declaration site or naming-rule event always spells `it` or `test` as a word, or an accepted
// suffixed runner name (`itVerified`).
const DECLARATION_HINT_PATTERN = /(?<![\w$])(it|test)(?:[A-Z]\w*)?(?![\w$])/;
const RUNNER_NAME_PATTERN = /^(it|test)([A-Z]\w*)?$/;
const RUN_GLOBALS = new Set(['it', 'test']);
const PLAIN_MODIFIERS = new Set([
  'skip', 'only', 'fail', 'fails', 'fixme', 'todo', 'concurrent', 'sequential', 'shuffle',
]);
const ARG_MODIFIERS = new Set(['skipIf', 'runIf', 'each', 'for']);
const TEMPLATE_MODIFIERS = new Set(['each', 'for']);
const ALL_MODIFIERS = new Set([...PLAIN_MODIFIERS, ...ARG_MODIFIERS]);
// Grammar: modifiers under which a call of `it`/`test` is one site whatever its arguments.
const SITE_MODIFIERS = new Set(['only', 'todo', 'concurrent', 'sequential', 'fails', 'shuffle', ...ARG_MODIFIERS]);
// Grammar rule 3: both registration and runtime annotation.
const AMBIGUOUS_MODIFIERS = new Set(['skip', 'fixme', 'fail']);
const AMBIGUOUS_SPELLINGS = 'a registration <runner>.<mod>("title", () => {}) (title, then inline function) or <runner>.<mod>("title"); an annotation <runner>.<mod>(), <runner>.<mod>(() => {}) or <runner>.<mod>(condition, "reason")';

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
    break;
  }
  return cur;
}

function isFunctionBody(arg) {
  if (!arg) return false;
  const node = unwrapExpr(arg);
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function isStringOrTemplate(arg) {
  if (!arg) return false;
  const node = unwrapExpr(arg);
  return ts.isStringLiteralLike(node) || ts.isTemplateExpression(node);
}

/** Grammar literal: string, template, number, boolean, null, object, array. */
function isLiteralArg(arg) {
  if (!arg) return false;
  const node = unwrapExpr(arg);
  return ts.isStringLiteralLike(node)
    || ts.isTemplateExpression(node)
    || ts.isNumericLiteral(node)
    || node.kind === ts.SyntaxKind.BigIntLiteral
    || node.kind === ts.SyntaxKind.TrueKeyword
    || node.kind === ts.SyntaxKind.FalseKeyword
    || node.kind === ts.SyntaxKind.NullKeyword
    || ts.isObjectLiteralExpression(node)
    || ts.isArrayLiteralExpression(node);
}

/**
 * Places one runner-named call by the grammar in ./AGENTS.md.
 * Returns `'site'`, `'zero'`, or `'violation'`.
 */
function classifyRunnerCall(root, mods, args) {
  if (mods.some((m) => AMBIGUOUS_MODIFIERS.has(m))) {
    const [first, ...rest] = args;
    const registration = (args.length > 0 && !isFunctionBody(first) && rest.some(isFunctionBody))
      || (args.length === 1 && isStringOrTemplate(first));
    if (registration) return 'site';
    const annotation = args.length === 0
      || isFunctionBody(first)
      || (!isStringOrTemplate(first) && rest.every(isStringOrTemplate));
    return annotation ? 'zero' : 'violation';
  }
  // parseCallee passes registration modifiers only; hooks, `describe`, `step` never reach here.
  if (RUN_GLOBALS.has(root)) return 'site';
  const hasTitle = args.length > 0 && isStringOrTemplate(args[0]);
  return hasTitle && args.slice(1).some((arg) => !isLiteralArg(arg)) ? 'site' : 'zero';
}

/**
 * Grammar rule 4: `<identifier>.test(...)` with at least two arguments, a first argument that is not a
 * function, and either a later inline function, or a literal title and a later non-literal argument.
 */
function isSubtestCall(args) {
  const [first, ...rest] = args;
  if (rest.length === 0 || isFunctionBody(first)) return false;
  return rest.some(isFunctionBody) || (isStringOrTemplate(first) && rest.some((arg) => !isLiteralArg(arg)));
}

/** True for `it.each(rows)`, `it.skipIf(cond)`: the head of a modifier chain, which a following call completes. */
function isChainPartial(node) {
  const callee = unwrapExpr(node.expression);
  return ts.isPropertyAccessExpression(callee) && ARG_MODIFIERS.has(callee.name.text);
}

/** Arguments of the modifier partials of a callee chain (`it.each(rows)("t", fn)` → `rows`). */
function partialCallArguments(expr) {
  const out = [];
  let cur = unwrapExpr(expr);
  while (ts.isCallExpression(cur)) {
    out.push(...cur.arguments);
    cur = unwrapExpr(cur.expression);
  }
  return out;
}

function titleOf(arg, sf) {
  if (!arg) return '';
  if (ts.isStringLiteralLike(arg)) return arg.text;
  return arg.getText(sf).slice(0, 200);
}

function requireSpecifier(expr) {
  const node = unwrapExpr(expr);
  if (ts.isCallExpression(node)
    && ts.isIdentifier(node.expression)
    && node.expression.text === 'require'
    && node.arguments.length === 1
    && ts.isStringLiteralLike(node.arguments[0])) {
    return node.arguments[0].text;
  }
  return null;
}

/**
 * Walks a callee or binding expression backward through allowed runner modifiers.
 * Returns `{ root, mods, kind }` (`'runner' | 'subtest' | 'extend' | 'mergeTests'`), or `null`.
 */
function parseCallee(expr, namespaceImports, { allowExtendMerge = false, ctxNames = null } = {}) {
  const mods = [];
  let cur = unwrapExpr(expr);
  while (cur) {
    if (ts.isIdentifier(cur)) {
      return { root: cur.text, mods: mods.reverse(), kind: 'runner' };
    }
    if (ts.isPropertyAccessExpression(cur)) {
      const prop = cur.name.text;
      const base = unwrapExpr(cur.expression);
      if (ctxNames && prop === 'test' && ts.isIdentifier(base) && ctxNames.has(base.text)) {
        return { root: `${base.text}.test`, mods: mods.reverse(), kind: 'subtest' };
      }
      if (RUN_GLOBALS.has(prop) && ts.isIdentifier(base) && namespaceImports.has(base.text)) {
        return { root: prop, mods: mods.reverse(), kind: 'runner' };
      }
      if (!ALL_MODIFIERS.has(prop)) return null;
      mods.push(prop);
      cur = base;
      continue;
    }
    if (ts.isCallExpression(cur)) {
      const inner = unwrapExpr(cur.expression);
      if (allowExtendMerge && mods.length === 0) {
        if (ts.isIdentifier(inner) && inner.text === 'mergeTests') {
          return { root: 'mergeTests', mods: [], kind: 'mergeTests' };
        }
        if (ts.isPropertyAccessExpression(inner)
          && inner.name.text === 'mergeTests'
          && ts.isIdentifier(unwrapExpr(inner.expression))
          && namespaceImports.has(unwrapExpr(inner.expression).text)) {
          return { root: 'mergeTests', mods: [], kind: 'mergeTests' };
        }
        if (ts.isPropertyAccessExpression(inner) && inner.name.text === 'extend') {
          const base = parseCallee(inner.expression, namespaceImports, { allowExtendMerge: true });
          return base ? { root: base.root, mods: [], kind: 'extend' } : null;
        }
      }
      if (ts.isPropertyAccessExpression(inner) && ARG_MODIFIERS.has(inner.name.text)) {
        mods.push(inner.name.text);
        cur = unwrapExpr(inner.expression);
        continue;
      }
      return null;
    }
    if (ts.isTaggedTemplateExpression(cur)) {
      const inner = unwrapExpr(cur.tag);
      if (ts.isPropertyAccessExpression(inner) && TEMPLATE_MODIFIERS.has(inner.name.text)) {
        mods.push(inner.name.text);
        cur = unwrapExpr(inner.expression);
        continue;
      }
      return null;
    }
    return null;
  }
  return null;
}

function isRunnerOrigin(desc, knownRunners, badNames) {
  if (!desc) return false;
  if (desc.kind === 'mergeTests') return true;
  return RUN_GLOBALS.has(desc.root) || knownRunners.has(desc.root) || badNames.has(desc.root);
}

/** Classifies a binding initializer or object property value derived from `it`/`test`. */
function classifyRunnerValue(expr, namespaceImports, knownRunners, badNames) {
  const node = unwrapExpr(expr);
  if (!node) return null;
  if (ts.isConditionalExpression(node)) {
    const t = classifyRunnerValue(node.whenTrue, namespaceImports, knownRunners, badNames);
    if (t) return t;
    return classifyRunnerValue(node.whenFalse, namespaceImports, knownRunners, badNames);
  }
  const desc = parseCallee(node, namespaceImports, { allowExtendMerge: true });
  return isRunnerOrigin(desc, knownRunners, badNames) ? desc : null;
}

function isValidDeclArgs(args, mods) {
  if (args.length === 0 || !isTitleArg(args[0])) return false;
  if (mods[mods.length - 1] === 'todo') return true;
  return args.slice(1).some(isFunctionBody);
}

function collectNamespaceImports(sf) {
  const namespaces = new Set();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (!FRAMEWORK_MODULES.has(stmt.moduleSpecifier.text) || stmt.importClause?.isTypeOnly) continue;
    const named = stmt.importClause?.namedBindings;
    if (named && ts.isNamespaceImport(named)) namespaces.add(named.name.text);
  }
  return namespaces;
}

/**
 * Extracts test declaration sites and reports naming-rule violations syntactically.
 * No import or scope resolution is performed.
 */
export function findDeclarationSites(filePath, source) {
  const sf = parseSource(filePath, source);
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const snippetOf = (node) => node.getText(sf).replace(/\s+/g, ' ').slice(0, 80);
  const namespaceImports = collectNamespaceImports(sf);
  const knownRunners = new Set();
  const badNames = new Map();
  const calledNames = new Set();
  const exportedNames = new Set();
  const sites = [];
  const namingViolations = [];

  function recordBadName(name, node, reason) {
    if (!RUNNER_NAME_PATTERN.test(name) && !badNames.has(name)) {
      badNames.set(name, { line: lineOf(node.getStart(sf)), reason, text: snippetOf(node) });
    }
  }

  function recordViolation(node, reason) {
    namingViolations.push({
      line: lineOf(node.getStart(sf)),
      reason,
      text: snippetOf(node),
    });
  }

  function checkBindingElement(el) {
    if (!ts.isBindingElement(el) || !el.propertyName || !ts.isIdentifier(el.propertyName)) return;
    if (RUN_GLOBALS.has(el.propertyName.text) && ts.isIdentifier(el.name)) {
      const local = el.name.text;
      if (!RUNNER_NAME_PATTERN.test(local)) {
        recordBadName(local, el, `destructuring rename "${el.propertyName.text}: ${local}" does not match ${RUNNER_NAME_PATTERN}`);
      } else {
        knownRunners.add(local);
      }
    }
  }

  function visit(node, ctxNames) {
    if (!node) return;
    if (ts.isTypeNode(node)
      || ts.isTypeAliasDeclaration(node)
      || ts.isInterfaceDeclaration(node)
      || ts.isTypeParameterDeclaration(node)
      || ts.isTypeQueryNode(node)) {
      return;
    }

    if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (node.importClause.name && spec === 'node:test') {
        const local = node.importClause.name.text;
        if (!RUNNER_NAME_PATTERN.test(local)) {
          recordBadName(local, node.importClause.name, `default import "${local}" from node:test does not match ${RUNNER_NAME_PATTERN}`);
        }
      }
      const named = node.importClause.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          if (el.isTypeOnly) continue;
          const orig = el.propertyName ? el.propertyName.text : el.name.text;
          const local = el.name.text;
          if (RUN_GLOBALS.has(orig) && !RUNNER_NAME_PATTERN.test(local)) {
            recordBadName(local, el, `import rename "${orig} as ${local}" does not match ${RUNNER_NAME_PATTERN}`);
          }
        }
      }
      return;
    }

    if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly && !node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          if (el.isTypeOnly) continue;
          exportedNames.add((el.propertyName ?? el.name).text);
        }
      }
      return;
    }

    if (ts.isExportAssignment(node)) {
      const expr = unwrapExpr(node.expression);
      if (ts.isIdentifier(expr)) {
        exportedNames.add(expr.text);
      } else if (classifyRunnerValue(expr, namespaceImports, knownRunners, badNames)) {
        recordViolation(node.expression, `default export of runner does not match ${RUNNER_NAME_PATTERN}`);
      }
      return;
    }

    if (ts.isVariableStatement(node) && node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) exportedNames.add(decl.name.text);
      }
    }

    if (ts.isVariableDeclaration(node) && node.initializer) {
      const reqSpec = requireSpecifier(node.initializer);
      if (ts.isIdentifier(node.name)) {
        const local = node.name.text;
        if (reqSpec === 'node:test') {
          if (!RUNNER_NAME_PATTERN.test(local)) {
            recordBadName(local, node.name, `require("node:test") binding "${local}" does not match ${RUNNER_NAME_PATTERN}`);
          }
        } else if (classifyRunnerValue(node.initializer, namespaceImports, knownRunners, badNames)) {
          if (!RUNNER_NAME_PATTERN.test(local)) {
            recordBadName(local, node.name, `runner binding "${local}" does not match ${RUNNER_NAME_PATTERN}`);
          } else {
            knownRunners.add(local);
          }
        }
      } else if (ts.isObjectBindingPattern(node.name)) {
        for (const el of node.name.elements) checkBindingElement(el);
      }
    } else if (ts.isBindingElement(node)) {
      checkBindingElement(node);
    }

    if (ts.isPropertyAssignment(node) && !ts.isComputedPropertyName(node.name)) {
      const key = ts.isIdentifier(node.name) ? node.name.text
        : ts.isStringLiteral(node.name) ? node.name.text : null;
      if (key && !RUNNER_NAME_PATTERN.test(key)
        && classifyRunnerValue(node.initializer, namespaceImports, knownRunners, badNames)) {
        recordViolation(node, `object property "${key}" renames runner outside ${RUNNER_NAME_PATTERN}`);
      }
    }

    if (ts.isCallExpression(node)) {
      const exprNode = unwrapExpr(node.expression);
      const callee = ts.isConditionalExpression(exprNode)
        ? (() => {
          const t = parseCallee(exprNode.whenTrue, namespaceImports, { allowExtendMerge: true, ctxNames });
          const f = parseCallee(exprNode.whenFalse, namespaceImports, { allowExtendMerge: true, ctxNames });
          if (t?.kind === 'runner' && !RUNNER_NAME_PATTERN.test(t.root)) calledNames.add(t.root);
          if (f?.kind === 'runner' && !RUNNER_NAME_PATTERN.test(f.root)) calledNames.add(f.root);
          if (t && f && t.kind === f.kind && (t.kind === 'runner' || t.kind === 'subtest')
            && (t.kind === 'subtest' || (RUNNER_NAME_PATTERN.test(t.root) && RUNNER_NAME_PATTERN.test(f.root)))) {
            return { kind: t.kind, root: t.root, mods: [...new Set([...t.mods, ...f.mods])] };
          }
          return null;
        })()
        : parseCallee(node.expression, namespaceImports, { allowExtendMerge: true, ctxNames });
      const isDecl = callee
        && (callee.kind === 'subtest' || (callee.kind === 'runner' && RUNNER_NAME_PATTERN.test(callee.root)));
      let placement = null;
      if (callee && callee.kind === 'runner' && !RUNNER_NAME_PATTERN.test(callee.root)) {
        calledNames.add(callee.root);
      } else if (isDecl && isChainPartial(node)) {
        // `it.each(rows)`, `it.runIf(cond)`: the head of a chain, never a site by itself.
        placement = 'zero';
      } else if (isDecl) {
        placement = callee.kind === 'subtest' && !callee.mods.some((m) => AMBIGUOUS_MODIFIERS.has(m))
          ? (isSubtestCall(node.arguments) ? 'site' : 'zero')
          : classifyRunnerCall(callee.root, callee.mods, node.arguments);
      }
      if (placement) {
        if (placement === 'violation') {
          recordViolation(node, `cannot place ${callee.root}.${callee.mods.at(-1)} call: expected ${AMBIGUOUS_SPELLINGS}`);
        } else {
          if (placement === 'site') {
            sites.push({
              line: lineOf(node.getStart(sf)),
              end: lineOf(node.getEnd()),
              title: titleOf(node.arguments[0], sf),
              each: callee.mods.includes('each') || callee.mods.includes('for'),
              mod: callee.mods,
            });
          }
          // The body's first parameter names the node:test context for nested subtests.
          const withCtx = (arg) => {
            const p0 = isFunctionBody(arg) ? unwrapExpr(arg).parameters[0] : undefined;
            const nextCtx = new Set(ctxNames);
            if (p0 && ts.isIdentifier(p0.name)) nextCtx.add(p0.name.text);
            return nextCtx;
          };
          for (const arg of [...partialCallArguments(node.expression), ...node.arguments]) {
            visit(arg, withCtx(arg));
          }
          return;
        }
      }
    }

    ts.forEachChild(node, (child) => visit(child, ctxNames));
  }

  visit(sf, new Set());

  for (const [name, info] of badNames) {
    if (calledNames.has(name)) {
      namingViolations.push({ line: info.line, reason: info.reason, text: info.text });
    } else if (exportedNames.has(name)) {
      namingViolations.push({ line: info.line, reason: `${info.reason} (exported)`, text: info.text });
    }
  }
  namingViolations.sort((a, b) => a.line - b.line);

  return {
    sites,
    lines: sf.text.split('\n').length,
    namingViolations,
  };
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
    ref: trimmed,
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

function aggregateCounts(testFiles, readOptional, packageJsonDirs, casesByPkg, wallByPkg) {
  const map = new Map();
  const namingViolations = [];
  for (const file of testFiles) {
    const text = readOptional(file);
    if (text === null) continue;
    const info = DECLARATION_HINT_PATTERN.test(text)
      ? findDeclarationSites(file, text)
      : { sites: [], namingViolations: [] };
    for (const item of info.namingViolations) {
      namingViolations.push({ file, ...item });
    }
    if (!TEST_FILE_PATTERN.test(file) && info.sites.length === 0) continue;
    const pkg = packageDirFromSet(packageJsonDirs, file);
    const row = map.get(pkg) ?? {
      files: 0,
      declarations: 0,
      cases: null,
      wallSeconds: null,
    };
    row.files += 1;
    row.declarations += info.sites.length;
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
  let totalCases = 0;
  let anyCases = false;
  let totalWall = 0;
  let anyWall = false;
  for (const row of Object.values(packages)) {
    totalFiles += row.files;
    totalDeclarations += row.declarations;
    if (row.cases !== null) { totalCases += row.cases; anyCases = true; }
    if (row.wallSeconds !== null) { totalWall += row.wallSeconds; anyWall = true; }
  }

  return {
    packages,
    total: {
      files: totalFiles,
      declarations: totalDeclarations,
      cases: anyCases ? totalCases : null,
      wallSeconds: anyWall ? Number(totalWall.toFixed(2)) : null,
    },
    namingViolations,
  };
}

/** Counts declaration sites from git objects at `ref` (single ls-tree + cat-file --batch). */
export function countRef(root, ref, { reports, timingsPath, timingEntries } = {}) {
  const tree = readTreeBlobs(root, ref);
  const testFiles = tree.allFiles.filter((f) => JS_TS_PATTERN.test(f)).sort();
  tree.prefetch(testFiles);
  const packageJsonDirs = new Set(
    tree.allFiles.filter((f) => f === 'package.json' || f.endsWith('/package.json')).map((f) => posix.dirname(f)),
  );
  return aggregateCounts(
    testFiles,
    tree.readOptional,
    packageJsonDirs,
    loadReports(root, reports),
    loadTimings(timingsPath, timingEntries),
  );
}

/** Counts declaration sites from tracked working-tree files grouped by nearest package.json dir. */
export function countRepo(root, { files, reports, timingsPath, timingEntries } = {}) {
  const allFiles = git(root, 'ls-files', '-z').split('\0').filter(Boolean);
  const readOptional = (rel) => {
    const full = join(root, rel);
    return existsSync(full) ? readFileSync(full, 'utf8') : null;
  };
  const testFiles = files ?? allFiles.filter((f) => JS_TS_PATTERN.test(f)).sort();
  const packageJsonDirs = new Set(
    allFiles.filter((f) => f === 'package.json' || f.endsWith('/package.json')).map((f) => posix.dirname(f)),
  );
  return aggregateCounts(
    testFiles,
    readOptional,
    packageJsonDirs,
    loadReports(root, reports),
    loadTimings(timingsPath, timingEntries),
  );
}

function stripHtmlComments(text) {
  const lines = (text ?? '').split(/\r?\n/);
  const out = [];
  let fence = null;
  let inComment = false;

  for (const line of lines) {
    if (!inComment) {
      if (fence) {
        const closeRe = new RegExp(`^[ ]{0,3}${fence.char}{${fence.len},}[ \\t]*$`);
        if (closeRe.test(line)) fence = null;
        out.push('');
        continue;
      }
      const fenceMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line);
      if (fenceMatch && (fenceMatch[1][0] === '~' || !line.slice(fenceMatch[0].length).includes('`'))) {
        fence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
        out.push('');
        continue;
      }
    }

    let cleaned = '';
    let idx = 0;
    while (idx < line.length) {
      if (inComment) {
        const end = line.indexOf('-->', idx);
        if (end < 0) break;
        idx = end + 3;
        inComment = false;
      } else {
        const start = line.indexOf('<!--', idx);
        const tick = line.indexOf('`', idx);
        if (tick >= 0 && (start < 0 || tick < start)) {
          let tickEnd = tick;
          while (tickEnd < line.length && line[tickEnd] === '`') tickEnd += 1;
          const runLen = tickEnd - tick;
          const closeRe = new RegExp(`(?<!\`)\`{${runLen}}(?!\`)`);
          const closeMatch = closeRe.exec(line.slice(tickEnd));
          if (closeMatch) {
            const spanEnd = tickEnd + closeMatch.index + runLen;
            cleaned += line.slice(idx, spanEnd);
            idx = spanEnd;
          } else {
            cleaned += line.slice(idx, tickEnd);
            idx = tickEnd;
          }
          continue;
        }
        if (start < 0) {
          cleaned += line.slice(idx);
          break;
        }
        cleaned += line.slice(idx, start);
        idx = start + 4;
        inComment = true;
      }
    }
    out.push(cleaned);
  }
  return out.join('\n');
}

export function parseBudgetRaises(prBody = '') {
  const raises = new Map();
  const pattern = /^[ \t]*(?:[-*][ \t]*)?Test-Budget-Raise:[ \t]*`?([^\s`:]+)`?[ \t]*[:—-][ \t]*(\S[^\r\n]*?)[ \t]*$/gim;
  for (const match of stripHtmlComments(prBody).matchAll(pattern)) {
    raises.set(match[1], match[2].trim());
  }
  return raises;
}

/** Compares head declaration counts against base counts per package. */
export function compareCounts(headCounts, baseCounts, { prBody = '' } = {}) {
  const raiseMap = parseBudgetRaises(prBody);
  const raises = [];
  const unjustified = [];
  const lowered = [];

  for (const [pkg, head] of Object.entries(headCounts.packages)) {
    const isNew = !Object.hasOwn(baseCounts.packages, pkg);
    const base = isNew ? { files: 0, declarations: 0 } : baseCounts.packages[pkg];
    if (head.declarations > base.declarations) {
      const entry = {
        pkg,
        isNew,
        baseDeclarations: base.declarations,
        declarations: head.declarations,
      };
      const reason = raiseMap.get(pkg);
      if (reason) raises.push({ ...entry, reason });
      else unjustified.push(entry);
    } else if (head.declarations < base.declarations) {
      lowered.push({
        pkg,
        baseDeclarations: base.declarations,
        declarations: head.declarations,
      });
    }
  }

  for (const [pkg, base] of Object.entries(baseCounts.packages)) {
    if (!Object.hasOwn(headCounts.packages, pkg) && base.declarations > 0) {
      lowered.push({
        pkg,
        baseDeclarations: base.declarations,
        declarations: 0,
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

async function fetchLivePrBody({ apiUrl, repo, prNumber, token, retries = 2, retryDelayMs = 250 }) {
  requireThat(repo && prNumber && token, 'GitHub API credentials unavailable (REPO, PR_NUMBER, GITHUB_TOKEN required for fork or live PR body check)');
  const base = (apiUrl || 'https://api.github.com').replace(/\/$/, '');
  const url = `${base}/repos/${repo}/pulls/${prNumber}`;
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let retryable = true;
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (res.ok) {
        const data = await res.json();
        return typeof data?.body === 'string' ? data.body : '';
      }
      retryable = res.status >= 500 && res.status < 600;
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 200);
      } catch (bodyError) {
        if (retryable) throw bodyError;
      }
      throw new Error(`GitHub API returned HTTP ${res.status} while reading PR #${prNumber} body${detail ? `: ${detail}` : ''}`);
    } catch (error) {
      lastError = retryable && !error.message.startsWith('GitHub API ')
        ? new Error(`GitHub API request failed while reading PR #${prNumber} body: ${error.message}`)
        : error;
      if (!retryable || attempt >= retries) throw lastError;
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
  }
  throw lastError;
}

export function formatSummaryMarkdown(counts, comparison = null, { gating = true, apiError = null } = {}) {
  const lines = [
    '### Test count summary',
    '',
    comparison
      ? '| Package | Files | Declarations | Base Decl | Cases | Wall (s) | Status |'
      : '| Package | Files | Declarations | Cases | Wall (s) |',
    comparison
      ? '| --- | ---: | ---: | ---: | ---: | ---: | --- |'
      : '| --- | ---: | ---: | ---: | ---: |',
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
      lines.push(`| \`${pkg}\` | ${row.files} | ${row.declarations} | ${casesText} | ${wallText} |`);
      continue;
    }
    const baseInfo = baseByPkg.get(pkg);
    const baseDecl = baseInfo ? String(baseInfo.baseDeclarations) : String(row.declarations);
    let status = 'ok';
    if (unjustifiedSet.has(pkg)) status = apiError ? 'OVER (PR body unavailable)' : 'OVER (no reason)';
    else if (raiseMap.has(pkg)) status = `raised (${raiseMap.get(pkg)})`;
    else if (loweredSet.has(pkg)) status = 'lowered';
    lines.push(`| \`${pkg}\` | ${row.files} | ${row.declarations} | ${baseDecl} | ${casesText} | ${wallText} | ${status.replace(/\|/g, '\\|')} |`);
  }

  const totalCases = counts.total.cases === null ? '-' : String(counts.total.cases);
  const totalWall = counts.total.wallSeconds === null ? '-' : counts.total.wallSeconds.toFixed(2);
  if (!comparison) {
    lines.push(`| **Total** | **${counts.total.files}** | **${counts.total.declarations}** | **${totalCases}** | **${totalWall}** |`);
  } else {
    const totalStatus = comparison.ok ? 'pass' : (gating ? 'FAIL' : 'over (report only)');
    lines.push(`| **Total** | **${counts.total.files}** | **${counts.total.declarations}** | - | **${totalCases}** | **${totalWall}** | ${totalStatus} |`);
  }

  if (apiError) {
    lines.push('', `> PR body check failed: ${apiError}`);
  }
  if (counts.namingViolations?.length > 0) {
    lines.push('', `> Runner naming violations (${counts.namingViolations.length}):`);
    for (const item of counts.namingViolations.slice(0, 20)) {
      lines.push(`> - \`${item.file}:${item.line}\` — ${item.reason}: \`${item.text.replace(/`/g, "'")}\``);
    }
  }

  return lines.join('\n') + '\n';
}

function formatGrowthDetail(item) {
  const parts = [];
  if (item.isNew) parts.push('new package');
  parts.push(`declarations ${item.baseDeclarations} -> ${item.declarations}`);
  return parts.join(', ');
}

function mergeFirstParent(root) {
  let line;
  try {
    line = git(root, 'rev-list', '--parents', '-n', '1', 'HEAD').trim();
  } catch {
    return null;
  }
  const parts = line.split(/\s+/).filter(Boolean);
  return parts.length === 3 ? parts[1] : null;
}

function resolveBaseSha(root, { explicitBase, envBase, isPrEvent }) {
  if (explicitBase !== undefined) return explicitBase;
  if (isPrEvent) {
    const mergeBase = mergeFirstParent(root);
    if (mergeBase) return mergeBase;
  }
  return envBase || undefined;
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
  const baseSha = resolveBaseSha(root, { explicitBase: values.base, envBase: process.env.BASE_SHA, isPrEvent });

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

  if (counts.namingViolations?.length > 0) {
    for (const item of counts.namingViolations) {
      console.error(`${item.file}:${item.line}: ${item.reason}: ${item.text}`);
    }
    process.exitCode = 1;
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
