import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url)); // src/lib/query/__tests__
const SRC = path.resolve(HERE, '..', '..', '..'); // src/

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || full === path.join(SRC, 'test')) continue;
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function readIfPresent(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

function propName(prop: ts.ObjectLiteralElementLike): string | undefined {
  if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop) && !ts.isMethodDeclaration(prop)) {
    return undefined;
  }
  if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) return prop.name.text;
  return undefined;
}

function isInfiniteExpression(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr) && expr.text === 'Infinity') return true;
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'Number' &&
    expr.name.text === 'POSITIVE_INFINITY'
  ) {
    return true;
  }
  return false;
}

function hasLocalStateMeta(obj: ts.ObjectLiteralExpression): boolean {
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop) || propName(prop) !== 'meta') continue;
    if (!ts.isObjectLiteralExpression(prop.initializer)) continue;
    for (const metaProp of prop.initializer.properties) {
      if (
        ts.isPropertyAssignment(metaProp) &&
        propName(metaProp) === 'localState' &&
        metaProp.initializer.kind === ts.SyntaxKind.TrueKeyword
      ) {
        return true;
      }
    }
  }
  return false;
}

function calleeName(expr: ts.LeftHandSideExpression): string | undefined {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return undefined;
}

export function findUndeclaredLocalState(source: string, fileName: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const violations: string[] = [];

  function checkOptions(call: ts.CallExpression, name: string, obj: ts.ObjectLiteralExpression) {
    let hasQueryFn = false;
    let hasSpread = false;
    let unconditionalSkipToken = false;
    let infiniteGc = false;

    for (const prop of obj.properties) {
      if (ts.isSpreadAssignment(prop)) {
        hasSpread = true;
        continue;
      }
      const key = propName(prop);
      if (key === 'queryFn') {
        hasQueryFn = true;
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer) && prop.initializer.text === 'skipToken') {
          unconditionalSkipToken = true;
        }
      }
      if (key === 'gcTime' && ts.isPropertyAssignment(prop) && isInfiniteExpression(prop.initializer)) {
        infiniteGc = true;
      }
    }

    const line = sf.getLineAndCharacterOfPosition(call.getStart(sf)).line + 1;
    const isLocalStateShape =
      name === 'setQueryDefaults'
        ? infiniteGc
        : unconditionalSkipToken || infiniteGc || (!hasQueryFn && !hasSpread);

    if (isLocalStateShape && !hasLocalStateMeta(obj)) {
      const reason = unconditionalSkipToken
        ? 'queryFn: skipToken'
        : infiniteGc
          ? 'gcTime: Infinity'
          : 'no queryFn';
      violations.push(`${fileName}:${line} (${name} with ${reason} missing meta: { localState: true })`);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      if (name === 'useQuery' || name === 'queryOptions') {
        const arg = node.arguments[0];
        if (arg && ts.isObjectLiteralExpression(arg)) checkOptions(node, name, arg);
      } else if (name === 'setQueryDefaults') {
        const arg = node.arguments[1];
        if (arg && ts.isObjectLiteralExpression(arg)) checkOptions(node, name, arg);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return violations;
}

describe('local-state query meta enforcement', () => {
  it('requires meta: { localState: true } on every client-state cache entry in src/', () => {
    const violations: string[] = [];
    for (const file of collectSourceFiles(SRC)) {
      const rel = path.relative(SRC, file).split(path.sep).join('/');
      violations.push(...findUndeclaredLocalState(readIfPresent(file), rel));
    }
    expect(violations).toEqual([]);
  });

  it('flags new undeclared client-state entries and accepts conditional skipToken or declared meta', () => {
    expect(
      findUndeclaredLocalState(
        `useQuery({ queryKey: ['new-local'], queryFn: skipToken, gcTime: Infinity });`,
        'new-skip.ts',
      ),
    ).toEqual(['new-skip.ts:1 (useQuery with queryFn: skipToken missing meta: { localState: true })']);

    expect(
      findUndeclaredLocalState(
        `client.setQueryDefaults(['new-marker'], { gcTime: Number.POSITIVE_INFINITY });`,
        'new-default.ts',
      ),
    ).toEqual(['new-default.ts:1 (setQueryDefaults with gcTime: Infinity missing meta: { localState: true })']);

    expect(
      findUndeclaredLocalState(
        `useQuery({ queryKey: ['passive-no-fn'], enabled: false });`,
        'no-fn.ts',
      ),
    ).toEqual(['no-fn.ts:1 (useQuery with no queryFn missing meta: { localState: true })']);

    expect(
      findUndeclaredLocalState(
        `useQuery({ queryKey: ['cond'], queryFn: id ? () => fetchIt(id) : skipToken });`,
        'conditional.ts',
      ),
    ).toEqual([]);

    expect(
      findUndeclaredLocalState(
        `useQuery({ queryKey: ['ok'], queryFn: skipToken, gcTime: Infinity, meta: { localState: true } });`,
        'declared.ts',
      ),
    ).toEqual([]);
  });
});
