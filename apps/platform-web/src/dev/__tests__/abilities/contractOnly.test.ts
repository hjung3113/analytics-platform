/**
 * The two test menus measure what the contract offers, so they hold declarations, labels and reads only. This walks the module graph of
 * each menu and names everything else. It lists what is allowed, so a new way to add behaviour is refused until someone allows it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const PUBLIC = ['@ap/contracts', '@ap/kernel', '@ap/components', '@ap/ui', 'lucide-react'];
/** Hooks that only read, and the menus' own `useNarrowing`, which is made of them. */
const READS = ['useI18n', 'useMenuQuery', 'useMenuFetch', 'useDrill', 'usePageParams', 'useAnalysisSelectionInputs', 'usePageConditionOptionsLoader', 'useNarrowing'];
/** Methods that change nothing. `fetch` is the read of `useMenuFetch`, asked for by the CSV export. */
const METHODS = ['find', 'map', 'values', 'fetch'];
const GLOBALS = ['Object', 'undefined'];
const HANDLER = /^(on[A-Z]|ref$)/;
const LINK = /[?&][\w-]+=|:\/\//;
const STEPS = [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken];

type Read = (path: string) => string | undefined;
const textOf = (name: ts.Node | undefined) => name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? name.text : undefined;
const isDeclaration = (node: ts.Node): node is ts.NamedDeclaration => ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)
  || ts.isFunctionDeclaration(node) || ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node);
/** Whether an identifier is only a name of something: a property, an attribute or the original name of a renamed import. */
function isLabel(node: ts.Identifier) {
  const { parent } = node;
  if (ts.isJsxAttribute(parent)) return true;
  if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent)) return parent.propertyName === node;
  return (ts.isPropertyAccessExpression(parent) || (ts.isObjectLiteralElement(parent) && !ts.isShorthandPropertyAssignment(parent))) && parent.name === node;
}
const writes = (node: ts.Node) => ts.isDeleteExpression(node) || ts.isPostfixUnaryExpression(node) || (ts.isPrefixUnaryExpression(node) && STEPS.includes(node.operator))
  || (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment);

/** What the module at `path`, and every module it imports, holds beyond declarations. A module that is not the menu may hold plain data only. */
function refusals(path: string, read: Read, dataOnly = false, seen = new Set<string>()): string[] {
  if (seen.has(path)) return [];
  seen.add(path);
  const code = read(path);
  if (code === undefined) return [`${path} is missing`];
  const found = new Set<string>();
  const declared = new Set<string>();
  const used = new Set<string>();
  /** The result of the SDK's `workspace()` is the one thing a menu spreads into an element. */
  const workspaces = new Set<string>();
  const load = (specifier: string) => {
    if (PUBLIC.includes(specifier)) return;
    if (!specifier.startsWith('.')) { found.add(`import of ${specifier}`); return; }
    const base = join(dirname(path), specifier);
    for (const refusal of refusals([base, `${base}.ts`, `${base}.tsx`].find(file => read(file) !== undefined) ?? base, read, true, seen)) found.add(refusal);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return;
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) { const from = textOf(node.moduleSpecifier); if (from) load(from); }
    if (isDeclaration(node)) { const name = textOf(node.name); if (name) declared.add(name); }
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText() === 'workspace') workspaces.add(node.name.getText());
    if (dataOnly && (ts.isFunctionLike(node) || ts.isCallExpression(node))) found.add(`behaviour in ${path}`);
    if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.Const)) found.add('a mutable variable');
    if (ts.isNewExpression(node) || ts.isClassLike(node)) found.add('an object with state');
    if (writes(node)) found.add('an assignment');
    if (ts.isComputedPropertyName(node)) found.add('a computed name');
    if (ts.isJsxAttribute(node) || ts.isObjectLiteralElement(node) || ts.isBindingElement(node)) { const name = textOf(node.name) ?? ''; if (HANDLER.test(name)) found.add(`handler ${name}`); }
    if (ts.isJsxSpreadAttribute(node) && !workspaces.has(node.expression.getText())) found.add('a spread into an element');
    if (ts.isJsxOpeningLikeElement(node) && /^[a-z]/.test(node.tagName.getText())) found.add(`plain <${node.tagName.getText()}>`);
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) && LINK.test(node.text)) found.add('a hand-made link');
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const copies = callee.getText() === 'Object.assign' && node.arguments[0]?.getText() === '{}';
      if (!copies && !(ts.isPropertyAccessExpression(callee) ? METHODS.includes(callee.name.text) : ts.isIdentifier(callee))) found.add(`call of ${callee.getText()}`);
    }
    if (ts.isIdentifier(node) && !isLabel(node)) used.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  for (const name of used) {
    if (!declared.has(name) && !GLOBALS.includes(name)) found.add(`global ${name}`);
    if (/^use[A-Z]/.test(name) && !READS.includes(name)) found.add(`hook ${name}`);
  }
  return [...found];
}

const onDisk: Read = path => existsSync(path) && /\.tsx?$/.test(path) ? readFileSync(path, 'utf8') : undefined;
const MENU = join(import.meta.dirname, 'menus/intervalSteps.tsx');
const HELPER = join(import.meta.dirname, 'menus/helper.ts');
it.each(['intervalSteps', 'sharedResource'])('%s holds declarations, labels and reads only', menu => {
  expect(refusals(join(import.meta.dirname, `menus/${menu}.tsx`), onDisk)).toEqual([]);
});

describe('the check refuses', () => {
  /** The real menu with one place changed, and optionally a file beside it. */
  const changed = (from: string, to: string, beside?: string) => {
    const menu = readFileSync(MENU, 'utf8');
    if (!menu.includes(from)) throw new Error(`the menu no longer has ${from}`);
    return refusals(MENU, path => path === MENU ? menu.replace(from, to) : path === HELPER ? beside : undefined);
  };
  const [module, row, icon] = ['function ByDay() {', 'getRowId={row => row.subjectKey}', 'import { ListTree }'];
  it.each([
    ['module state', module, `const memory = new Map<string, string>();\n${module}`, 'an object with state'],
    ['a write to module state', row, 'getRowId={row => L.menu.ko = row.subjectKey}', 'an assignment'],
    ['a change through a method', row, 'getRowId={row => `${PAGE_KEYS.push(row.subjectKey)}`}', 'call of PAGE_KEYS.push'],
    ['a handler', row, `${row} onRowClick={() => undefined}`, 'handler onRowClick'],
    ['a spread that holds a handler', row, `${row} {...{ onRowClick: () => memory.set('a', 'b') }}`, 'a spread into an element'],
    ['a handler in a named object', module, `const wired = { 'onRowClick': () => undefined };\n${module}`, 'handler onRowClick'],
    ['a hand-made link', module, `const go = '/other?subject=S-0001';\n${module}`, 'a hand-made link'],
    ['a plain link element', '<DrillLayout>', '<DrillLayout><a href="/other">x</a>', 'plain <a>'],
    ['address code', row, 'getRowId={row => window.location.search + row.subjectKey}', 'global window'],
    ['a store', module, `const kept = () => localStorage;\n${module}`, 'global localStorage'],
    ['React state', icon, `import { useState } from 'react';\n${icon}`, 'import of react'],
    ['an internal entry', "from '@ap/kernel'", "from '@ap/kernel/host'", 'import of @ap/kernel/host'],
  ])('%s', (_what, from, to, reason) => expect(changed(from, to)).toContain(reason));
  const withHelper = (code: string) => changed(icon, `import { helper } from './helper';\n${icon}`, code);
  it('a file beside it with behaviour', () => expect(withHelper('export const helper = () => 1;')).toContain(`behaviour in ${HELPER}`));
  it('but not a file beside it with plain data', () => expect(withHelper("export const helper = { a: 'b' };")).toEqual([]));
});
