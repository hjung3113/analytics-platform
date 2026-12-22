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

function unparenthesized(node) {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

function unwrap(node) {
  let inner = node;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isTypeAssertionExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isNonNullExpression(inner)
  )
    inner = inner.expression;
  return inner;
}

function templateText(node) {
  return (
    node.head.text +
    node.templateSpans.map((span, i) => `\uE000${i}\uE000${span.literal.text}`).join('')
  );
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
  const scanned = new Set(moduleFiles.map((file) => program.getSourceFile(file)));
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

  const members = (type) => (type?.isUnion() ? type.types : [type]);

  // The relations a type names. A Drizzle builder writes tables only, so `tablesOnly` leaves views out.
  function* identities(type, { tablesOnly = false } = {}) {
    for (const part of members(type)) {
      const meta = propertyType(part, '_');
      const brand = literal(propertyType(meta, 'brand'));
      if (brand !== 'Table' && (brand !== 'View' || tablesOnly)) continue;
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

  // True when `visit` records every member of the parameter's type at this write: the site is in a scanned module, the
  // parameter is written as it is, and `identities` yields each member. The declared and narrowed types are trusted.
  function isRecordedAtSite(expression, options) {
    if (!scanned.has(expression.getSourceFile())) return false;
    if (unparenthesized(expression) !== unwrap(expression)) return false;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(expression));
    return members(type).every((part) => !identities(part, options).next().done);
  }

  // The function a call names, from its symbol: resolving every call's signature costs too much.
  function calleeOf(call) {
    const called = unwrap(call.expression);
    let name = called;
    if (ts.isPropertyAccessExpression(called)) name = called.name;
    else if (propertyName(called) !== undefined) name = called.argumentExpression;
    for (const declaration of unalias(checker.getSymbolAtLocation(name))?.declarations ?? []) {
      const callee = declaration.initializer ? unwrap(declaration.initializer) : declaration;
      if (ts.isFunctionLike(callee) && callee.body) return callee;
    }
    return undefined;
  }

  // The expressions a node writes to, each with the `identities` options of its kind of write. When a function writes a
  // table it received and that site does not record it, the call that hands it the table is the write.
  function* writeTargets(node, isCandidate, active) {
    if (ts.isTemplateExpression(node)) {
      for (const [, , , index] of templateText(node).matchAll(SQL_WRITE)) {
        const span = index === undefined ? undefined : node.templateSpans[Number(index)];
        if (span) yield { expression: span.expression };
      }
      return;
    }
    if (!ts.isCallExpression(node) || !node.arguments.length) return;
    // I3: only Drizzle builder calls can charge their first argument as a table write.
    if (
      WRITE_METHODS.has(propertyName(node.expression)) &&
      fromDrizzle(checker.getResolvedSignature(node)?.declaration)
    ) {
      yield { expression: node.arguments[0], options: { tablesOnly: true } };
      return;
    }
    if (!node.arguments.some(isCandidate)) return;
    const callee = calleeOf(node);
    if (!callee) return;
    const written = writtenParameters(callee, active);
    for (const [index, expression] of node.arguments.entries()) {
      if (written.has(index)) yield { expression };
    }
  }

  const parameterCache = new Map();
  function writtenParameters(callee, active = new Set()) {
    const cached = parameterCache.get(callee);
    if (cached) return cached;
    const written = new Set();
    if (active.has(callee)) return written;
    const nested = new Set(active).add(callee);
    const parameterIndex = (expression) => {
      const declaration = checker.getSymbolAtLocation(unwrap(expression))?.valueDeclaration;
      return declaration ? callee.parameters.indexOf(declaration) : -1;
    };
    const walk = (node) => {
      const isParameter = (arg) => parameterIndex(arg) >= 0;
      for (const { expression, options } of writeTargets(node, isParameter, nested)) {
        const index = parameterIndex(expression);
        if (index >= 0 && !isRecordedAtSite(expression, options)) written.add(index);
      }
      ts.forEachChild(node, walk);
    };
    walk(callee.body);
    // A result found inside a call cycle can be partial, so only an outermost one is kept.
    if (active.size === 0) parameterCache.set(callee, written);
    return written;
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
    const record = (node, kind, type, options) => {
      for (const { tables } of identities(type, options)) {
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
    const scanText = (node, text) => {
      for (const [, schema, name, index] of text.matchAll(SQL_WRITE)) {
        if (index === undefined) note(node, 'write', `${identifier(schema)}.${identifier(name)}`);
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

      for (const { expression, options } of writeTargets(node, () => true))
        record(node, 'write', checker.getTypeAtLocation(expression), options);

      // I4: scan literal text for qualified names; writeTargets reads the interpolated relations.
      if (ts.isStringLiteralLike(node)) scanText(node, node.text);
      else if (ts.isTemplateExpression(node)) scanText(node, templateText(node));
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { relations, accesses };
}
