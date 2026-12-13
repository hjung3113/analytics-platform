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
  includeInserts?: boolean;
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
  {
    schema: 'voc',
    table: 'vocs',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocs',
    writerFile: 'modules/voc/repo.ts',
    includeInserts: true,
    writers: {
      insertVoc: ['modules/voc/commands/create.ts'],
      updateVocDescriptionFields: ['modules/voc/commands/edit-description.ts'],
      updateVocReporterStatus: ['modules/voc/conversation-service.ts'],
      updateVocTriage: ['modules/voc/commands/update-triage.ts'],
    },
    // The dev seed inserts and refreshes fixture VOCs outside product commands.
    writeExceptions: ['seed/voc-fixtures.ts'],
  },
  {
    schema: 'voc',
    table: 'voc_recommendation_decisions',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocRecommendationDecisions',
    writerFile: 'modules/voc/recommendations/repo.ts',
    includeInserts: true,
    writers: {
      insertRecommendationDismissal: ['modules/voc/recommendations/service.ts'],
      upsertRecommendationConfirmation: ['modules/voc/recommendations/service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'public_update_review_candidates',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'publicUpdateReviewCandidates',
    writerFile: 'modules/voc/public-update-review-candidates/repo.ts',
    includeInserts: true,
    writers: {
      insertPublicUpdateReviewCandidate: ['modules/voc/public-update-review-candidates/service.ts'],
      actionPublicUpdateReviewCandidate: ['modules/voc/public-update-review-candidates/review-service.ts'],
      dismissPublicUpdateReviewCandidate: ['modules/voc/public-update-review-candidates/review-service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'voc_attachments',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocAttachments',
    writerFile: 'modules/attachments/repo.ts',
    includeInserts: true,
    writers: {
      insertAttachment: ['modules/attachments/service.ts'],
      linkAttachments: [
        'modules/attachments/index.ts',
        'modules/log-knowledge/repositories/item-attachments.ts',
        'modules/log-lifecycle/project-material-actions.ts',
        'modules/log-lifecycle/repositories/validation-issue-attachments.ts',
        'modules/log-lifecycle/round-actions.ts',
        'modules/voc/commands/create.ts',
        'modules/voc/commands/edit-description.ts',
        'modules/voc/conversation-service.ts',
      ],
      eraseLinkedAttachment: ['modules/attachments/delete-parent-file.ts'],
      claimUnlinkedAttachment: [
        'modules/attachments/index.ts',
        'modules/core/jobs/purge-unlinked-attachments.ts',
      ],
      deleteClaimedUnlinkedAttachment: [
        'modules/attachments/index.ts',
        'modules/core/jobs/purge-unlinked-attachments.ts',
      ],
      markAttachmentBytesErased: [
        'modules/attachments/index.ts',
        'modules/core/jobs/purge-unlinked-attachments.ts',
      ],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'voc_cluster_suggestions',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocClusterSuggestions',
    writerFile: 'modules/voc/cluster-suggestions/repo.ts',
    includeInserts: true,
    writers: {
      discardSuggestion: ['modules/voc/cluster-suggestions/service.ts'],
      confirmSuggestion: ['modules/voc/cluster-suggestions/service.ts'],
      restoreSuggestion: ['modules/voc/cluster-suggestions/service.ts'],
      upsertPendingSuggestion: ['modules/voc/jobs/cluster-suggestions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'voc_similarity_preview_requests',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocSimilarityPreviewRequests',
    writerFile: 'modules/voc/similarity-preview/repo.ts',
    includeInserts: true,
    writers: {
      reserve: ['modules/voc/similarity-preview/service.ts'],
      complete: ['modules/voc/similarity-preview/service.ts'],
      cleanupPreview: ['modules/voc/similarity-preview/cleanup.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'no_follow_up_decisions',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocNoFollowUpDecisions',
    writerFile: 'modules/voc/no-follow-up-repository.ts',
    includeInserts: true,
    writers: {
      recordVocNoFollowUp: ['modules/voc/commands/no-follow-up.ts'],
      withdrawVocNoFollowUp: ['modules/voc/commands/no-follow-up.ts'],
    },
    writeExceptions: [],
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

function sqlStringArgument(checker: ts.TypeChecker, arg: ts.Expression): ts.Expression | undefined {
  if (!ts.isIdentifier(arg)) return arg;

  const declaration = checker.getSymbolAtLocation(arg)?.valueDeclaration;
  if (declaration && ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent) && declaration.parent.flags & ts.NodeFlags.Const
  ) {
    return declaration.initializer;
  }
  return undefined;
}

function sqlWrites(checker: ts.TypeChecker, boundary: StateWriteBoundary, tableSymbol: ts.Symbol) {
  const { schema, table, includeInserts } = boundary;
  const qualifiedName = `(?:"${schema}"|${schema})\\s*\\.\\s*(?:"${table}"|${table})`;
  const writeVerbs = includeInserts ? 'UPDATE|DELETE\\s+FROM|INSERT\\s+INTO' : 'UPDATE|DELETE\\s+FROM';
  const write = new RegExp(
    `\\b(?:${writeVerbs})\\s+${qualifiedName}(?![\\w$"])`,
    'i',
  );

  return (node: ts.Node, method: string | undefined, arg: ts.Expression | undefined): boolean => {
    const taggedSql = ts.isTaggedTemplateExpression(node) && ts.isIdentifier(node.tag) && node.tag.text === 'sql';
    let sql: ts.Expression | undefined;
    if (taggedSql) {
      sql = node.template;
    } else if (arg && ts.isCallExpression(node)) {
      const callee = node.expression;
      const rawSql = method === 'raw' && ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) && callee.expression.text === 'sql';
      if (method === 'query' || method === 'execute' || rawSql) {
        sql = sqlStringArgument(checker, arg);
      }
    }
    if (!sql) return false;

    let text: string;
    if (ts.isStringLiteralLike(sql)) text = sql.text;
    else if (ts.isTemplateExpression(sql)) {
      text = sql.head.text;
      for (const span of sql.templateSpans) {
        // Drizzle renders a schema table as a qualified identifier. Keep every other hole opaque.
        const tableHole = taggedSql && tableArgumentSymbol(checker, span.expression) === tableSymbol;
        text += (tableHole ? `"${schema}"."${table}"` : '\0') + span.literal.text;
      }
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

  const rawWrites = sqlWrites(checker, boundary, tableSymbol);
  const imports = importedWriters(checker, writers);
  for (const source of program.getSourceFiles()) {
    const file = path.relative(root, source.fileName).split(path.sep).join('/');
    function visit(node: ts.Node, owner?: string): void {
      const method = ts.isCallExpression(node) ? memberName(node.expression) : undefined;
      const arg = ts.isCallExpression(node) ? node.arguments[0] : undefined;
      const drizzleWrite = (method === 'update' || method === 'delete' ||
        (boundary.includeInserts && method === 'insert')) && arg &&
        tableArgumentSymbol(checker, arg) === tableSymbol;
      if (drizzleWrite || rawWrites(node, method, arg)) {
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

describe('state write boundary SQL scan', () => {
  const boundary: StateWriteBoundary = {
    schema: 'finding',
    table: 'findings',
    tableSource: 'schema.ts',
    tableExport: 'findings',
    writerFile: 'schema.ts',
    writers: {},
    writeExceptions: [],
  };
  const boundaryWithInserts = { ...boundary, includeInserts: true };

  it.each([
    ['UPDATE with a direct table import', 'sql`UPDATE ${findings} SET status = ${status}`', true],
    ['DELETE with an aliased table import', 'sql`DELETE FROM ${aliasedFindings}`', true],
    ['UPDATE with a namespace table import', 'sql`UPDATE ${schema.findings} SET status = ${status}`', true],
    ['DELETE with a namespace element access', 'sql`DELETE FROM ${schema["findings"]}`', true],
    ['a table interpolation in a read', 'sql`SELECT * FROM ${findings} FOR UPDATE`', false],
    ['a different table symbol', 'sql`DELETE FROM ${schema.other}`', false],
    ['a diagnostic error', "throw new Error('Could not update finding.findings')", false],
    ['a diagnostic log', 'logger.error(`Could not update finding.findings: ${reason}`)', false],
    ['an unused SQL string', "const statement = 'DELETE FROM finding.findings'", false],
    ['a Drizzle tag with literal SQL', 'sql`UPDATE finding.findings SET status = ${status}`', true],
    ['a query string', 'pool.query(\'DELETE FROM "finding"."findings"\')', true],
    ['an execute template', 'db.execute(`UPDATE finding.findings SET status = ${status}`)', true],
    ['a query const', "const statement = 'DELETE FROM finding.findings'; pool.query(statement)", true],
    ['an execute const', 'const statement = `DELETE FROM finding.findings WHERE id = ${id}`; db.execute(statement)', true],
    ['a Drizzle raw string', "db.execute(sql.raw('DELETE FROM finding.findings'))", true],
    ['INSERT with a table import', 'sql`INSERT INTO ${findings} DEFAULT VALUES`', true, boundaryWithInserts],
    ['INSERT after a SQL line comment', 'sql`-- Seed a row\nINSERT INTO finding.findings DEFAULT VALUES`', true, boundaryWithInserts],
    ['an INSERT query const', `const statement = 'INSERT INTO "finding"."findings" DEFAULT VALUES'; pool.query(statement)`, true, boundaryWithInserts],
    ['an INSERT execute template', 'db.execute(`INSERT INTO finding.findings VALUES (${id})`)', true, boundaryWithInserts],
    ['an INSERT raw string', "db.execute(sql.raw('INSERT INTO finding.findings DEFAULT VALUES'))", true, boundaryWithInserts],
    ['a diagnostic INSERT string', "logger.error('INSERT INTO finding.findings failed')", false, boundaryWithInserts],
    ['an INSERT in a SQL line comment', 'sql`-- INSERT INTO finding.findings DEFAULT VALUES\nSELECT 1`', false, boundaryWithInserts],
    ['an INSERT for a boundary that only pins updates and deletes', 'sql`INSERT INTO finding.findings DEFAULT VALUES`', false],
  ] as const)('scans %s', (_label, code, writes, scanBoundary: StateWriteBoundary = boundary) => {
    const sources = new Map([
      [path.join(SRC, boundary.tableSource), 'export const findings = {}; export const other = {};'],
      [path.join(SRC, 'consumer.ts'), `
        import { sql } from 'drizzle-orm';
        import { findings, findings as aliasedFindings } from './schema.js';
        import * as schema from './schema.js';
        ${code}
      `],
    ]);
    const host = ts.createCompilerHost(compilerOptions);
    const fileExists = host.fileExists;
    host.fileExists = (file) => sources.has(file) || fileExists(file);
    host.getSourceFile = (file, languageVersion) => {
      const source = sources.get(file);
      return source === undefined ? undefined : ts.createSourceFile(file, source, languageVersion);
    };
    const program = ts.createProgram([...sources.keys()], compilerOptions, host);

    expect(verifyBoundary(program, SRC, scanBoundary)).toEqual(
      writes ? [expect.stringContaining('route the finding.findings write')] : [],
    );
  });
});
