import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..');
const SOURCE_SCAN_TIMEOUT_MS = 30_000;

interface StateWriteBoundary {
  schema: string;
  table: string;
  tableSource: string;
  tableExport: string;
  writerFile: string;
  writers: Record<string, readonly string[]>;
  writeExceptions: readonly string[];
}

const boundaries: readonly StateWriteBoundary[] = [
  {
    schema: 'finding',
    table: 'findings',
    tableSource: 'db/schema/finding.ts',
    tableExport: 'findings',
    writerFile: 'modules/findings/repo.ts',
    writers: {
      incrementFindingEvidenceCount: ['modules/findings/creation.ts', 'modules/findings/evidence.ts'],
      updateFindingLinkedTask: [
        'modules/findings/commands.ts',
        'modules/findings/execution-projection.ts',
        'modules/findings/record.ts',
      ],
      updateFindingOwner: ['modules/findings/record.ts'],
      updateFindingStatus: ['modules/findings/record.ts'],
    },
    // The throwaway preview scale seed builds historical Finding-to-Task conversions.
    writeExceptions: ['seed/scale-fixtures.ts'],
  },
];

const compilerOptions: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  noLib: true,
  noResolve: true,
  types: [],
};

function unalias(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol;
}

function exportedSymbol(checker: ts.TypeChecker, source: ts.SourceFile, name: string) {
  const module = checker.getSymbolAtLocation(source);
  const symbol = module && checker.getExportsOfModule(module).find((item) => item.name === name);
  return unalias(checker, symbol);
}

function memberName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function tableArgumentSymbol(checker: ts.TypeChecker, node: ts.Expression): ts.Symbol | undefined {
  if (ts.isParenthesizedExpression(node)) return tableArgumentSymbol(checker, node.expression);
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return unalias(checker, checker.getSymbolAtLocation(node.argumentExpression));
  }
  return unalias(checker, checker.getSymbolAtLocation(node));
}

function sqlWrites(schema: string, table: string) {
  const qualifiedName = `(?:"${schema}"|${schema})\\s*\\.\\s*(?:"${table}"|${table})`;
  const write = new RegExp(
    `\\b(?:UPDATE|DELETE\\s+FROM)\\s+${qualifiedName}(?![\\w$"])`,
    'i',
  );
  return (node: ts.Node): boolean => {
    let text: string;
    if (ts.isStringLiteralLike(node)) text = node.text;
    else if (ts.isTemplateExpression(node)) {
      // A hole can be a bound value, but cannot supply a SQL keyword or identifier.
      text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('\0');
    } else return false;

    // Ignore SQL and TypeScript line comments inside literal text.
    return write.test(text.replace(/^[ \t]*(?:--|\/\/).*$/gm, ''));
  };
}

// Resolve exports by symbol, so a barrel can rename a writer without concealing it.
// A namespace import or literal import() receives every writer exported by the
// namespace, even when the caller never selects a particular member.
function importedWriters(checker: ts.TypeChecker, writers: ReadonlyMap<ts.Symbol, string>) {
  const namespaceCache = new Map<ts.Symbol, readonly string[]>();
  const noWriters: readonly string[] = [];
  function referencedWriters(symbol: ts.Symbol | undefined, seen = new Set<ts.Symbol>()): string[] {
    const target = unalias(checker, symbol);
    if (!target) return [];
    const writer = writers.get(target);
    if (writer) return [writer];
    if (!(target.flags & ts.SymbolFlags.Module) || seen.has(target)) return [];
    seen.add(target);
    return checker.getExportsOfModule(target).flatMap((item) => referencedWriters(item, seen));
  }

  return (node: ts.Node): readonly string[] => {
    if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
      return referencedWriters(checker.getSymbolAtLocation(node.name));
    }
    if (ts.isImportClause(node) && node.name) {
      return referencedWriters(checker.getSymbolAtLocation(node.name));
    }

    let moduleSpecifier: ts.Expression | undefined;
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings &&
      ts.isNamespaceImport(node.importClause.namedBindings)
    ) {
      moduleSpecifier = node.moduleSpecifier;
    } else if (ts.isExportDeclaration(node) && (!node.exportClause || ts.isNamespaceExport(node.exportClause))) {
      moduleSpecifier = node.moduleSpecifier;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      moduleSpecifier = node.arguments[0];
    }

    if (!moduleSpecifier || !ts.isStringLiteralLike(moduleSpecifier)) return noWriters;
    const module = checker.getSymbolAtLocation(moduleSpecifier);
    if (!module) return noWriters;
    const cached = namespaceCache.get(module);
    if (cached) return cached;
    const found = referencedWriters(module);
    namespaceCache.set(module, found);
    return found;
  };
}

function verifyBoundary(program: ts.Program, root: string, boundary: StateWriteBoundary): string[] {
  const checker = program.getTypeChecker();
  const table = `${boundary.schema}.${boundary.table}`;
  const tableSource = program.getSourceFile(path.join(root, boundary.tableSource));
  const writerSource = program.getSourceFile(path.join(root, boundary.writerFile));
  const tableSymbol = tableSource && exportedSymbol(checker, tableSource, boundary.tableExport);
  if (!tableSymbol) return [`${table}: fix the missing table export in ${boundary.tableSource}`];
  if (!writerSource) return [`${table}: fix the missing writer file ${boundary.writerFile}`];

  const problems: string[] = [];
  const writers = new Map<ts.Symbol, string>();
  const importers = new Map<string, Set<string>>();
  const writtenBy = new Set<string>();
  for (const name of Object.keys(boundary.writers)) {
    const symbol = exportedSymbol(checker, writerSource, name);
    if (symbol) writers.set(symbol, name);
    else problems.push(`${table}: restore ${name} or remove its stale writer row`);
    importers.set(name, new Set());
  }

  const rawWrites = sqlWrites(boundary.schema, boundary.table);
  const imports = importedWriters(checker, writers);
  for (const source of program.getSourceFiles()) {
    const file = path.relative(root, source.fileName).split(path.sep).join('/');
    function visit(node: ts.Node, owner?: string): void {
      const method = ts.isCallExpression(node) ? memberName(node.expression) : undefined;
      const arg = ts.isCallExpression(node) ? node.arguments[0] : undefined;
      const drizzleWrite = (method === 'update' || method === 'delete') && arg &&
        tableArgumentSymbol(checker, arg) === tableSymbol;
      if (drizzleWrite || rawWrites(node)) {
        if (file === boundary.writerFile && owner) writtenBy.add(owner);
        else if (!boundary.writeExceptions.includes(file)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          problems.push(`${file}:${line + 1}: route the ${table} write through a listed writer in ${boundary.writerFile}`);
        }
      }

      for (const writer of imports(node)) importers.get(writer)?.add(file);
      ts.forEachChild(node, (child) => visit(child, owner));
    }

    for (const statement of source.statements) {
      // A repo writer is declared as a top-level function or exported variable.
      let owner: string | undefined;
      if (source === writerSource && ts.isFunctionDeclaration(statement) && statement.name) {
        const symbol = checker.getSymbolAtLocation(statement.name);
        if (symbol) owner = writers.get(symbol);
      }
      if (source === writerSource && ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const symbol = checker.getSymbolAtLocation(declaration.name);
          visit(declaration, symbol && writers.get(symbol));
        }
      } else visit(statement, owner);
    }
  }

  for (const [name, expected] of Object.entries(boundary.writers)) {
    if (!writtenBy.has(name)) problems.push(`${table}: restore the write in ${name} or remove its stale writer row`);
    const actual = importers.get(name) ?? new Set<string>();
    for (const file of actual) {
      if (!expected.includes(file)) problems.push(`${file}: remove the import or re-export of ${name}; use the owning module's application seam`);
    }
    for (const file of expected) {
      if (!actual.has(file)) problems.push(`${file}: restore the import of ${name} or remove this stale importer row`);
    }
  }
  return problems.sort();
}

describe('state write boundary (#4031)', () => {
  let program: ts.Program | undefined;
  it.each(boundaries.map((boundary) => [`${boundary.schema}.${boundary.table}`, boundary] as const))(
    'pins %s writes and writer imports',
    (_table, boundary) => {
      // Use product and seed sources as roots so both scans skip test fixtures
      // while the checker can still follow local schema and writer re-exports.
      program ??= ts.createProgram(
        ts.sys.readDirectory(SRC, ['.ts', '.tsx', '.mts', '.cts'], ['**/__tests__/**', '**/test-support/**']),
        compilerOptions,
      );
      expect(verifyBoundary(program, SRC, boundary)).toEqual([]);
    },
    SOURCE_SCAN_TIMEOUT_MS,
  );
});
