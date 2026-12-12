// Rule 13 shares one schema inventory and one write scanner between the CLI and module-seams test.
import ts from 'typescript';

const OPTIONS = {
  allowJs: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noLib: true,
  types: [],
};
const WRITE_METHODS = new Set(['insert', 'update', 'delete']);
const SQL_IDENTIFIER = String.raw`(?:"(?:[^"]|"")+"|[a-z_][\w$]*)`;
const SQL_TARGET = String.raw`(?:\0(\d+)\0|(${SQL_IDENTIFIER})(?:\s*\.\s*(${SQL_IDENTIFIER}))?)`;
// Skip quoted SQL text before matching a mutation verb, including literals in SELECT projections.
const FOREIGN_SCHEMA_WRITE = new RegExp(
  String.raw`'(?:''|[^'])*'|"(?:""|[^"])*"|\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?${SQL_TARGET}`,
  'gi',
);

function propertyName(node) {
  if (!node) return undefined;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function unwrap(expression) {
  let node = expression;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isTypeAssertionExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function declarationInitializer(node) {
  if (node && ts.isVariableDeclaration(node) && node.initializer) return unwrap(node.initializer);
  return undefined;
}

function drizzleFactory(node, checker) {
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee)) {
    const namespace = checker.getSymbolAtLocation(callee.expression)?.declarations?.[0];
    if (
      namespace &&
      ts.isNamespaceImport(namespace) &&
      namespace.parent.parent.moduleSpecifier.text === 'drizzle-orm/pg-core'
    ) {
      return callee.name.text;
    }
  }
  const declaration = checker.getSymbolAtLocation(callee)?.declarations?.[0];
  if (!declaration || !ts.isImportSpecifier(declaration)) return undefined;
  const importedFrom = declaration.parent.parent.parent.moduleSpecifier;
  if (importedFrom.text !== 'drizzle-orm/pg-core') return undefined;
  return (declaration.propertyName ?? declaration.name).text;
}

function relationName(initializer, checker) {
  let node = initializer;
  // Views can chain .with().as() on the declaration. Follow the receiver to .view().
  while (node && ts.isCallExpression(node)) {
    const callee = node.expression;
    const name = node.arguments[0];
    const factory = drizzleFactory(node, checker);
    if (factory === 'pgTable' || factory === 'pgView') {
      return name && ts.isStringLiteralLike(name) ? `public.${name.text}` : null;
    }
    if (!ts.isPropertyAccessExpression(callee)) break;
    if (callee.name.text === 'table' || callee.name.text === 'view') {
      let schemaSymbol = checker.getSymbolAtLocation(callee.expression);
      if (schemaSymbol && schemaSymbol.flags & ts.SymbolFlags.Alias) {
        schemaSymbol = checker.getAliasedSymbol(schemaSymbol);
      }
      const schema = declarationInitializer(schemaSymbol?.valueDeclaration);
      const schemaName = schema?.arguments?.[0];
      if (
        schema &&
        drizzleFactory(schema, checker) === 'pgSchema' &&
        name &&
        ts.isStringLiteralLike(name) &&
        schemaName &&
        ts.isStringLiteralLike(schemaName)
      ) {
        return `${schemaName.text}.${name.text}`;
      }
      return null;
    }
    node = callee.expression;
  }
  return undefined;
}

function createSchemaProgram(rootNames, sourceFiles, root) {
  // Resolve only relative imports within this checkout's backend source.
  // Binding symbols needs neither node_modules nor a typecheck.
  const host = ts.createCompilerHost(OPTIONS);
  host.getCurrentDirectory = () => root;
  const readFile = host.readFile;
  host.fileExists = (path) => sourceFiles.has(path);
  host.readFile = (path) => (sourceFiles.has(path) ? readFile(path) : undefined);
  const cache = ts.createModuleResolutionCache(root, host.getCanonicalFileName, OPTIONS);
  const resolveModule = (specifier, importer) =>
    specifier.startsWith('.')
      ? ts.resolveModuleName(specifier, importer, OPTIONS, host, cache).resolvedModule
      : undefined;
  host.resolveModuleNameLiterals = (literals, importer) =>
    literals.map(({ text }) => ({ resolvedModule: resolveModule(text, importer) }));
  return { program: ts.createProgram(rootNames, OPTIONS, host), resolveModule };
}

function importLiteral(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  ) {
    return node.arguments[0];
  }
  return undefined;
}

function selectedImports(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return [];
    const names = clause.name ? ['default'] : [];
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      return names.concat(
        clause.namedBindings.elements.map((element) => (element.propertyName ?? element.name).text),
      );
    }
    return clause.namedBindings ? undefined : names;
  }
  if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
    return node.exportClause.elements.map((element) => (element.propertyName ?? element.name).text);
  }
  return undefined; // Namespace or star: every exported table is accessible.
}

function sqlIdentifier(text) {
  return text.startsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : text.toLowerCase();
}

function sqlText(node) {
  if (ts.isStringLiteralLike(node)) return { text: node.text, expressions: [] };
  if (!ts.isTemplateExpression(node)) return undefined;
  const expressions = node.templateSpans.map((span) => span.expression);
  const text = node.templateSpans.reduce(
    (sql, span, index) => `${sql}\0${index}\0${span.literal.text}`,
    node.head.text,
  );
  return { text, expressions };
}

export function collectSchemaAccess({
  root,
  schemaFiles,
  moduleFiles,
  sourceFiles,
  moduleOf,
  pathOf,
  error,
}) {
  const { program, resolveModule } = createSchemaProgram(
    [...schemaFiles, ...moduleFiles],
    new Set(sourceFiles),
    root,
  );
  const checker = program.getTypeChecker();
  const relations = new Map();
  const declarations = new Map();
  for (const file of schemaFiles) {
    const source = program.getSourceFile(file);
    const visit = (node) => {
      const name = relationName(declarationInitializer(node), checker);
      if (name === null) error(`${pathOf(file)}: schema and table names must be string literals`);
      if (name) {
        if (relations.has(name)) error(`${pathOf(file)}: duplicate declaration for ${name}`);
        relations.set(name, file);
        declarations.set(node, name);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  function* tablesOfSymbol(symbol, seen = new Set()) {
    if (!symbol || seen.has(symbol)) return;
    seen.add(symbol);
    if (symbol.flags & ts.SymbolFlags.Alias) {
      yield* tablesOfSymbol(checker.getAliasedSymbol(symbol), seen);
      return;
    }
    const declaration = symbol.valueDeclaration;
    const table = declarations.get(declaration);
    if (table) yield table;
    else if (declaration && ts.isExportAssignment(declaration)) {
      yield* tablesOfExpression(declaration.expression, seen);
    } else if (
      declaration &&
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent)
    ) {
      const receiver = declarationInitializer(declaration.parent.parent);
      const name = declaration.propertyName ?? declaration.name;
      if (receiver && (ts.isIdentifier(name) || ts.isStringLiteralLike(name))) {
        yield* tablesOfMember(receiver, name.text, seen);
      }
    } else if (declarationInitializer(declaration)) {
      yield* tablesOfExpression(declaration.initializer, seen);
    } else if (symbol.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule)) {
      for (const member of checker.getExportsOfModule(symbol)) yield* tablesOfSymbol(member, seen);
    }
  }

  function* tablesOfExpression(expression, seen) {
    if (!expression) return;
    const node = unwrap(expression);
    if (ts.isConditionalExpression(node)) {
      yield* tablesOfExpression(node.whenTrue, seen);
      yield* tablesOfExpression(node.whenFalse, seen);
      return;
    }
    const name = propertyName(node);
    if (name) yield* tablesOfMember(node.expression, name, seen);
    else yield* tablesOfSymbol(checker.getSymbolAtLocation(node), seen);
  }

  function* tablesOfMember(expression, name, seen) {
    let receiver = unwrap(expression);
    const member = checker.getTypeAtLocation(receiver).getProperty(name);
    if (member) {
      yield* tablesOfSymbol(member, seen);
      return;
    }
    // A literal dynamic import or require can lack namespace types in this program.
    if (ts.isIdentifier(receiver)) {
      receiver = declarationInitializer(checker.getSymbolAtLocation(receiver)?.valueDeclaration);
    }
    if (receiver && importLiteral(receiver)) {
      yield* importedTables(receiver, receiver.getSourceFile(), [name]);
    }
  }

  function* importedTables(node, source, names) {
    const literal = importLiteral(node);
    if (!literal || !ts.isStringLiteralLike(literal)) return;
    const resolved = resolveModule(literal.text, source.fileName);
    const target = resolved && program.getSourceFile(resolved.resolvedFileName);
    const symbol = target && checker.getSymbolAtLocation(target);
    if (!symbol) return;
    for (const member of checker.getExportsOfModule(symbol)) {
      if (!names || names.includes(member.name)) yield* tablesOfSymbol(member);
    }
  }

  const unqualified = new Map();
  for (const table of relations.keys()) {
    const name = table.slice(table.indexOf('.') + 1);
    if (!unqualified.has(name)) unqualified.set(name, []);
    unqualified.get(name).push(table);
  }

  function* sqlWrites(node) {
    const sql = sqlText(node);
    if (!sql) return;
    for (const [, index, first, second] of sql.text.matchAll(FOREIGN_SCHEMA_WRITE)) {
      if (index !== undefined) yield* tablesOfExpression(sql.expressions[Number(index)]);
      else if (second) {
        const table = `${sqlIdentifier(first)}.${sqlIdentifier(second)}`;
        if (relations.has(table)) yield table;
      } else if (first) {
        yield* unqualified.get(sqlIdentifier(first)) ?? [];
      }
    }
  }

  const accesses = [];
  for (const file of moduleFiles) {
    const source = program.getSourceFile(file);
    const module = moduleOf(file);
    const record = (node, kind, tables) => {
      for (const table of new Set(tables)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        accesses.push({ table, module, file: pathOf(file), kind, line });
      }
    };
    const visit = (node) => {
      if (declarations.size && importLiteral(node)) {
        record(node, 'import', importedTables(node, source, selectedImports(node)));
      } else if (ts.isExportSpecifier(node) && !node.parent.parent.moduleSpecifier) {
        record(node, 'import', tablesOfSymbol(checker.getExportSpecifierLocalTargetSymbol(node)));
      }
      if (ts.isCallExpression(node) && WRITE_METHODS.has(propertyName(node.expression))) {
        record(node, 'write', tablesOfExpression(node.arguments[0]));
      }
      if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
        record(node, 'write', sqlWrites(node));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { relations, accesses };
}
