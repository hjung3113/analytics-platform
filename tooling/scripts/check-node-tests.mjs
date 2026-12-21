// Guard for Vitest `node` project files (#4451).
// A test file named `*.node.test.ts(x)` runs in the `node` project (see tooling/test-support/vitest-projects.mjs).
// Ensures every such file in the repository:
//   1. Does not declare `@vitest-environment jsdom` or `happy-dom`.
//   2. Does not import DOM testing libraries or browser-only React DOM entrypoints.
//   3. Does not reference `document` or `window` as free runtime globals (including `globalThis.*` / `self.*`).
//   4. Does not skip/gate tests based on `window`/`document`/`navigator`/`localStorage`/`matchMedia`.
//
// Run: node tooling/scripts/check-node-tests.mjs
// Test: node --test tooling/scripts/check-node-tests.test.mjs

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.review', '.turbo']);

const NODE_TEST_FILE = /\.node\.test\.[jt]sx?$/;

const DOM_PACKAGES = [
  '@testing-library/',
  'happy-dom',
  'jsdom',
  'vitest-canvas-mock',
  'jest-dom',
  '@ap/components/testing',
  'react-dom/client',
  'react-dom/test-utils',
  'react-dom',
];

const FORBIDDEN_GLOBALS = new Set(['document', 'window']);

function isDomPackage(spec) {
  if (spec === 'react-dom/server') return false;
  return DOM_PACKAGES.some((prefix) => spec === prefix || spec.startsWith(prefix));
}

function findNodeTestFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findNodeTestFiles(full, out);
    else if (NODE_TEST_FILE.test(entry.name)) out.push(full);
  }
  return out.sort();
}

function isTypePosition(node) {
  let cur = node;
  while (cur.parent) {
    const p = cur.parent;
    if (ts.isTypeNode(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p)) return true;
    if (ts.isImportClause(p) && p.isTypeOnly) return true;
    if (ts.isImportSpecifier(p) && p.isTypeOnly) return true;
    if (ts.isExportSpecifier(p) && p.isTypeOnly) return true;
    if (ts.isTypeQueryNode(p)) return true;
    if ((ts.isTypeAssertionExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p)) && cur === p.type) {
      return true;
    }
    if (ts.isVariableDeclaration(p) && cur === p.type) return true;
    if (ts.isCallExpression(p) && p.typeArguments?.includes(cur)) return true;
    if (ts.isExpressionStatement(p) || ts.isCallExpression(p) || ts.isBinaryExpression(p) || ts.isVariableDeclaration(p)) {
      return false;
    }
    cur = p;
  }
  return false;
}

function collectLocalBindings(sf) {
  const bound = new Set();
  function addName(name) {
    if (!name) return;
    if (ts.isIdentifier(name)) bound.add(name.text);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
      for (const el of name.elements) {
        if (ts.isBindingElement(el)) addName(el.name);
      }
    }
  }
  function visit(n) {
    if (ts.isVariableDeclaration(n)) addName(n.name);
    else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) bound.add(n.name.text);
    else if (ts.isParameter(n)) addName(n.name);
    else if (ts.isCatchClause(n) && n.variableDeclaration) bound.add(n.variableDeclaration.name);
    else if (ts.isImportClause(n) && !n.isTypeOnly) {
      if (n.name) bound.add(n.name.text);
      if (n.namedBindings) {
        if (ts.isNamespaceImport(n.namedBindings)) bound.add(n.namedBindings.name.text);
        else if (ts.isNamedImports(n.namedBindings)) {
          for (const el of n.namedBindings.elements) {
            if (!el.isTypeOnly) bound.add(el.name.text);
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
  return bound;
}

function isPropertyNameOrDecl(node) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === node) return true;
  if (ts.isPropertyAssignment(p) && p.name === node) return true;
  if (ts.isMethodDeclaration(p) && p.name === node) return true;
  if (ts.isPropertyDeclaration(p) && p.name === node) return true;
  if (ts.isPropertySignature(p) && p.name === node) return true;
  if (ts.isMethodSignature(p) && p.name === node) return true;
  if (ts.isGetAccessorDeclaration(p) && p.name === node) return true;
  if (ts.isSetAccessorDeclaration(p) && p.name === node) return true;
  if (ts.isEnumMember(p) && p.name === node) return true;
  if (ts.isJsxAttribute(p) && p.name === node) return true;
  if (ts.isLabeledStatement(p) && p.label === node) return true;
  if (ts.isBreakOrContinueStatement(p) && p.label === node) return true;
  if (ts.isBindingElement(p) && (p.propertyName === node || p.name === node)) return true;
  if (ts.isVariableDeclaration(p) && p.name === node) return true;
  if ((ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)) && p.name === node) return true;
  if ((ts.isClassDeclaration(p) || ts.isClassExpression(p)) && p.name === node) return true;
  if (ts.isParameter(p) && p.name === node) return true;
  if (ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) return true;
  if (ts.isQualifiedName(p)) return true;
  return false;
}

/** Check a single test file source for forbidden DOM usage in a `node` project. */
export function checkNodeTestSource(sourceText, filePath) {
  const issues = [];
  const head = sourceText.slice(0, 600);
  const envMatch = head.match(/@vitest-environment\s+(jsdom|happy-dom)\b/);
  if (envMatch) {
    issues.push({ file: filePath, kind: 'env-directive', detail: `@vitest-environment ${envMatch[1]}` });
  }

  const scriptKind = /\.[jt]sx$/.test(filePath) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  const bound = collectLocalBindings(sf);

  function lineOf(node) {
    return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  }

  function visit(n) {
    // Check runtime import declarations
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text;
      const ic = n.importClause;
      const typeOnly = ic && (
        ic.isTypeOnly ||
        (!ic.name && ic.namedBindings && ts.isNamedImports(ic.namedBindings) &&
          ic.namedBindings.elements.length > 0 && ic.namedBindings.elements.every((e) => e.isTypeOnly))
      );
      if (!typeOnly && isDomPackage(spec)) {
        issues.push({ file: filePath, line: lineOf(n), kind: 'dom-import', detail: spec });
      }
      return;
    }
    // Check runtime re-exports
    if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text;
      const typeOnly = n.isTypeOnly || (
        n.exportClause && ts.isNamedExports(n.exportClause) &&
        n.exportClause.elements.length > 0 && n.exportClause.elements.every((e) => e.isTypeOnly)
      );
      if (!typeOnly && isDomPackage(spec)) {
        issues.push({ file: filePath, line: lineOf(n), kind: 'dom-import', detail: spec });
      }
      return;
    }
    // Dynamic import() / require() / skipIf / runIf
    if (ts.isCallExpression(n)) {
      const expr = n.expression;
      const isDyn = expr.kind === ts.SyntaxKind.ImportKeyword;
      const isReq = ts.isIdentifier(expr) && expr.text === 'require';
      if ((isDyn || isReq) && n.arguments.length > 0 && ts.isStringLiteral(n.arguments[0])) {
        const spec = n.arguments[0].text;
        if (isDomPackage(spec)) {
          issues.push({ file: filePath, line: lineOf(n), kind: 'dom-import', detail: spec });
        }
      }
      if (
        ts.isPropertyAccessExpression(expr) &&
        (expr.name.text === 'skipIf' || expr.name.text === 'runIf') &&
        n.arguments.length > 0
      ) {
        const argText = n.arguments[0].getText(sf);
        if (/\b(?:window|document|navigator|localStorage|matchMedia)\b/.test(argText)) {
          issues.push({ file: filePath, line: lineOf(n), kind: 'env-skip', detail: `${expr.name.text}(${argText})` });
        }
      }
    }
    // globalThis.document / globalThis.window / self.document / self.window
    if (
      ts.isPropertyAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      (n.expression.text === 'globalThis' || n.expression.text === 'self') &&
      FORBIDDEN_GLOBALS.has(n.name.text) &&
      !isTypePosition(n)
    ) {
      issues.push({
        file: filePath,
        line: lineOf(n),
        kind: 'browser-global',
        detail: `${n.expression.text}.${n.name.text}`,
      });
    }
    // Free `document` / `window` identifier
    if (
      ts.isIdentifier(n) &&
      FORBIDDEN_GLOBALS.has(n.text) &&
      !bound.has(n.text) &&
      !isPropertyNameOrDecl(n) &&
      !isTypePosition(n)
    ) {
      issues.push({ file: filePath, line: lineOf(n), kind: 'browser-global', detail: n.text });
    }
    if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
    ts.forEachChild(n, visit);
  }
  visit(sf);
  return issues;
}

/** Check every `*.node.test.ts(x)` file under `rootDir`. */
export function checkNodeTests({ rootDir = process.cwd() } = {}) {
  const violations = [];
  const files = findNodeTestFiles(rootDir);
  for (const full of files) {
    const display = path.relative(rootDir, full);
    violations.push(...checkNodeTestSource(fs.readFileSync(full, 'utf8'), display));
  }
  return { checkedFiles: files.length, violations };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { checkedFiles, violations } = checkNodeTests();
  if (violations.length > 0) {
    for (const v of violations) {
      const loc = v.line ? `${v.file}:${v.line}` : v.file;
      console.error(`[node-test-guard] ${loc} (${v.kind}): ${v.detail}`);
    }
    console.error(`Found ${violations.length} violation(s) across ${checkedFiles} node-project file(s).`);
    process.exit(1);
  }
  console.log(`check-node-tests: ok (${checkedFiles} files).`);
}
