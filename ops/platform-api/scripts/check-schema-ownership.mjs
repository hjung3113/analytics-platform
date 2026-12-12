// Rule 13 inventory and access checks for the boundary CLI and its fixtures.
import ts from 'typescript';

const OPTIONS = {
  allowJs: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noLib: true,
  types: [],
};
const WRITE_METHODS = new Set(['insert', 'update', 'delete']);
const RELATION_FACTORIES = new Set(['pgTable', 'pgView', 'pgTableCreator', 'pgMaterializedView']);
const READ_METHODS = new Set([
  'from',
  'innerJoin',
  'leftJoin',
  'rightJoin',
  'fullJoin',
  'crossJoin',
]);
const SELECT_METHODS = new Set(['select', 'selectDistinct', 'selectDistinctOn']);
const DB_HANDLES = new Set(['db', 'tx', 'savepoint', 'trx']);
const PG_HANDLES = new Set(['pool', 'client', 'canceller']);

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

function importedMember(node, checker, moduleName) {
  if (propertyName(node)) {
    const namespace = checker.getSymbolAtLocation(node.expression)?.declarations?.[0];
    if (
      namespace &&
      ts.isNamespaceImport(namespace) &&
      namespace.parent.parent.moduleSpecifier.text === moduleName
    ) {
      return propertyName(node);
    }
  }
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
  if (!declaration || !ts.isImportSpecifier(declaration)) return undefined;
  const importedFrom = declaration.parent.parent.parent.moduleSpecifier;
  if (importedFrom.text !== moduleName) return undefined;
  return (declaration.propertyName ?? declaration.name).text;
}

function pgFactory(node, checker) {
  return importedMember(node, checker, 'drizzle-orm/pg-core');
}

function isPgSchema(expression, checker) {
  if (ts.isCallExpression(expression))
    return pgFactory(expression.expression, checker) === 'pgSchema';
  let symbol = checker.getSymbolAtLocation(expression);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = declarationInitializer(symbol?.valueDeclaration);
  return (
    declaration &&
    ts.isCallExpression(declaration) &&
    pgFactory(declaration.expression, checker) === 'pgSchema'
  );
}

function relationName(initializer, checker, acceptedFactories) {
  let node = initializer;
  // Views can chain .with().as() on the declaration. Follow the receiver to .view().
  while (node && ts.isCallExpression(node)) {
    const callee = node.expression;
    const name = node.arguments[0];
    const factory = pgFactory(callee, checker);
    if (factory === 'pgTable' || factory === 'pgView') {
      acceptedFactories.add(callee);
      return name && ts.isStringLiteralLike(name) ? `public.${name.text}` : null;
    }
    const member = propertyName(callee);
    if (!member) break;
    if (member === 'table' || member === 'view') {
      acceptedFactories.add(callee);
      let schemaSymbol = checker.getSymbolAtLocation(callee.expression);
      if (schemaSymbol && schemaSymbol.flags & ts.SymbolFlags.Alias) {
        schemaSymbol = checker.getAliasedSymbol(schemaSymbol);
      }
      const schema = declarationInitializer(schemaSymbol?.valueDeclaration);
      const schemaName = schema?.arguments?.[0];
      if (
        schema &&
        isPgSchema(callee.expression, checker) &&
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

// PostgreSQL lexemes needed to read relation targets. Comments and string data
// never become keywords; quoted identifiers preserve case and embedded quotes.
function* sqlTokens(text) {
  const lexeme =
    /\s+|--[^\r\n]*|\/\*|(?:[eE])?'|\$(?:[a-zA-Z_][\w]*)?\$|"(?:""|[^"])*"|\0(\d+)\0|[a-zA-Z_][\w$]*|./gsy;
  for (let match = lexeme.exec(text); match; match = lexeme.exec(text)) {
    const [token, parameter] = match;
    if (/^\s|^--/.test(token)) continue;
    if (token === '/*') {
      let depth = 1;
      while (depth && lexeme.lastIndex < text.length) {
        const pair = text.slice(lexeme.lastIndex, lexeme.lastIndex + 2);
        if (pair === '/*') depth++;
        if (pair === '*/') depth--;
        lexeme.lastIndex += pair === '/*' || pair === '*/' ? 2 : 1;
      }
    } else if (token.endsWith("'")) {
      while (lexeme.lastIndex < text.length) {
        const character = text[lexeme.lastIndex++];
        if (character === '\\' && token.length > 1) lexeme.lastIndex++;
        if (character !== "'") continue;
        if (text[lexeme.lastIndex] !== "'") break;
        lexeme.lastIndex++;
      }
      yield { kind: 'literal' };
    } else if (token.startsWith('$') && token.endsWith('$') && token.length > 1) {
      const end = text.indexOf(token, lexeme.lastIndex);
      lexeme.lastIndex = end < 0 ? text.length : end + token.length;
      yield { kind: 'literal' };
    } else if (parameter !== undefined) {
      yield { kind: 'parameter', index: Number(parameter) };
    } else if (token.startsWith('"') && token.length > 1) {
      yield { kind: 'quoted', name: token.slice(1, -1).replaceAll('""', '"') };
    } else if (/^[a-z_]/i.test(token)) {
      yield { kind: 'word', name: token.toLowerCase() };
    } else {
      yield { kind: token };
    }
  }
}

function sqlTargets(tokens) {
  const targets = new Map();
  const word = (index) => (tokens[index]?.kind === 'word' ? tokens[index].name : undefined);
  for (let index = 0; index < tokens.length; index++) {
    const verb = word(index);
    let target = index + 1;
    let write = false;
    switch (verb) {
      case 'insert':
      case 'merge':
      case 'delete':
        if (word(target) !== (verb === 'delete' ? 'from' : 'into')) continue;
        target++;
        write = true;
        break;
      case 'update':
        // SELECT row locks and INSERT's ON CONFLICT clause have no UPDATE target.
        if (['for', 'key', 'do'].includes(word(index - 1))) continue;
        write = true;
        break;
      case 'truncate':
        if (word(target) === 'table') target++;
        write = true;
        break;
      case 'from':
      case 'join':
      case 'using':
        if (targets.has(target)) continue;
        break;
      default:
        continue;
    }
    if (word(target) === 'only') target++;
    while (tokens[target]) {
      targets.set(target, write || targets.get(target));
      target++;
      if (tokens[target]?.kind === '.') target += 2;
      if (tokens[target]?.kind === '*') target++;
      if (verb !== 'truncate' || tokens[target]?.kind !== ',') break;
      target++;
      if (word(target) === 'only') target++;
    }
  }
  return targets;
}

function isDbHandle(node) {
  const handle = unwrap(node);
  if (ts.isIdentifier(handle)) return DB_HANDLES.has(handle.text);
  if (ts.isCallExpression(handle)) {
    return propertyName(handle.expression) === 'with' && isDbHandle(handle.expression.expression);
  }
  return DB_HANDLES.has(propertyName(handle));
}

function isMutationReceiver(receiver, call) {
  if (isDbHandle(receiver)) return true;
  // A builder on a differently named handle still has its Drizzle chain.
  return (
    ['values', 'set', 'where', 'returning'].includes(propertyName(call.parent)) &&
    ts.isCallExpression(call.parent.parent)
  );
}

function isReadBuilder(node) {
  const receiver = unwrap(node);
  if (isDbHandle(receiver)) return true;
  if (!ts.isCallExpression(receiver)) return false;
  const method = propertyName(receiver.expression);
  return (
    SELECT_METHODS.has(method) ||
    (READ_METHODS.has(method) && isReadBuilder(receiver.expression.expression))
  );
}

function mutationFields(call, method) {
  const fieldsMethod = method === 'insert' ? 'values' : 'set';
  const chain = call.parent;
  if (propertyName(chain) !== fieldsMethod || !ts.isCallExpression(chain.parent)) return { method };
  const allowedChain = method === 'insert' ? ['returning'] : ['where', 'returning'];
  let result = chain.parent;
  while (result.parent.expression === result && propertyName(result.parent)) {
    if (
      !allowedChain.includes(propertyName(result.parent)) ||
      !ts.isCallExpression(result.parent.parent)
    )
      return { method };
    result = result.parent.parent;
  }
  const payload = chain.parent.arguments[0];
  if (!payload || !ts.isObjectLiteralExpression(payload)) return { method };
  const fields = new Map();
  for (const property of payload.properties) {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property))
      return { method };
    if (!ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name))
      return { method };
    const value = property.initializer;
    fields.set(property.name.text, value && ts.isStringLiteralLike(value) ? value.text : undefined);
  }
  return { method, fields };
}

function reference(node) {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    return !ts.isPropertyAccessExpression(node.parent) || node.parent.name !== node;
  }
  if (!ts.isIdentifier(node)) return false;
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === node;
  if (ts.isDeclarationName(node)) return false;
  return !(
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isNamespaceExport(parent) ||
    ts.isImportClause(parent) ||
    (ts.isBindingElement(parent) && parent.propertyName === node)
  );
}

function expressionPosition(node) {
  let expression = node;
  while (
    expression.parent.expression === expression &&
    unwrap(expression.parent) !== expression.parent
  ) {
    expression = expression.parent;
  }
  return expression;
}

function inType(node) {
  let parent = node.parent;
  while (ts.isQualifiedName(parent) || ts.isPropertyAccessExpression(parent)) {
    parent = parent.parent;
  }
  return ts.isTypeNode(parent);
}

function constantDeclaration(node) {
  return ts.isVariableDeclaration(node) && Boolean(node.parent.flags & ts.NodeFlags.Const);
}

function isStaticNamespaceBinding(node) {
  return (
    constantDeclaration(node) &&
    ts.isObjectBindingPattern(node.name) &&
    node.name.elements.every(
      (element) =>
        !element.dotDotDotToken &&
        ts.isIdentifier(element.name) &&
        (!element.propertyName ||
          ts.isIdentifier(element.propertyName) ||
          ts.isStringLiteralLike(element.propertyName)),
    )
  );
}

export function collectSchemaAccess({
  root,
  schemaFiles,
  moduleFiles,
  sourceFiles,
  moduleOf,
  dbClient,
  owners,
  pathOf,
  error,
}) {
  const { program, resolveModule } = createSchemaProgram(
    [...schemaFiles, ...moduleFiles, ...sourceFiles.filter((file) => file === dbClient)],
    new Set(sourceFiles),
    root,
  );
  const checker = program.getTypeChecker();
  const relations = new Map();
  const declarations = new Map();
  const columns = new Map();
  const relationalTables = new Map();
  const acceptedFactories = new Set();

  function columnsOf(initializer) {
    let node = initializer;
    while (ts.isCallExpression(node)) {
      const method = propertyName(node.expression);
      const factory = pgFactory(node.expression, checker);
      let shape;
      if (
        method === 'table' ||
        method === 'view' ||
        factory === 'pgTable' ||
        factory === 'pgView'
      ) {
        shape = node.arguments[1];
        if (shape && ts.isArrowFunction(shape)) shape = unwrap(shape.body);
      } else if (method === 'as') {
        // The updatable view declares its projected fields in an inline SELECT.
        const definition = node.arguments[0];
        let query = definition && ts.isArrowFunction(definition) && unwrap(definition.body);
        while (query && ts.isCallExpression(query) && propertyName(query.expression)) {
          if (propertyName(query.expression) === 'select') {
            shape = query.arguments[0];
            break;
          }
          query = query.expression.expression;
        }
      }
      if (shape && ts.isObjectLiteralExpression(shape)) {
        return new Set(
          shape.properties.flatMap(({ name }) =>
            name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? [name.text] : [],
          ),
        );
      }
      if (!method) break;
      node = node.expression.expression;
    }
    return new Set();
  }
  for (const file of schemaFiles) {
    const source = program.getSourceFile(file);
    const visit = (node) => {
      const initializer = declarationInitializer(node);
      const name = relationName(initializer, checker, acceptedFactories);
      if (name === null) error(`${pathOf(file)}: schema and table names must be string literals`);
      if (name) {
        if (relations.has(name)) error(`${pathOf(file)}: duplicate declaration for ${name}`);
        relations.set(name, file);
        declarations.set(node, name);
        columns.set(name, columnsOf(initializer));
        // Drizzle relational keys come from the schema object's exported names,
        // which can differ from the SQL relation names.
        if (ts.isIdentifier(node.name)) {
          const tables = relationalTables.get(node.name.text) ?? [];
          tables.push(name);
          relationalTables.set(node.name.text, tables);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (const file of schemaFiles) {
    const visit = (node) => {
      const factoryReference =
        reference(node) &&
        !acceptedFactories.has(node) &&
        (RELATION_FACTORIES.has(pgFactory(node, checker)) ||
          (['table', 'view', 'materializedView'].includes(propertyName(node)) &&
            isPgSchema(node.expression, checker)));
      let destructuredFactory = false;
      if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer
      ) {
        const receiver = unwrap(node.initializer);
        const binding = checker.getSymbolAtLocation(receiver)?.declarations?.[0];
        destructuredFactory =
          isPgSchema(receiver, checker) ||
          (binding &&
            ts.isNamespaceImport(binding) &&
            binding.parent.parent.moduleSpecifier.text === 'drizzle-orm/pg-core' &&
            node.name.elements.some(
              (element) =>
                element.dotDotDotToken ||
                RELATION_FACTORIES.has((element.propertyName ?? element.name).text),
            ));
      }
      if (factoryReference || destructuredFactory) {
        const location =
          node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
        error(
          `${pathOf(file)}:${location}: unsupported schema factory; declare the table or view directly`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(program.getSourceFile(file));
  }

  function isAlias(node) {
    return pgFactory(node, checker) === 'alias';
  }

  function isSqlTag(tag) {
    const node = unwrap(tag);
    return (
      importedMember(node, checker, 'drizzle-orm') === 'sql' ||
      (ts.isIdentifier(node) && node.text === 'sql' && !checker.getSymbolAtLocation(node))
    );
  }

  function sqlHelper(callee, name) {
    return propertyName(callee) === name && isSqlTag(callee.expression);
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
    else if (declaration && ts.isShorthandPropertyAssignment(declaration)) {
      yield* tablesOfSymbol(checker.getShorthandAssignmentValueSymbol(declaration), seen);
    } else if (declaration && ts.isExportAssignment(declaration)) {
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
    if (ts.isCallExpression(node)) {
      if (isAlias(node.expression)) yield* tablesOfExpression(node.arguments[0], seen);
      else if (importLiteral(node)) yield* importedTables(node, node.getSourceFile());
      return;
    }
    const name = propertyName(node);
    if (name) yield* tablesOfMember(node.expression, name, seen);
    else {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      yield* tablesOfSymbol(symbol, seen);
    }
  }

  function moduleSymbol(node) {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    if (symbol?.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule))
      return symbol;
    return undefined;
  }

  const moduleExports = new Map();
  function exportsOf(symbol) {
    if (!moduleExports.has(symbol)) {
      moduleExports.set(
        symbol,
        new Map(checker.getExportsOfModule(symbol).map((member) => [member.name, member])),
      );
    }
    return moduleExports.get(symbol);
  }

  function* tablesOfMember(expression, name, seen) {
    let receiver = unwrap(expression);
    const symbol = moduleSymbol(receiver);
    if (symbol) {
      yield* tablesOfSymbol(exportsOf(symbol).get(name), seen);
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
    for (const name of names ?? exportsOf(symbol).keys()) {
      yield* tablesOfSymbol(exportsOf(symbol).get(name));
    }
  }

  // The real client's relational keys come from the schema passed to Drizzle,
  // including renamed members. Standalone fixtures can use declaration names.
  const client = program.getSourceFile(dbClient);
  if (client) {
    relationalTables.clear();
    for (const statement of client.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.name.getText() !== 'schema' || !declaration.initializer) continue;
        const schema = unwrap(declaration.initializer);
        if (!ts.isObjectLiteralExpression(schema)) continue;
        for (const property of schema.properties) {
          if (ts.isSpreadAssignment(property)) {
            const namespace = moduleSymbol(property.expression);
            if (!namespace) continue;
            for (const [key, member] of exportsOf(namespace)) {
              relationalTables.set(key, [...tablesOfSymbol(member)]);
            }
          } else if (
            ts.isPropertyAssignment(property) ||
            ts.isShorthandPropertyAssignment(property)
          ) {
            const name = property.name;
            if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) {
              relationalTables.set(name.text, [
                ...tablesOfExpression(property.initializer ?? name),
              ]);
            }
          }
        }
      }
    }
  }

  const unqualified = new Map();
  for (const table of relations.keys()) {
    const name = table.slice(table.indexOf('.') + 1);
    if (!unqualified.has(name)) unqualified.set(name, []);
    unqualified.get(name).push(table);
  }

  function scanSql(expression, sqlPositions, reportWrite, errorAt) {
    const parameters = [];

    // Expand only literal fragments and const initializers. Other interpolations
    // stay as SQL parameters, including interpolated Drizzle relation objects.
    function render(node, seen = new Set(), rawStrings = true) {
      if (!node) return undefined;
      const value = unwrap(node);
      if (seen.has(value)) return undefined;
      seen.add(value);
      if (ts.isIdentifier(value)) {
        const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration;
        if (declaration && constantDeclaration(declaration)) {
          return render(declaration.initializer, seen, rawStrings);
        }
      }
      if (ts.isCallExpression(value) && sqlHelper(value.expression, 'identifier')) {
        const name = render(value.arguments[0], seen);
        if (name !== undefined && !name.includes('\0')) return `"${name.replaceAll('"', '""')}"`;
        return undefined;
      }
      if (ts.isCallExpression(value) && sqlHelper(value.expression, 'raw')) {
        return render(value.arguments[0], seen);
      }
      if (ts.isTaggedTemplateExpression(value)) {
        if (isSqlTag(value.tag)) return render(value.template, seen);
        if (rawStrings && value.tag.getText() === 'String.raw') {
          const template = value.template;
          if (ts.isNoSubstitutionTemplateLiteral(template)) return template.rawText;
        }
      }
      if (!rawStrings) return undefined;
      if (ts.isStringLiteralLike(value)) return value.text;
      if (ts.isTemplateExpression(value)) {
        let result = value.head.text;
        for (const span of value.templateSpans) {
          const fragment = render(span.expression, new Set(seen), false);
          result += (fragment ?? `\0${parameters.push(span.expression) - 1}\0`) + span.literal.text;
        }
        return result;
      }
      return undefined;
    }

    const sql = render(expression);
    if (sql === undefined) return;
    const tokens = [...sqlTokens(sql)];
    for (const [index, write] of sqlTargets(tokens)) {
      const first = tokens[index];
      if (first.kind === 'parameter') {
        const parameter = parameters[first.index];
        sqlPositions.add(unwrap(parameter));
        if (write) reportWrite(tablesOfExpression(parameter));
        continue;
      }
      if (!write || !first.name) continue;
      if (tokens[index + 1]?.kind === '.') {
        const table = `${first.name}.${tokens[index + 2]?.name}`;
        if (relations.has(table)) reportWrite([table]);
        continue;
      }
      const candidates = unqualified.get(first.name) ?? [];
      if (candidates.length === 1) reportWrite(candidates);
      if (candidates.length > 1) {
        errorAt(
          `ambiguous SQL write to ${first.name}; qualify the table (${candidates.join(', ')})`,
        );
      }
    }
  }

  function allowedUse(node, table, sqlPositions, writes, file) {
    if (inType(node) || sqlPositions.has(node) || writes.has(node)) return true;
    const position = expressionPosition(node);
    const parent = position.parent;
    if (ts.isCallExpression(parent) && parent.arguments[0] === position) {
      const callee = parent.expression;
      const member = propertyName(callee);
      if (READ_METHODS.has(member) && isReadBuilder(callee.expression)) return true;
      if (isAlias(callee)) return true;
      return importedMember(callee, checker, 'drizzle-orm') === 'getTableColumns';
    }
    // The alias itself remains subject to the same read-position check at each use.
    if (
      ts.isCallExpression(node) &&
      isAlias(node.expression) &&
      constantDeclaration(parent) &&
      parent.initializer === position
    )
      return true;
    // Drizzle's inline select map can project a joined row as a nested result.
    if (
      ts.isPropertyAssignment(parent) &&
      parent.initializer === position &&
      ts.isObjectLiteralExpression(parent.parent)
    ) {
      const map = parent.parent;
      const select = map.parent;
      if (
        ts.isCallExpression(select) &&
        select.arguments[0] === map &&
        SELECT_METHODS.has(propertyName(select.expression)) &&
        isDbHandle(select.expression.expression)
      )
        return true;
    }
    // This existing frozen import has one local abbreviation. Check every use
    // of m normally, and reject new plain table assignments elsewhere.
    if (
      table === 'knowledge.equipment_model' &&
      pathOf(file) ===
        'apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-read.ts' &&
      ts.isIdentifier(node) &&
      node.text === 'equipmentModels' &&
      constantDeclaration(parent) &&
      parent.initializer === position &&
      ts.isIdentifier(parent.name) &&
      parent.name.text === 'm'
    )
      return true;
    if (!propertyName(parent) || parent.expression !== position) return false;
    return columns.get(table)?.has(propertyName(parent)) ?? false;
  }

  function isNamespace(node) {
    if (importLiteral(node) || moduleSymbol(node)) return true;
    const declaration = declarationInitializer(checker.getSymbolAtLocation(node)?.valueDeclaration);
    return Boolean(declaration && importLiteral(declaration));
  }

  function namespaceSelection(node) {
    if (!isNamespace(node)) return false;
    const position = expressionPosition(node);
    const parent = position.parent;
    if (parent.expression === position && propertyName(parent)) return true;
    if (!ts.isVariableDeclaration(parent) || parent.initializer !== position) return false;
    return (
      isStaticNamespaceBinding(parent) ||
      (importLiteral(node) && constantDeclaration(parent) && ts.isIdentifier(parent.name))
    );
  }

  const accesses = [];
  for (const file of moduleFiles) {
    const source = program.getSourceFile(file);
    const module = moduleOf(file);
    const sqlPositions = new Set();
    const writes = new Set();
    const where = (node) =>
      `${pathOf(file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    const record = (node, kind, tables, mutation) => {
      for (const table of new Set(tables)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        accesses.push({ table, module, file: pathOf(file), kind, line, mutation });
      }
    };
    const visit = (node) => {
      if (importLiteral(node)) {
        const tables = [...importedTables(node, source, selectedImports(node))];
        record(node, 'import', tables);
        if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
          const clause = node.exportClause;
          if (!clause || ts.isNamespaceExport(clause)) record(node, 'use', tables);
          else {
            const values = clause.elements.filter((element) => !element.isTypeOnly);
            record(
              node,
              'use',
              importedTables(
                node,
                source,
                values.map((element) => (element.propertyName ?? element.name).text),
              ),
            );
          }
        }
      } else if (ts.isExportSpecifier(node) && !node.parent.parent.moduleSpecifier) {
        const tables = [...tablesOfSymbol(checker.getExportSpecifierLocalTargetSymbol(node))];
        record(node, 'import', tables);
        if (!node.isTypeOnly && !node.parent.parent.isTypeOnly) record(node, 'use', tables);
      }

      let sqlExpression;
      if (ts.isTaggedTemplateExpression(node) && isSqlTag(node.tag)) sqlExpression = node;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const method = propertyName(callee);
        if (WRITE_METHODS.has(method) && isMutationReceiver(callee.expression, node)) {
          const tables = [...tablesOfExpression(node.arguments[0])];
          if (tables.length) {
            writes.add(unwrap(node.arguments[0]));
            record(node, 'write', tables, mutationFields(node, method));
          }
        }
        if (sqlHelper(callee, 'raw')) sqlExpression = node;
        if (method === 'execute' && isDbHandle(callee.expression))
          sqlExpression = node.arguments[0];
        if (method === 'query') {
          const receiver = callee.expression;
          const name = ts.isIdentifier(receiver) ? receiver.text : propertyName(receiver);
          if (PG_HANDLES.has(name)) sqlExpression = node.arguments[0];
        }
      }
      if (sqlExpression) {
        scanSql(
          sqlExpression,
          sqlPositions,
          (tables) => record(node, 'write', tables),
          (message) => error(`${where(node)}: ${message}`),
        );
      }

      if (propertyName(node) === 'query' && isDbHandle(node.expression)) {
        const position = expressionPosition(node);
        const parent = position.parent;
        const table = parent.expression === position && propertyName(parent);
        const tables = table && relationalTables.get(table);
        if (tables?.length) record(parent, 'read', tables);
        else
          error(`${where(node)}: access a configured relational table by its literal query member`);
      }

      if (
        reference(node) ||
        (ts.isCallExpression(node) && (importLiteral(node) || isAlias(node.expression)))
      ) {
        const tables = [...tablesOfExpression(node)].filter(
          (table) => owners.get(table) !== module,
        );
        if (tables.length && !namespaceSelection(node)) {
          record(
            node,
            'use',
            tables.filter((table) => !allowedUse(node, table, sqlPositions, writes, file)),
          );
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { relations, accesses };
}
