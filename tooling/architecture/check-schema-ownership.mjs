// Rule 13 identity comes from the pinned Drizzle declarations.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const OPTIONS = {
  allowJs: true,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  target: ts.ScriptTarget.ES2022,
  strict: true,
  skipLibCheck: true,
  types: [],
};
const WRITE_METHODS = new Set(['insert', 'update', 'delete']);
const SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?(?:("[\w$]+"|[a-z_][\w$]*)\s*\.\s*("[\w$]+"|[a-z_][\w$]*)|\uE000(\d+)\uE000)/gi;

function propertyName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function fromDrizzle(declaration) {
  return declaration?.getSourceFile().fileName.includes('/node_modules/drizzle-orm/');
}

function identifier(text) {
  return text.startsWith('"') ? text.slice(1, -1) : text.toLowerCase();
}

function createProgram(files, fixtureDependencies) {
  const host = ts.createCompilerHost(OPTIONS);
  const cache = ts.createModuleResolutionCache(
    host.getCurrentDirectory(),
    host.getCanonicalFileName,
    OPTIONS,
  );
  const resolve = (name, file, mode) => {
    const resolveFrom = (from) =>
      ts.resolveModuleName(name, from, OPTIONS, host, cache, undefined, mode);
    const result = resolveFrom(file);
    if (!fixtureDependencies || result.resolvedModule || ts.isExternalModuleNameRelative(name))
      return result;
    return resolveFrom(join(fixtureDependencies, 'src', 'fixture.ts'));
  };
  if (fixtureDependencies) {
    // Resolve fixture-relative imports in the fixture, with installed packages as a fallback.
    host.resolveModuleNameLiterals = (literals, file, _redirect, options, source) =>
      literals.map((literal) =>
        resolve(literal.text, file, ts.getModeForUsageLocation(source, literal, options)),
      );
  }
  return { program: ts.createProgram(files, OPTIONS, host), resolve };
}

export function collectSchemaAccess({
  schemaFiles,
  moduleFiles,
  moduleOf,
  dbClient,
  owners,
  pathOf,
  fixtureDependencies,
  error,
}) {
  const files = [...schemaFiles, ...moduleFiles];
  if (existsSync(dbClient)) files.push(dbClient);
  const { program, resolve } = createProgram(files, fixtureDependencies);
  const checker = program.getTypeChecker();
  const sourceOf = (file) => program.getSourceFile(file);
  const unalias = (symbol) =>
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const propertyType = (type, name) => {
    const symbol = type?.getProperty(name);
    return symbol && checker.getTypeOfSymbol(symbol);
  };

  // A partial dependency install can disable the typed rules while the inventory still passes.
  const client = sourceOf(dbClient);
  for (const name of ['drizzle-orm/node-postgres', 'drizzle-orm/pg-core']) {
    const { resolvedModule } = resolve(name, dbClient, client?.impliedNodeFormat);
    if (!/\.d\.[cm]?ts$/.test(resolvedModule?.resolvedFileName ?? '')) {
      error(
        `${pathOf(dbClient)}: Rule 13 cannot resolve ${name} declarations. Run pnpm install --frozen-lockfile from the workspace root.`,
      );
      return;
    }
  }
  const clientSymbol = client && checker.getSymbolAtLocation(client);
  const db =
    clientSymbol && checker.getExportsOfModule(clientSymbol).find(({ name }) => name === 'Db');
  const dbType = db && checker.getDeclaredTypeOfSymbol(unalias(db));
  const missingMember = [...WRITE_METHODS, 'query'].find(
    (name) => !dbType?.getProperty(name)?.declarations?.some(fromDrizzle),
  );
  const fullSchema = propertyType(dbType, '_')?.getProperty('fullSchema');
  const missing = missingMember ?? (fullSchema ? undefined : '_.fullSchema');
  if (missing) {
    error(
      `${pathOf(dbClient)}: Rule 13 cannot resolve Db.${missing}. Check that the exported Db type carries the Drizzle database declarations and schema.`,
    );
    return;
  }

  const literal = (type) => (type?.isStringLiteral() ? type.value : undefined);
  const ownersByName = new Map();
  for (const table of owners.keys()) {
    const name = table.slice(table.indexOf('.') + 1);
    ownersByName.set(name, [...(ownersByName.get(name) ?? []), table]);
  }

  function* identities(type) {
    for (const part of type?.isUnion() ? type.types : [type]) {
      const meta = propertyType(part, '_');
      const brand = literal(propertyType(meta, 'brand'));
      if (brand !== 'Table' && brand !== 'View') continue;
      const name = literal(propertyType(meta, 'name'));
      if (name === undefined) continue; // Generic PgTable has no relation identity.
      if (brand === 'View') {
        yield { brand, name, tables: ownersByName.get(name) ?? [name] };
      } else {
        const schema = propertyType(meta, 'schema');
        const schemaName =
          literal(schema) ?? (schema?.flags === ts.TypeFlags.Undefined ? 'public' : undefined);
        if (schemaName !== undefined) yield { brand, name, tables: [`${schemaName}.${name}`] };
      }
    }
  }

  function* values(symbol) {
    const target = unalias(symbol);
    if (target?.flags & ts.SymbolFlags.Value) yield target;
  }

  function* exportsOf(symbol) {
    const target = unalias(symbol);
    if (target?.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule)) {
      for (const member of checker.getExportsOfModule(target)) yield* values(member);
    }
  }

  // I1: inventory schema exports, counting re-exports of the same symbol once.
  const relations = new Map();
  const inventoried = new Set();
  const views = new Set();
  for (const file of schemaFiles) {
    for (const target of exportsOf(checker.getSymbolAtLocation(sourceOf(file)))) {
      if (inventoried.has(target)) continue;
      inventoried.add(target);
      for (const { brand, name, tables } of identities(checker.getTypeOfSymbol(target))) {
        if (brand === 'View') {
          if (views.has(name) || tables.length > 1)
            error(`${pathOf(file)}: duplicate view name (${name})`);
          views.add(name);
        }
        // An index re-exports what another file declares, and may be read first.
        const declared = target.declarations?.[0]?.getSourceFile().fileName;
        for (const table of tables) relations.set(table, declared ?? file);
      }
    }
  }

  const accesses = [];
  for (const file of moduleFiles) {
    const source = sourceOf(file);
    const module = moduleOf(file);
    const record = (node, kind, type, { tablesOnly = false } = {}) => {
      for (const { brand, tables } of identities(type)) {
        if (tablesOnly && brand !== 'Table') continue;
        for (const table of tables) note(node, kind, table);
      }
    };
    const note = (node, kind, table) => {
      if (!owners.has(table) || owners.get(table) === module) return;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      accesses.push({ table, module, file: pathOf(file), kind, line: line + 1 });
    };
    const imported = (node, binding) => {
      const target = unalias(checker.getSymbolAtLocation(binding));
      if (target?.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule)) {
        for (const symbol of exportsOf(target)) {
          record(node, 'import', checker.getTypeOfSymbol(symbol));
        }
      } else if (target?.flags & ts.SymbolFlags.Value) {
        record(node, 'import', checker.getTypeOfSymbol(target));
      }
    };
    const scanText = (node, text, spans = []) => {
      for (const [, schema, name, index] of text.matchAll(SQL_WRITE)) {
        if (index === undefined) {
          note(node, 'write', `${identifier(schema)}.${identifier(name)}`);
        } else {
          const span = spans[Number(index)];
          if (span) record(node, 'write', checker.getTypeAtLocation(span.expression));
        }
      }
    };
    const visit = (node) => {
      // I2: imported bindings and relational queries have the same policy.
      if (ts.isImportSpecifier(node) || (ts.isImportClause(node) && node.name)) {
        imported(node, node.name);
      } else if (ts.isExportSpecifier(node) && node.parent.parent.moduleSpecifier) {
        imported(node, node.name);
      } else if (ts.isNamespaceImport(node)) {
        imported(node, node.name);
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        (!node.exportClause || ts.isNamespaceExport(node.exportClause))
      ) {
        imported(node, node.moduleSpecifier);
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        imported(node, node.arguments[0]);
      }

      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const key = propertyName(node);
        const query = node.expression;
        if (key && propertyName(query) === 'query') {
          const receiver = checker.getTypeAtLocation(query.expression);
          const handle = query.questionDotToken ? receiver.getNonNullableType() : receiver;
          if (handle.getProperty('query')?.declarations?.some(fromDrizzle)) {
            const schema = propertyType(propertyType(handle, '_'), 'fullSchema');
            record(node, 'import', propertyType(schema, key));
          }
        }
      }

      // I3: only Drizzle builder calls can charge their first argument as a table write.
      if (
        ts.isCallExpression(node) &&
        node.arguments.length &&
        WRITE_METHODS.has(propertyName(node.expression)) &&
        fromDrizzle(checker.getResolvedSignature(node)?.declaration)
      ) {
        record(node, 'write', checker.getTypeAtLocation(node.arguments[0]), { tablesOnly: true });
      }

      // I4: scan literal text, including typed relations at template interpolation sites.
      if (ts.isStringLiteralLike(node)) scanText(node, node.text);
      else if (ts.isTemplateExpression(node)) {
        const spans = node.templateSpans;
        const text =
          node.head.text + spans.map((span, i) => `\uE000${i}\uE000${span.literal.text}`).join('');
        scanText(node, text, spans);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { relations, accesses };
}
